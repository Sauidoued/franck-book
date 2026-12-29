'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { AppError } = require('./errors');

const LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-features=Translate,MediaRouter,OptimizationHints,SitePerProcess,IsolateOrigins,IsolateOriginsForTesting',
  '--hide-scrollbars',
  '--mute-audio',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  // Conteneurs Docker / hébergement web : /dev/shm est souvent limité à 64 Mo.
  '--disable-dev-shm-usage',
];

/**
 * Mode « mémoire limitée » : activé par SCRIBCAPTURE_LOW_MEMORY=1, ou
 * automatiquement sur Render (RENDER=true, offre gratuite limitée à 512 Mo).
 */
function isLowMemory() {
  const flag = process.env.SCRIBCAPTURE_LOW_MEMORY;
  if (flag === '1') return true;
  if (flag === '0') return false;
  return process.env.RENDER === 'true';
}

/**
 * Environnement serverless (Vercel / AWS Lambda) : Chromium est fourni par
 * @sparticuz/chromium car aucun navigateur n'est installé sur l'hôte.
 */
function isServerless() {
  return (
    process.env.VERCEL === '1' ||
    process.env.VERCEL === 'true' ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)
  );
}

/**
 * Options de lancement. En mode mémoire limitée, on réduit l'empreinte de
 * Chromium pour rester sous 512 Mo de RAM.
 */
function launchArgs() {
  const args = [...LAUNCH_ARGS];
  if (isLowMemory()) {
    args.push(
      '--disable-gpu',
      '--disable-software-rasterizer',
      '--disable-accelerated-2d-canvas',
      '--enable-low-end-device-mode',
      '--disable-extensions',
      '--disable-component-update',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--disable-client-side-phishing-detection',
      '--disable-default-apps',
      '--no-first-run',
      '--renderer-process-limit=1',
      '--process-per-site',
      '--js-flags=--max-old-space-size=128'
    );
    // Un seul processus Chromium : indispensable pour tenir dans les 512 Mo de
    // l'offre gratuite Render. SCRIBCAPTURE_SINGLE_PROCESS=0 permet de revenir
    // à un lancement multi-processus si besoin. En serverless (Vercel, 2 Go),
    // @sparticuz/chromium gère lui-même ses processus.
    if (process.env.SCRIBCAPTURE_SINGLE_PROCESS !== '0' && !isServerless()) {
      args.push('--no-zygote', '--single-process');
    }
  }
  return args;
}

/**
 * Navigateurs installés sur la machine, du plus probable au moins probable.
 * Playwright-core n'embarque pas de navigateur : on utilise Chrome ou Edge déjà présent.
 */
function browserCandidates() {
  const list = [];
  const seen = new Set();

  const add = (executablePath, label) => {
    if (!executablePath) return;
    const resolved = path.resolve(executablePath);
    const key = resolved.toLowerCase();
    if (seen.has(key) || !fs.existsSync(resolved)) return;
    seen.add(key);
    list.push({ executablePath: resolved, label });
  };

  add(process.env.SCRIBCAPTURE_BROWSER_PATH, 'Navigateur personnalisé');

  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    const pf = process.env.ProgramFiles;
    const pfx86 = process.env['ProgramFiles(x86)'];

    add(local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Google Chrome');
    add(pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Google Chrome');
    add(pfx86 && path.join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'Google Chrome');
    add(pfx86 && path.join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'Microsoft Edge');
    add(pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'Microsoft Edge');
    add(local && path.join(local, 'Chromium', 'Application', 'chrome.exe'), 'Chromium');
  } else if (process.platform === 'darwin') {
    add('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'Google Chrome');
    add('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Microsoft Edge');
    add('/Applications/Chromium.app/Contents/MacOS/Chromium', 'Chromium');
  } else {
    add('/usr/bin/google-chrome', 'Google Chrome');
    add('/usr/bin/google-chrome-stable', 'Google Chrome');
    add('/usr/bin/chromium', 'Chromium');
    add('/usr/bin/chromium-browser', 'Chromium');
    add('/usr/local/bin/chromium', 'Chromium');
    add('/usr/bin/microsoft-edge', 'Microsoft Edge');
    add('/usr/bin/microsoft-edge-stable', 'Microsoft Edge');
  }

  return list;
}

function detectBrowser() {
  if (isServerless()) return 'Chromium serverless';
  return browserCandidates()[0]?.label || null;
}

async function launchServerlessBrowser() {
  try {
    // @sparticuz/chromium est un module ESM : import() dynamique obligatoire
    // (le require() d'un ESM échoue sur le runtime Vercel). Le spécificateur
    // reste littéral pour que le traceur de fichiers de Vercel embarque le
    // paquet (build/, package.json, bin/) et sa dépendance modern-tar.
    const chromiumModule = await import('@sparticuz/chromium');
    const sparticuz = chromiumModule.default || chromiumModule;
    const executablePath = await sparticuz.executablePath();
    // Le package @sparticuz/chromium injecte --headless='shell' (chrome
    // headless-shell) ; Playwright gère le mode headless via headless: true.
    // On retire la ligne pour laisser Playwright choisir le mode, avec un
    // User-Agent Linux/Chrome-158 (voir src/capture.js).
    const sparticuzArgs = (sparticuz.args || []).filter((arg) => arg !== '--headless=shell');
    const browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [...sparticuzArgs, ...launchArgs()],
    });
    return { browser, label: 'Chromium serverless' };
  } catch (err) {
    console.error('[ScribCapture] Échec du lancement de Chromium serverless :', err);
    throw new AppError(
      'BROWSER_NOT_FOUND',
      "Impossible de démarrer Chromium sur le serveur. Réessayez dans un instant.",
      500
    );
  }
}

async function launchBrowser() {
  if (isServerless()) {
    return launchServerlessBrowser();
  }

  const attempts = browserCandidates().map((candidate) => ({
    launch: { executablePath: candidate.executablePath },
    label: candidate.label,
  }));

  // Repli sur les canaux Playwright si le navigateur est installé dans un chemin inhabituel.
  for (const channel of ['chrome', 'msedge', 'chromium']) {
    attempts.push({
      launch: { channel },
      label: channel === 'msedge' ? 'Microsoft Edge' : channel === 'chrome' ? 'Google Chrome' : 'Chromium',
    });
  }

  const tried = new Set();
  let lastError = null;

  for (const attempt of attempts) {
    const key = JSON.stringify(attempt.launch);
    if (tried.has(key)) continue;
    tried.add(key);

    try {
      const browser = await chromium.launch({
        headless: true,
        args: launchArgs(),
        ...attempt.launch,
      });
      return { browser, label: attempt.label };
    } catch (err) {
      lastError = err;
    }
  }

  throw new AppError(
    'BROWSER_NOT_FOUND',
    "Google Chrome ou Microsoft Edge est introuvable sur cet ordinateur. Installez l'un d'eux, puis relancez Franck Book.",
    500
  );
}

module.exports = { launchBrowser, detectBrowser, isLowMemory, isServerless };
