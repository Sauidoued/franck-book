'use strict';

const path = require('path');
const fsp = require('fs/promises');

const { AppError } = require('./errors');
const { isScribdHost } = require('./url');
const { launchBrowser, isServerless } = require('./browser');
const { buildPdfFromImages } = require('./pdf');

const IS_SERVERLESS = isServerless();
// Le navigateur serverless est Chromium Linux (launché via @sparticuz/chromium)
// : le User-Agent doit correspondre pour éviter d'être signalé comme un client
// automatisé par le WAF de Scribd.
const USER_AGENT = IS_SERVERLESS
  ? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

function envNumber(name, fallback, min, max) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(max, Math.max(min, value));
}

// Mode « mémoire limitée » : activé par SCRIBCAPTURE_LOW_MEMORY=1, ou
// automatiquement sur Render (RENDER=true, offre gratuite limitée à 512 Mo).
function isLowMemory() {
  const flag = process.env.SCRIBCAPTURE_LOW_MEMORY;
  if (flag === '1') return true;
  if (flag === '0') return false;
  return process.env.RENDER === 'true';
}

const LOW_MEMORY = isLowMemory();
const SERVERLESS = isServerless();

// Réglages surchargeables par variables d'environnement : en mode mémoire
// limitée, la résolution de capture est réduite et plafonnée (viewport
// 512 × 384, échelle 1, JPEG 85) pour que Chromium tienne dans 512 Mo de RAM
// et reste fluide sur 0,1 CPU, même si d'anciennes valeurs plus élevées
// restent configurées côté hébergeur. En serverless (Vercel : 2 Go, 1 vCPU,
// réponse streamée), on utilise un compromis 1024 × 768, échelle 1, JPEG 82.
const VIEWPORT = {
  width: Math.round(
    envNumber(
      'SCRIBCAPTURE_VIEWPORT_WIDTH',
      LOW_MEMORY ? 512 : SERVERLESS ? 1024 : 1440,
      320,
      LOW_MEMORY ? 512 : SERVERLESS ? 1024 : 2560
    )
  ),
  height: Math.round(
    envNumber(
      'SCRIBCAPTURE_VIEWPORT_HEIGHT',
      LOW_MEMORY ? 384 : SERVERLESS ? 768 : 1000,
      240,
      LOW_MEMORY ? 384 : SERVERLESS ? 768 : 1600
    )
  ),
};
const SCREENSHOT_SCALE = envNumber(
  'SCRIBCAPTURE_SCALE',
  LOW_MEMORY ? 1 : SERVERLESS ? 1 : 2,
  1,
  LOW_MEMORY ? 1 : SERVERLESS ? 1 : 3
);
const JPEG_QUALITY = Math.round(
  envNumber(
    'SCRIBCAPTURE_JPEG_QUALITY',
    LOW_MEMORY ? 85 : SERVERLESS ? 82 : 90,
    40,
    LOW_MEMORY ? 85 : SERVERLESS ? 85 : 100
  )
);

// Publicités, traqueurs et médias tiers qui ne participent pas au rendu des
// pages. Les ressources Scribd (texte, images, polices, scripts du lecteur) ne
// sont jamais bloquées.
const BLOCKED_HOSTS =
  /(^|\.)(googletagmanager\.com|google-analytics\.com|googlesyndication\.com|doubleclick\.net|googleadservices\.com|amazon-adsystem\.com|criteo\.com|criteo\.net|taboola\.com|outbrain\.com|scorecardresearch\.com|quantserve\.com|connect\.facebook\.net|facebook\.net|adsrvr\.org|pubmatic\.com|rubiconproject\.com|casalemedia\.com|adnxs\.com|teads\.tv|spotxchange\.com|3lift\.com|hotjar\.com|newrelic\.com|nr-data\.net|bugsnag\.com|sentry\.io|datadoghq\.com|branch\.io|appsflyer\.com|adjust\.com|bing\.com|bat\.bing\.com|clarity\.ms)$/i;
