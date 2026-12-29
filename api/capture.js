'use strict';

const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const { AppError } = require('../src/errors');
const { extractScribdUrl } = require('../src/url');
const { CancelledError } = require('../src/capture');
const { captureBatch } = require('../src/serverless-capture');

const MAX_BODY_BYTES = 32 * 1024;

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (!text.trim()) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new AppError('INVALID_JSON', 'Requête invalide.', 400);
    }
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new AppError('PAYLOAD_TOO_LARGE', 'Le lien est trop long.', 413);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError('INVALID_JSON', 'Requête invalide.', 400);
  }
}

/**
 * Fonction serverless Vercel : capture un lot de pages et renvoie un flux
 * NDJSON (une ligne JSON par événement) : meta, status, progress, page
 * (JPEG base64), batch_end ou error. Le frontend enchaîne les lots et assemble
 * le PDF dans le navigateur.
 */
module.exports = async function handler(req, res) {
  const startedAt = Date.now();

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, {
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Méthode non autorisée.' },
    });
  }

  let payload;
  try {
    payload = await readJsonBody(req);
  } catch (err) {
    const appError = err instanceof AppError ? err : null;
    return sendJson(res, appError ? appError.status || 400 : 400, {
      error: {
        code: appError ? appError.code : 'INVALID_JSON',
        message: appError ? appError.message : 'Requête invalide.',
      },
    });
  }

  let url;
  const startPage = payload.startPage === undefined ? 1 : Number(payload.startPage);
  try {
    url = extractScribdUrl(payload.url);
    if (!Number.isInteger(startPage) || startPage < 1) {
      throw new AppError('INVALID_PAGE', 'La page de départ est invalide.', 400);
    }
  } catch (err) {
    const appError = err instanceof AppError ? err : null;
    return sendJson(res, appError ? appError.status || 400 : 400, {
      error: {
        code: appError ? appError.code : 'INVALID_URL',
        message: appError ? appError.message : 'Lien invalide.',
      },
    });
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  // Sérialise les écritures pour conserver l'ordre des événements, y compris
  // quand le client lit lentement (backpressure).
  let chain = Promise.resolve();
  const writeEvent = (event) => {
    chain = chain
      .then(async () => {
        if (res.writableEnded || res.destroyed) return;
        const ok = res.write(`${JSON.stringify(event)}\n`);
        if (!ok) {
          await new Promise((resolve) => {
            const done = () => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.on('drain', done);
            res.on('close', done);
          });
        }
      })
      .catch(() => {});
    return chain;
  };

  let outDir = null;
  try {
    outDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fb-batch-'));
    const maxPages = Number(process.env.SCRIBCAPTURE_MAX_PAGES) > 0 ? Number(process.env.SCRIBCAPTURE_MAX_PAGES) : 500;

    const result = await captureBatch({
      url,
      outDir,
      startPage,
      startedAt,
      maxPages,
      signal: controller.signal,
      onMeta: (meta) => {
        void writeEvent({ type: 'meta', ...meta });
      },
      onProgress: (event) => {
        if (event.stage === 'starting') {
          void writeEvent({ type: 'status', message: event.message });
        } else if (event.stage === 'capturing') {
          void writeEvent({ type: 'progress', page: event.currentPage, message: event.message });
        }
      },
      onPage: async (page) => {
        await writeEvent({ type: 'page', ...page });
      },
    });

    await writeEvent({ type: 'batch_end', ...result });
  } catch (err) {
    if (err instanceof CancelledError || controller.signal.aborted) {
      // Client déconnecté ou capture annulée : rien de plus à écrire.
      res.end();
      return;
    }

    const appError = err instanceof AppError ? err : null;
    if (!appError) {
      console.error('[ScribCapture] Erreur de capture serverless :', err);
    }
    await writeEvent({
      type: 'error',
      error: {
        code: appError ? appError.code : 'CAPTURE_FAILED',
        message: appError
          ? appError.message
          : "Une erreur inattendue a interrompu la capture. Réessayez dans un instant.",
      },
    });
  } finally {
    await chain.catch(() => {});
    if (outDir) await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {});
    if (!res.writableEnded) res.end();
  }
};
