'use strict';

const path = require('path');
const fsp = require('fs/promises');

const { AppError } = require('./errors');
const { isScribdHost } = require('./url');
const { launchBrowser } = require('./browser');
const {
  CancelledError,
  computePdfPageSize,
  createScribdContext,
  revealPageAndWait,
  capturePageScreenshot,
  readDocumentMetadata,
  throwIfCancelled,
} = require('./capture');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function envNumber(name, fallback, min, max) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(max, Math.max(min, value));
}

// Budgets par défaut pour une fonction Vercel Hobby (300 s maximum) : on arrête
// de démarrer de nouvelles pages à 205 s et on coupe tout à 250 s pour toujours
// avoir le temps de terminer proprement la réponse streamée.
const DEFAULT_NO_NEW_PAGE_MS = 205000;
const DEFAULT_HARD_MS = 250000;
const DEFAULT_MAX_BATCH_PAGES = 45;
const DEFAULT_MAX_BATCH_BYTES = 3 * 1024 * 1024; // base64 cumulé dans un lot

/**
 * Capture un lot de pages d'un document Scribd, sans assembler le PDF.
 * Le navigateur est lancé pour ce lot puis refermé ; l'appelant (frontend)
 * enchaîne les lots et assemble le PDF côté navigateur.
 *
 * @param {object} options
 * @param {string} options.url Lien Scribd normalisé.
 * @param {string} options.outDir Dossier temporaire du lot.
 * @param {number} [options.startPage] Première page à capturer (1 par défaut).
 * @param {AbortSignal} [options.signal] Annulation (déconnexion du client).
 * @param {number} [options.maxPages] Limite de pages du document.
 * @param {number} [options.startedAt] Début de l'invocation (budget global).
 * @param {(meta: object) => void} [options.onMeta]
 * @param {(event: object) => void} [options.onProgress]
 * @param {(page: object) => Promise<void>|void} [options.onPage]
 */