const LONG_SIDE_PT = 648; // 9 pouces : format proche d'une page 6 × 9 du lecteur Scribd.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CancelledError extends Error {
  constructor() {
    super('Capture annulée');
    this.name = 'CancelledError';
    this.code = 'CANCELLED';
  }
}

function throwIfCancelled(signal) {
  if (signal && signal.aborted) throw new CancelledError();
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** Dimensions de page PDF (en points) proportionnelles au document d'origine. */
function computePdfPageSize(origWidth, origHeight) {
  if (!Number.isFinite(origWidth) || !Number.isFinite(origHeight) || origWidth <= 0 || origHeight <= 0) {
    return { width: 432, height: 648 };
  }
  if (origWidth >= origHeight) {
    return { width: LONG_SIDE_PT, height: round2((LONG_SIDE_PT * origHeight) / origWidth) };
  }
  return { width: round2((LONG_SIDE_PT * origWidth) / origHeight), height: LONG_SIDE_PT };
}

function decodeJsonFragment(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

/**
 * Lit le titre, l'auteur et les dimensions du document dans le lecteur affiché.
 */
async function readDocumentMetadata(page) {
  const dom = await page.evaluate(() => {
    const norm = (value) => String(value || '').replace(/\s+/g, ' ').trim();

    const h1 =
      document.querySelector('h1[data-e2e="doc_page_title"]') ||
      document.querySelector('h1[data-e2e="mobile-doc-page-title"]') ||
      document.querySelector('h1');
    const ogTitle = document.querySelector('meta[property="og:title"]');
    const description = document.querySelector('meta[name="description"]');

    const outerPages = Array.from(document.querySelectorAll('.outer_page'));
    const first = outerPages[0];
    const parsedWidth = parseFloat(first?.style?.width || '');
    const parsedHeight = parseFloat(first?.style?.height || '');
    const rect = first ? first.getBoundingClientRect() : null;

    return {
      title: norm(h1?.innerText) || norm(ogTitle?.content) || '',
      description: norm(description?.content).slice(0, 320),
      pageCount: outerPages.length,
      origWidth: Number.isFinite(parsedWidth) ? parsedWidth : rect?.width || 0,
      origHeight: Number.isFinite(parsedHeight) ? parsedHeight : rect?.height || 0,
      documentTitle: norm(document.title),
    };
  });

  let html = '';
  try {
    html = await page.content();
  } catch {
    // Le contenu de la page n'est pas indispensable : les métadonnées DOM suffisent.
  }

  const publisherMatch = html.match(
    /"publisher_info":\{"is_author":(?:true|false),"name":"((?:[^"\\]|\\.)*)"/
  );
  const extractedTitleMatch = html.match(/"extracted_title":"((?:[^"\\]|\\.)*)"/);

  const publisher = publisherMatch ? decodeJsonFragment(publisherMatch[1]).trim() : '';
  const extractedTitle = extractedTitleMatch ? decodeJsonFragment(extractedTitleMatch[1]).trim() : '';

  let title = dom.title || extractedTitle || dom.documentTitle || 'Document Scribd';
  title = title
    .replace(/\s*[|•]\s*Scribd.*$/i, '')
    .replace(/\s*\|\s*PDF\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: (title || 'Document Scribd').slice(0, 180),
    author: (publisher || '').slice(0, 120),
    pageCount: dom.pageCount,
    origWidth: dom.origWidth,
    origHeight: dom.origHeight,
  };
}

/**
 * Détecte les écrans de blocage que Scribd affiche à la place d'une page
 * (promotion « ads for access », page floutée, invitation à s'abonner ou à
 * importer un document). ScribCapture s'arrête alors : ces restrictions ne
 * sont jamais contournées.
 */
