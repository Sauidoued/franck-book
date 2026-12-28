'use strict';

const path = require('path');
const fsp = require('fs/promises');
const { spawn } = require('child_process');
const express = require('express');

const pkg = require('./package.json');
const { AppError } = require('./src/errors');
const { JobManager } = require('./src/jobs');
const { detectBrowser } = require('./src/browser');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DATA_DIR = path.join(__dirname, 'data', 'jobs');
const DEFAULT_PORT = 3000;
const PORT_ATTEMPTS = 10;

function contentDisposition(filename) {
  const fallback =
    filename
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 100) || 'document-scribd.pdf';

  const asciiName = fallback.toLowerCase().endsWith('.pdf') ? fallback : `${fallback}.pdf`;
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function buildPdfFilename(title) {
  const cleaned = String(title || 'Document Scribd')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const base = cleaned || 'Document Scribd';
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function createApp(manager) {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    );
    next();
  });

  app.use(express.json({ limit: '32kb' }));

  app.get('/api/info', (req, res) => {
    res.json({
      name: 'Franck Book',
      version: pkg.version,
      browser: detectBrowser(),
      maxPages: manager.maxPages,
    });
  });

  app.get('/api/jobs', (req, res) => {
    res.json({ jobs: manager.list() });
  });

  app.post('/api/jobs', (req, res, next) => {
    try {
      const job = manager.create(req.body && req.body.url);
      res.status(201).json(job);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/jobs/:id', (req, res, next) => {
    const job = manager.get(req.params.id);
    if (!job) {
      return next(new AppError('JOB_NOT_FOUND', "Cette capture n'existe plus. Relancez la capture.", 404));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(manager.toPublic(job));
  });

  app.delete('/api/jobs/:id', (req, res, next) => {
    const job = manager.cancel(req.params.id);
    if (!job) {
      return next(new AppError('JOB_NOT_FOUND', "Cette capture n'existe plus.", 404));
    }
    res.json(job);
  });

  app.get('/api/jobs/:id/pages/:page', async (req, res, next) => {
    const job = manager.get(req.params.id);
    if (!job) {
      return next(new AppError('JOB_NOT_FOUND', "Cette capture n'existe plus.", 404));
    }

    const pageNumber = Number(req.params.page);
    const allowedStatuses = job.status === 'capturing' || job.status === 'assembling' || job.status === 'done';
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > job.captured || !allowedStatuses) {
      return next(new AppError('PAGE_NOT_FOUND', "Cette page n'est pas disponible.", 404));
    }

    const filePath = manager.pagePath(job, pageNumber);
    try {
      await fsp.access(filePath);
    } catch {
      return next(new AppError('PAGE_NOT_FOUND', "Cette page n'est plus disponible.", 404));
    }

    res.setHeader('Cache-Control', 'private, max-age=600');
    res.type('image/jpeg');
    res.sendFile(filePath, (err) => {
      if (err && !res.headersSent) next(err);
    });
  });

  app.get('/api/jobs/:id/pdf', async (req, res, next) => {
    const job = manager.get(req.params.id);
    if (!job) {
      return next(new AppError('JOB_NOT_FOUND', "Cette capture n'existe plus. Relancez la capture.", 404));
    }
    if (job.status !== 'done' || !job.result) {
      return next(new AppError('PDF_NOT_READY', "Le PDF n'est pas encore prêt.", 409));
    }

    const filePath = manager.pdfPath(job);
    try {
      await fsp.access(filePath);
    } catch {
      return next(new AppError('PDF_EXPIRED', "Le PDF n'est plus disponible. Relancez la capture.", 410));
    }

    const filename = buildPdfFilename(job.title);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(filename));
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath, (err) => {
      if (err && !res.headersSent) next(err);
    });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ressource introuvable.' } });
  });

  app.use(
    express.static(PUBLIC_DIR, {
      index: 'index.html',
      etag: true,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}fonts${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        } else {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );

  // Toute autre route GET renvoie l'application (navigation côté client).
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);

    if (err instanceof AppError) {
      return res.status(err.status || 400).json({ error: { code: err.code, message: err.message } });
    }

    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Requête invalide.' } });
    }

    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Le lien est trop long.' } });
    }

    console.error('[ScribCapture] Erreur serveur :', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Une erreur interne est survenue. Réessayez.' },
    });
  });

  return app;
}

function listen(app, port, host) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

async function listenWithFallback(app, preferredPort, host) {
  if (preferredPort === 0) return listen(app, 0, host);

  let lastError = null;
  for (let offset = 0; offset < PORT_ATTEMPTS; offset += 1) {
    const candidate = preferredPort + offset;
    try {
      return await listen(app, candidate, host);
    } catch (err) {
      lastError = err;
      if (err.code !== 'EADDRINUSE') throw err;
    }
  }
  throw lastError || new Error('Aucun port disponible.');
}

function openInBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => {});
    child.unref();
  } catch {
    // L'ouverture automatique est un confort : l'utilisateur peut ouvrir l'adresse affichée.
  }
}

/**
 * Démarre le serveur local.
 * @param {object} [options]
 * @param {number} [options.port] Port d'écoute (0 = port aléatoire).
 * @param {boolean} [options.open] Ouvre le navigateur sur l'application.
 * @param {string} [options.dataDir] Dossier de travail des captures.
 * @param {number} [options.maxPages] Limite de pages par document.
 * @param {string} [options.host] Interface d'écoute.
 */
async function startServer(options = {}) {
  const port = options.port !== undefined ? options.port : Number(process.env.PORT) || DEFAULT_PORT;
  const host = options.host || process.env.HOST || '127.0.0.1';
  const dataDir = options.dataDir || process.env.SCRIBCAPTURE_DATA_DIR || DEFAULT_DATA_DIR;
  const maxPages =
    options.maxPages !== undefined
      ? options.maxPages
      : Number(process.env.SCRIBCAPTURE_MAX_PAGES) > 0
        ? Number(process.env.SCRIBCAPTURE_MAX_PAGES)
        : 500;

  await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(dataDir, { recursive: true });

  const manager = new JobManager({ dataDir, maxConcurrent: 1, maxPages });
  manager.startCleanup();

  const app = createApp(manager);
  const server = await listenWithFallback(app, port, host);
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://localhost:${actualPort}`;
  const shouldOpen = options.open !== undefined ? options.open : !process.env.SCRIBCAPTURE_NO_OPEN;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await manager.shutdown();
    await new Promise((resolve) => server.close(() => resolve()));
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  };

  return { app, manager, server, url, port: actualPort, dataDir, close };
}

async function main() {
  const instance = await startServer();
  console.log('');
  console.log('  Franck Book est prêt.');
  console.log(`  Ouvrez l'application dans votre navigateur : ${instance.url}`);
  console.log("  Laissez cette fenêtre ouverte pendant la capture. Ctrl+C pour arrêter.");
  console.log('');

  openInBrowser(instance.url);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n  Arrêt de Franck Book…');
    try {
      await instance.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('\n  Impossible de démarrer Franck Book :', err.message || err);
    process.exit(1);
  });
}

module.exports = { createApp, startServer, buildPdfFilename, contentDisposition };