async function captureBatch({
  url,
  outDir,
  startPage = 1,
  signal,
  maxPages = 500,
  startedAt = Date.now(),
  onMeta = () => {},
  onProgress = () => {},
  onPage = () => {},
  noNewPageMs = envNumber('SCRIBCAPTURE_BATCH_NO_PAGE_MS', DEFAULT_NO_NEW_PAGE_MS, 1000, 3600000),
  hardMs = envNumber('SCRIBCAPTURE_BATCH_HARD_MS', DEFAULT_HARD_MS, 1000, 3600000),
  maxBatchPages = envNumber('SCRIBCAPTURE_BATCH_PAGES', DEFAULT_MAX_BATCH_PAGES, 1, 500),
  maxBatchBytes = envNumber('SCRIBCAPTURE_BATCH_BYTES', DEFAULT_MAX_BATCH_BYTES, 100000, 50 * 1024 * 1024),
}) {
  if (!Number.isInteger(startPage) || startPage < 1) {
    throw new AppError('INVALID_PAGE', 'La page de départ est invalide.', 400);
  }

  const pagesDir = path.join(outDir, 'pages');
  await fsp.mkdir(pagesDir, { recursive: true });

  const emitProgress = (event) => {
    try {
      onProgress(event);
    } catch {
      // Le suivi ne doit jamais interrompre la capture.
    }
  };

  let browser = null;
  let hardTimer = null;
  let timedOut = false;
  const internal = new AbortController();
  const hardDeadline = startedAt + hardMs;
  const noNewPageDeadline = startedAt + noNewPageMs;

  const closeBrowser = async () => {
    const current = browser;
    browser = null;
    if (!current) return;
    try {
      await current.close();
    } catch {
      // Navigateur déjà fermé.
    }
  };

  const onExternalAbort = () => {
    internal.abort();
    void closeBrowser();
  };
  if (signal) {
    if (signal.aborted) {
      onExternalAbort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const budgetAbort = () => {
    timedOut = true;
    internal.abort();
    void closeBrowser();
  };

  const abortReason = () => {
    if (signal && signal.aborted) return new CancelledError();
    if (timedOut || internal.signal.aborted) {
      return new AppError(
        'CAPTURE_TIMEOUT',
        "La capture n'a pas pu aboutir dans le temps imparti. Réessayez dans un instant.",
        504
      );
    }
    return null;
  };

  try {
    throwIfCancelled(signal ? internal.signal : null);
    emitProgress({ stage: 'starting', message: 'Ouverture du navigateur…' });

    const launched = await launchBrowser();
    browser = launched.browser;

    // Minuterie de sécurité : referme Chromium et libère la fonction Vercel
    // avant la limite de 300 s, même si une page est bloquée en cours de route.
    hardTimer = setTimeout(budgetAbort, Math.max(0, hardDeadline - Date.now()));
    if (typeof hardTimer.unref === 'function') hardTimer.unref();

    throwIfCancelled(internal.signal);

    const context = await createScribdContext(browser);
    const page = await context.newPage();
    page.setDefaultTimeout(30000);

    if (process.env.SCRIBCAPTURE_DEBUG === '1') {
      page.on('response', (res) => {
        if (res.status() >= 400) {
          console.error(`[ScribCapture:debug] HTTP ${res.status()} ${res.url().slice(0, 180)}`);
        }
      });
      page.on('requestfailed', (req) => {
        const failure = req.failure();
        console.error(
          `[ScribCapture:debug] Échec requête ${req.url().slice(0, 180)} (${failure ? failure.errorText : 'inconnu'})`
        );
      });
    }

    emitProgress({ stage: 'starting', message: 'Chargement du document Scribd…' });

    let response;
    try {
      response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (err) {
      const reason = abortReason();
      if (reason) throw reason;
      throw new AppError(
        'NAVIGATION_FAILED',
        "Impossible d'ouvrir la page Scribd. Vérifiez votre connexion internet puis réessayez.",
        502
      );
    }

    const gotoReason = abortReason();
    if (gotoReason) throw gotoReason;

    if (response && response.status() === 404) {
      throw new AppError(
        'DOCUMENT_NOT_FOUND',
        "Ce document Scribd est introuvable. Il a peut-être été supprimé ou l'adresse est incorrecte.",
        404
      );
    }

    if (!isScribdHost(page.url())) {
      throw new AppError(
        'NAVIGATION_FAILED',
        "Scribd a redirigé la page vers une autre destination. Le document n'est probablement pas accessible publiquement.",
        502
      );
    }

    emitProgress({ stage: 'starting', message: 'Lecture du document…' });

    try {
      await page.waitForFunction(() => document.querySelectorAll('.outer_page').length > 0, null, {
        timeout: 45000,
      });
    } catch (err) {
      const reason = abortReason();
      if (reason) throw reason;
      // Diagnostic compact dans les journaux Vercel (titre, texte visible,
      // challenge éventuel) pour distinguer un blocage Scribd d'une lenteur.
      let diag = null;
      try {
        diag = await page.evaluate(() => ({
          title: document.title,
          outerPages: document.querySelectorAll('.outer_page').length,
          text: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 300),
        }));
      } catch {
        diag = null;
      }
      console.error(
        '[ScribCapture] Lecteur Scribd absent :',
        `url=${page.url().slice(0, 160)}`,
        `http=${response ? response.status() : 'aucune'}`,
        `diag=${JSON.stringify(diag)}`
      );
      throw new AppError(
        'VIEWER_UNAVAILABLE',
        "Le lecteur Scribd ne s'est pas affiché. Le document est peut-être privé, supprimé ou protégé par une vérification (Scribd a affiché une page de vérification ou de CAPTCHA). Franck Book ne contourne pas ces restrictions.",
        502
      );
    }

    const viewerReason = abortReason();
    if (viewerReason) throw viewerReason;
    await sleep(450);

    const metadata = await readDocumentMetadata(page);
    const { pageCount } = metadata;

    if (!pageCount) {
      throw new AppError(
        'DOCUMENT_NOT_FOUND',
        "Aucune page n'a été trouvée dans ce document. Il n'est peut-être pas accessible publiquement.",
        404
      );
    }

    const pageLimit = Number(maxPages) > 0 ? Number(maxPages) : 500;
    if (pageCount > pageLimit) {
      throw new AppError(
        'TOO_MANY_PAGES',
        `Ce document contient ${pageCount} pages, au-delà de la limite de ${pageLimit} pages.`,
        400
      );
    }

    const pdfSize = computePdfPageSize(metadata.origWidth, metadata.origHeight);
    const meta = {
      title: metadata.title,
      author: metadata.author,
      pageCount,
      totalPages: pageCount,
      pdfWidth: pdfSize.width,
      pdfHeight: pdfSize.height,
    };
    try {
      onMeta(meta);
    } catch {
      // ignore
    }

    const pages = [];
    let bytesSent = 0;
    let nextPage = startPage;
    let restriction = null;

    for (let pageNumber = startPage; pageNumber <= pageCount; pageNumber += 1) {
      if (signal && signal.aborted) throw new CancelledError();
      if (timedOut || internal.signal.aborted) break;
      if (Date.now() >= noNewPageDeadline) break;
      if (pages.length >= maxBatchPages) break;
      if (pages.length > 0 && bytesSent >= maxBatchBytes) break;

      emitProgress({
        stage: 'capturing',
        pageCount,
        total: pageCount,
        currentPage: pageNumber,
        message: `Capture de la page ${pageNumber} sur ${pageCount}…`,
      });

      try {
        await revealPageAndWait(page, pageNumber, internal.signal);
      } catch (err) {
        if (signal && signal.aborted) throw new CancelledError();
        if (timedOut || internal.signal.aborted) break;

        if (err && err.code === 'DOCUMENT_RESTRICTED') {
          // Scribd demande de déverrouiller la suite : on s'arrête et le PDF
          // partiel sera clairement signalé. Aucun contournement.
          if (pages.length === 0 && startPage <= 1) {
            throw new AppError(
              'DOCUMENT_RESTRICTED',
              "Scribd demande de déverrouiller ce document (import d'un document ou abonnement) avant même la page demandée. Franck Book ne contourne pas cette restriction et ne peut donc pas capturer ce document.",
              403
            );
          }
          // Si des pages ont déjà été capturées dans un lot précédent
          // (startPage > 1), le lot courant peut se terminer sans nouvelle
          // page : le frontend possède déjà les pages 1 à pageNumber - 1.
          restriction = {
            page: pageNumber,
            totalPages: pageCount,
            message:
              `PDF partiel : Scribd a demandé le déverrouillage à la page ${pageNumber} sur ${pageCount}. ` +
              `Seules les ${pageNumber - 1} pages affichées librement ont été enregistrées ; Franck Book n'a pas contourné cette restriction.`,
          };
          break;
        }
        throw err;
      }

      const filePath = path.join(pagesDir, `page-${String(pageNumber).padStart(4, '0')}.jpg`);
      let captured;
      try {
        captured = await capturePageScreenshot(page, pageNumber, filePath, internal.signal);
      } catch (err) {
        if (signal && signal.aborted) throw new CancelledError();
        if (timedOut || internal.signal.aborted) break;
        throw err;
      }

      let bytes;
      try {
        bytes = await fsp.readFile(filePath);
      } finally {
        await fsp.rm(filePath, { force: true }).catch(() => {});
      }
      if (!bytes.length) {
        throw new AppError('CAPTURE_FAILED', `La page ${pageNumber} n'a pas pu être capturée.`, 500);
      }

      const data = bytes.toString('base64');
      bytesSent += data.length;
      pages.push({ page: pageNumber, bytes: bytes.length, width: captured.width, height: captured.height });
      nextPage = pageNumber + 1;

      try {
        await onPage({
          page: pageNumber,
          bytes: bytes.length,
          width: captured.width,
          height: captured.height,
          pageCount,
          data,
        });
      } catch {
        // Si l'écriture de la réponse échoue, la suite sera interrompue par
        // l'événement close de la requête (abort).
      }

      if (signal && signal.aborted) throw new CancelledError();
    }

    if (pages.length === 0 && !restriction) {
      const reason = abortReason();
      if (reason) throw reason;
      throw new AppError(
        'PAGE_UNAVAILABLE',
        "Aucune page n'a pu être capturée. Réessayez dans un instant.",
        502
      );
    }

    const finished = !restriction && nextPage > pageCount;
    return {
      ...meta,
      pagesInBatch: pages.length,
      startPage,
      nextPage: Math.min(nextPage, pageCount + 1),
      done: finished || Boolean(restriction),
      partial: Boolean(restriction),
      restriction,
    };
  } catch (err) {
    if (signal && signal.aborted && !(err instanceof AppError && err.code !== 'CANCELLED')) {
      throw new CancelledError();
    }
    throw err;
  } finally {
    if (hardTimer) clearTimeout(hardTimer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
    await closeBrowser();
    await fsp.rm(pagesDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { captureBatch };