async function detectRestriction(page, pageNumber) {
  try {
    return await page.evaluate((num) => {
      const el = document.getElementById(`outer_page_${num}`);
      if (!el) return null;

      const blurred =
        el.classList.contains('blurred_page') || Boolean(el.querySelector('[data-blur-type]'));
      const promo = el.querySelector(
        '[data-e2e="ads-for-access-promo"], [data-e2e*="paywall"], [data-e2e*="unlock"], [data-e2e*="signup"], [data-e2e*="login-wall"]'
      );
      const text = String(el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400);
      const wording =
        /d[ée]verrouillez ce document|unlock this document|abonnez.vous pour (le )?lire|subscribe to (read|unlock|download)|importez un document pour/i.test(
          text
        );

      if (!blurred && !promo && !wording) return null;
      return { blurred, promo: Boolean(promo), text };
    }, pageNumber);
  } catch {
    return null;
  }
}

/**
 * Fait défiler le lecteur jusqu'à la page demandée et attend que Scribd
 * ait injecté son contenu, ses polices et ses images.
 */
async function revealPageAndWait(page, pageNumber, signal) {
  const reveal = async () => {
    try {
      await page.evaluate((num) => {
        const element = document.getElementById(`outer_page_${num}`);
        if (element) element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      }, pageNumber);
    } catch (err) {
      if (signal && signal.aborted) throw new CancelledError();
      throw err;
    }
  };

  const waitForContent = (timeout) =>
    page.waitForFunction(
      (num) => Boolean(document.querySelector(`#outer_page_${num} .newpage`)),
      pageNumber,
      { timeout }
    );

  await reveal();

  try {
    await waitForContent(18000);
  } catch (err) {
    if (signal && signal.aborted) throw new CancelledError();

    // Deuxième tentative : le lecteur peut avoir manqué le premier défilement.
    await sleep(600);
    await reveal();
    try {
      await waitForContent(12000);
    } catch (err2) {
      if (signal && signal.aborted) throw new CancelledError();

      // Scribd a-t-il remplacé la page par une demande de déverrouillage ?
      const restriction = await detectRestriction(page, pageNumber);
      if (restriction) {
        const error = new AppError(
          'DOCUMENT_RESTRICTED',
          "Scribd a affiché une demande de déverrouillage à la place de cette page.",
          403
        );
        error.restrictedPage = pageNumber;
        error.restriction = restriction;
        throw error;
      }

      if (process.env.SCRIBCAPTURE_DEBUG === '1') {
        const dump = await page
          .evaluate((num) => {
            const el = document.getElementById(`outer_page_${num}`);
            const outer = Array.from(document.querySelectorAll('.outer_page'));
            return {
              href: location.href,
              scrollY: Math.round(window.scrollY),
              docH: document.documentElement.scrollHeight,
              exists: Boolean(el),
              outerHTML: el ? el.outerHTML.slice(0, 1200) : null,
              newpageCount: document.querySelectorAll('.newpage').length,
              around: outer.slice(Math.max(0, num - 2), num + 1).map((o) => ({
                id: o.id,
                hasNew: Boolean(o.querySelector('.newpage')),
                height: o.offsetHeight,
              })),
            };
          }, pageNumber)
          .catch((dumpErr) => ({ dumpError: String(dumpErr) }));
        console.error('[ScribCapture:debug] Page indisponible :', JSON.stringify(dump));
      }
      throw new AppError(
        'PAGE_UNAVAILABLE',
        `La page ${pageNumber} n'a pas pu être affichée par le lecteur Scribd. Le document est peut-être limité à un aperçu ou protégé ; Franck Book ne contourne pas ces restrictions.`,
        502
      );
    }
  }

  let info;
  try {
    // eslint-disable-next-line no-undef
    info = await page.evaluate(async (num) => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const container = document.querySelector(`#outer_page_${num} .newpage`);
      if (!container) return { ok: false };

      // Laisse au lecteur le temps de déclencher le chargement des polices et images différées.
      await wait(380);

      const images = Array.from(container.querySelectorAll('img')).filter((img) =>
        img.getAttribute('src')
      );

      await Promise.all(
        images.map(
          (img) =>
            new Promise((resolve) => {
              if (img.complete && img.naturalWidth > 0) return resolve();
              let finished = false;
              const finish = () => {
                if (finished) return;
                finished = true;
                img.removeEventListener('load', finish);
                img.removeEventListener('error', finish);
                resolve();
              };
              img.addEventListener('load', finish);
              img.addEventListener('error', finish);
              setTimeout(finish, 8000);
            })
        )
      );

      await Promise.race([document.fonts.ready, wait(4000)]);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      const brokenImages = images.filter((img) => !img.complete || img.naturalWidth === 0).length;
      return {
        ok: true,
        images: images.length,
        brokenImages,
        fonts: document.fonts.status,
      };
    }, pageNumber);
  } catch (err) {
    if (signal && signal.aborted) throw new CancelledError();
    throw err;
  }

  if (!info || !info.ok) {
    throw new AppError(
      'PAGE_UNAVAILABLE',
      `La page ${pageNumber} n'a pas pu être préparée pour la capture.`,
      502
    );
  }

  // Une image lente peut encore arriver : on lui laisse une seconde chance.
  if (info.brokenImages > 0) await sleep(900);

  return info;
}

/**
 * Ouvre un contexte de navigateur configuré pour le lecteur Scribd. En mode
 * mémoire limitée (Render gratuit) ou serverless (Vercel), les publicités,
 * traqueurs et médias tiers sont bloqués pour économiser mémoire et CPU.
 */
async function createScribdContext(browser) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: SCREENSHOT_SCALE,
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    userAgent: USER_AGENT,
    colorScheme: 'light',
    // Les service workers ne servent pas au rendu du document et consomment
    // de la mémoire : on les désactive.
    serviceWorkers: 'block',
    extraHTTPHeaders: {
      'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.6',
    },
  });

  if (LOW_MEMORY || SERVERLESS) {
    await context.route('**/*', async (route) => {
      const request = route.request();
      const type = request.resourceType();
      let host = '';
      try {
        host = new URL(request.url()).hostname;
      } catch {
        host = '';
      }
      if (type === 'media' || type === 'ping' || type === 'websocket' || BLOCKED_HOSTS.test(host)) {
        await route.abort().catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
  }

  return context;
}

async function cleanupCaptureRoot(page) {
  try {
    await page.evaluate(() => {
      document.getElementById('sc-capture-root')?.remove();
      document.body.style.removeProperty('display');
    });
  } catch {
    // Page ou navigateur déjà fermé : rien à nettoyer.
  }
}

/**
 * Isole la page dans un calque blanc plein écran (sans menus, publicités ni
 * fenêtres fixes du site), puis la photographie en haute définition.
 */
async function capturePageScreenshot(page, pageNumber, filePath, signal) {
  let clip = null;

  try {
    clip = await page.evaluate(async (num) => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

      document.getElementById('sc-capture-root')?.remove();
      document.body.style.removeProperty('display');

      const pageElement = document.querySelector(`#outer_page_${num} .newpage`);
      if (!pageElement) return null;

      await new Promise((resolve) => requestAnimationFrame(resolve));

      const rect = pageElement.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (width < 20 || height < 20) return null;

      const root = document.createElement('div');
      root.id = 'sc-capture-root';
      root.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;background:#ffffff;overflow:hidden;z-index:2147483647;`;

      // Le clone hérite de toutes les règles de style de la page (polices, calques, images).
      const clone = pageElement.cloneNode(true);
      clone.style.transformOrigin = 'top left';
      root.appendChild(clone);
      document.documentElement.appendChild(root);
      document.body.style.setProperty('display', 'none', 'important');

      const images = Array.from(clone.querySelectorAll('img')).filter((img) =>
        img.getAttribute('src')
      );
      await Promise.all(
        images.map(
          (img) =>
            new Promise((resolve) => {
              if (img.complete) return resolve();
              let finished = false;
              const finish = () => {
                if (finished) return;
                finished = true;
                resolve();
              };
              img.addEventListener('load', finish, { once: true });
              img.addEventListener('error', finish, { once: true });
              setTimeout(finish, 4000);
            })
        )
      );

      await wait(20);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      return { width, height };
    }, pageNumber);
  } catch (err) {
    if (signal && signal.aborted) throw new CancelledError();
    throw err;
  }

  if (!clip) {
    await cleanupCaptureRoot(page);
    throw new AppError('CAPTURE_FAILED', `La page ${pageNumber} n'a pas pu être capturée.`, 500);
  }

  try {
    await sleep(60);
    throwIfCancelled(signal);

    await page.locator('#sc-capture-root').screenshot({
      path: filePath,
      type: 'jpeg',
      quality: JPEG_QUALITY,
      timeout: 30000,
    });

    const stat = await fsp.stat(filePath);
    if (!stat.size) throw new Error('Fichier image vide');

    return { ...clip, bytes: stat.size };
  } catch (err) {
    if (signal && signal.aborted) throw new CancelledError();
    if (err instanceof AppError) throw err;
    throw new AppError(
      'CAPTURE_FAILED',
      `La capture de la page ${pageNumber} a échoué. Réessayez ou vérifiez que le document est toujours accessible.`,
      500
    );
  } finally {
    await cleanupCaptureRoot(page);
  }
}

/**
 * Capture toutes les pages visibles d'un document Scribd et assemble un PDF.
 *
 * @param {object} options
 * @param {string} options.url Lien Scribd normalisé.
 * @param {string} options.outDir Dossier de travail de la capture.
 * @param {AbortSignal} [options.signal] Permet d'annuler la capture.
 * @param {(event: object) => void} [options.onProgress] Suivi de progression.
 * @param {number} [options.maxPages] Limite de pages.
 */
async function captureToPdf({ url, outDir, signal, onProgress = () => {}, maxPages = 500 }) {
  const pagesDir = path.join(outDir, 'pages');
  const pdfPath = path.join(outDir, 'document.pdf');
  await fsp.mkdir(pagesDir, { recursive: true });

  const emit = (event) => {
    try {
      onProgress(event);
    } catch {
      // Une erreur du suivi ne doit jamais interrompre la capture.
    }
  };

  let browser = null;
  const startedAt = Date.now();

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

  const onAbort = () => {
    void closeBrowser();
  };

  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  try {
    emit({ stage: 'starting', message: 'Ouverture du navigateur…' });
    throwIfCancelled(signal);

    const launched = await launchBrowser();
    browser = launched.browser;
    throwIfCancelled(signal);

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
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) {
          console.error(`[ScribCapture:debug] Navigation ${frame.url().slice(0, 180)}`);
        }
      });
    }

    emit({ stage: 'starting', message: 'Chargement du document Scribd…' });

    let response;
    try {
      response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    } catch (err) {
      if (signal && signal.aborted) throw new CancelledError();
      throw new AppError(
        'NAVIGATION_FAILED',
        "Impossible d'ouvrir la page Scribd. Vérifiez votre connexion internet puis réessayez.",
        502
      );
    }

    throwIfCancelled(signal);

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

    emit({ stage: 'starting', message: 'Lecture du document…' });

    try {
      await page.waitForFunction(() => document.querySelectorAll('.outer_page').length > 0, null, {
        timeout: 45000,
      });
    } catch (err) {
      if (signal && signal.aborted) throw new CancelledError();
      throw new AppError(
        'VIEWER_UNAVAILABLE',
        "Le lecteur Scribd ne s'est pas affiché. Le document est peut-être privé, supprimé ou protégé par une vérification. Franck Book ne contourne pas ces restrictions.",
        502
      );
    }

    throwIfCancelled(signal);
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
        `Ce document contient ${pageCount} pages, au-delà de la limite de ${pageLimit} pages. Vous pouvez augmenter cette limite avec la variable d'environnement SCRIBCAPTURE_MAX_PAGES.`,
        400
      );
    }

    const pdfSize = computePdfPageSize(metadata.origWidth, metadata.origHeight);

    emit({
      stage: 'preparing',
      title: metadata.title,
      author: metadata.author,
      pageCount,
      message: 'Préparation de la capture…',
    });

    const pageFiles = [];
    /** Renseigné si Scribd demande de déverrouiller la suite en cours de route. */
    let restriction = null;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      throwIfCancelled(signal);

      emit({
        stage: 'capturing',
        pageCount,
        total: pageCount,
        currentPage: pageNumber,
        captured: pageNumber - 1,
        message: `Capture de la page ${pageNumber} sur ${pageCount}…`,
      });

      try {
        await revealPageAndWait(page, pageNumber, signal);
      } catch (err) {
        if (!err || err.code !== 'DOCUMENT_RESTRICTED') throw err;

        // Scribd a affiché un écran de déverrouillage : on ne va pas plus loin.
        // Les pages déjà affichées librement sont tout de même assemblées dans
        // un PDF clairement signalé comme partiel.
        if (pageFiles.length === 0) {
          throw new AppError(
            'DOCUMENT_RESTRICTED',
            "Scribd demande de déverrouiller ce document (import d'un document ou abonnement) avant même la première page. Franck Book ne contourne pas cette restriction et ne peut donc pas capturer ce document.",
            403
          );
        }

        restriction = {
          page: pageNumber,
          totalPages: pageCount,
          message:
            `PDF partiel : Scribd a demandé le déverrouillage à la page ${pageNumber} sur ${pageCount}. ` +
            `Seules les ${pageFiles.length} pages affichées librement ont été enregistrées ; Franck Book n'a pas contourné cette restriction.`,
        };
        break;
      }
      throwIfCancelled(signal);

      const filePath = path.join(pagesDir, `page-${String(pageNumber).padStart(4, '0')}.jpg`);
      const captured = await capturePageScreenshot(page, pageNumber, filePath, signal);
      pageFiles.push({ path: filePath, page: pageNumber, ...captured });

      throwIfCancelled(signal);

      emit({
        stage: 'capturing',
        pageCount,
        total: pageCount,
        currentPage: pageNumber,
        captured: pageNumber,
        message:
          pageNumber < pageCount
            ? `Page ${pageNumber} sur ${pageCount} capturée.`
            : 'Toutes les pages sont capturées.',
      });
    }

    // Le navigateur n'est plus utile : on libère sa mémoire avant l'assemblage.
    await closeBrowser();
    throwIfCancelled(signal);

    emit({
      stage: 'assembling',
      pageCount,
      captured: pageFiles.length,
      message: restriction ? 'Assemblage du PDF partiel…' : 'Assemblage du PDF…',
    });

    const captureDate = new Date().toLocaleDateString('fr-FR');
    const subject = restriction
      ? `Document Scribd capturé le ${captureDate} — PDF partiel : pages 1 à ${pageFiles.length} sur ${pageCount} (déverrouillage demandé par Scribd à la page ${restriction.page})`
      : `Document Scribd capturé le ${captureDate}`;

    let pdfResult;
    try {
      pdfResult = await buildPdfFromImages({
        images: pageFiles.map((file) => file.path),
        outputPath: pdfPath,
        pageWidth: pdfSize.width,
        pageHeight: pdfSize.height,
        metadata: {
          title: metadata.title,
          author: metadata.author,
          subject,
        },
      });
    } catch (err) {
      if (signal && signal.aborted) throw new CancelledError();
      throw new AppError(
        'PDF_FAILED',
        "Les pages ont été capturées, mais l'assemblage du PDF a échoué. Le document est peut-être trop volumineux pour la mémoire disponible.",
        500
      );
    }

    throwIfCancelled(signal);

    return {
      title: metadata.title,
      author: metadata.author,
      pages: pageFiles.length,
      totalPages: pageCount,
      partial: Boolean(restriction),
      restriction,
      pdfPath,
      pdfBytes: pdfResult.bytes,
      pageWidthPt: pdfSize.width,
      pageHeightPt: pdfSize.height,
      captureMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (signal && signal.aborted && !(err instanceof AppError && err.code !== 'CANCELLED')) {
      throw new CancelledError();
    }
    throw err;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    await closeBrowser();
  }
}

module.exports = {
  captureToPdf,
  CancelledError,
  computePdfPageSize,
  SCREENSHOT_SCALE,
  LONG_SIDE_PT,
  createScribdContext,
  revealPageAndWait,
  capturePageScreenshot,
  readDocumentMetadata,
  throwIfCancelled,
  USER_AGENT,
};
