'use strict';

const path = require('path');
const fsp = require('fs/promises');
const os = require('os');
const dgram = require('dgram');
const { spawn } = require('child_process');
const express = require('express');

const pkg = require('./package.json');
const { AppError } = require('./src/errors');
const { JobManager } = require('./src/jobs');
const { detectBrowser } = require('./src/browser');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DATA_DIR = path.join(__dirname, 'data', 'jobs');
const APK_PATH = path.join(
  __dirname,
  'android',
  'app',
  'build',
  'outputs',
  'apk',
  'release',
  'app-release.apk'
);
const DEFAULT_PORT = 3000;
const PORT_ATTEMPTS = 10;
// Par défaut le serveur écoute sur toutes les interfaces : le téléphone sur le
// même Wi-Fi peut ainsi le joindre sans câble USB ni « adb reverse ».
const DEFAULT_HOST = '0.0.0.0';
const DISCOVERY_PORT = 41234;
const DISCOVERY_PACKET = 'FRANCKBOOK_DISCOVER';
// APK publié dans la dernière release GitHub : servi par l'instance hébergée
// (Render) qui ne contient pas le dossier android/.
const APK_RELEASE_URL = 'https://github.com/Sauidoued/franck-book/releases/latest/download/franck-book.apk';

/** Adresses IPv4 locales utilisables par un téléphone sur le même réseau Wi-Fi. */
function lanIps() {
  const ips = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) {
        ips.push(entry.address);
      }
    }
  }
  return ips;
}

/**
 * Répond aux annonces UDP des applications Android : le téléphone diffuse
 * « FRANCKBOOK_DISCOVER » sur le port 41234, le serveur répond en unicast avec
 * son port réel (3000, 3001… si le port préféré était occupé).
 */
function startDiscoveryResponder(getPort) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    socket.on('error', (err) => {
      console.error('[ScribCapture] Découverte Wi-Fi indisponible :', err.message);
      try {
        socket.close();
      } catch {
        // socket déjà fermé
      }
      finish(null);
    });

    socket.on('message', (msg, rinfo) => {
      try {
        if (msg.toString('utf8').trim() !== DISCOVERY_PACKET) return;
        const reply = Buffer.from(
          JSON.stringify({
            app: 'franck-book',
            name: 'Franck Book',
            version: pkg.version,
            port: getPort(),
          })
        );
        socket.send(reply, rinfo.port, rinfo.address, () => {});
      } catch {
        // Requête malformée : ignorée.
      }
    });

    socket.bind(DISCOVERY_PORT, '0.0.0.0', () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // Sans broadcast, les réponses unicast fonctionnent toujours.
      }
      finish(socket);
    });
  });
}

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
      lan: lanIps(),
    });
  });

  // APK Android de Franck Book, pratique pour installer l'application sur le
  // téléphone depuis son navigateur, sans câble USB. En local, l'APK compilé
  // est servi directement ; sur l'instance hébergée (sans dossier android/),
  // on redirige vers l'APK joint à la dernière release GitHub.
  app.get('/app/franck-book.apk', async (req, res, next) => {
    let hasLocalApk = false;
    try {
      await fsp.access(APK_PATH);
      hasLocalApk = true;
    } catch {
      hasLocalApk = false;
    }
    if (!hasLocalApk) {
      res.setHeader('Cache-Control', 'no-store');
      return res.redirect(302, APK_RELEASE_URL);
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="franck-book.apk"');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(APK_PATH, (err) => {
      if (err && !res.headersSent) next(err);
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
 * @param {string} [options.host] Interface d'écoute (0.0.0.0 par défaut, pour le Wi-Fi).
 * @param {boolean} [options.discovery] Répondre aux recherches automatiques Android.
 */
async function startServer(options = {}) {
  const port = options.port !== undefined ? options.port : Number(process.env.PORT) || DEFAULT_PORT;
  const host = options.host || process.env.HOST || DEFAULT_HOST;
  const dataDir = options.dataDir || process.env.SCRIBCAPTURE_DATA_DIR || DEFAULT_DATA_DIR;
  const maxPages =
    options.maxPages !== undefined
      ? options.maxPages
      : Number(process.env.SCRIBCAPTURE_MAX_PAGES) > 0
        ? Number(process.env.SCRIBCAPTURE_MAX_PAGES)
        : 500;
  const discoveryEnabled =
    options.discovery !== undefined ? options.discovery : process.env.SCRIBCAPTURE_DISCOVERY !== '0';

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

  // Adresses à communiquer au téléphone : seulement si le serveur écoute
  // réellement sur le réseau local (pas limité à 127.0.0.1).
  let lanHosts = [];
  if (host === '0.0.0.0' || host === '::') {
    lanHosts = lanIps();
  } else if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    lanHosts = [host];
  }
  const exposedToLan = lanHosts.length > 0;
  const lanUrls = lanHosts.map((ip) => `http://${ip}:${actualPort}`);

  const discoverySocket = discoveryEnabled
    ? await startDiscoveryResponder(() => actualPort)
    : null;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (discoverySocket) {
      await new Promise((resolve) => {
        try {
          discoverySocket.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    await manager.shutdown();
    await new Promise((resolve) => server.close(() => resolve()));
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  };

  return {
    app,
    manager,
    server,
    url,
    port: actualPort,
    host,
    dataDir,
    lanUrls,
    exposedToLan,
    shouldOpen,
    discoveryPort: discoverySocket ? DISCOVERY_PORT : null,
    close,
  };
}

async function main() {
  const instance = await startServer();
  console.log('');
  console.log('  Franck Book est prêt.');
  console.log(`  Sur cet ordinateur : ${instance.url}`);

  if (instance.exposedToLan && instance.lanUrls.length > 0) {
    console.log(`  Sur votre téléphone (même Wi-Fi) : ${instance.lanUrls.join('   ')}`);
    console.log("  L'application Android trouve le serveur automatiquement sur le Wi-Fi.");
    try {
      await fsp.access(APK_PATH);
      console.log(`  Installer l'app Android : ${instance.lanUrls[0]}/app/franck-book.apk`);
    } catch {
      // APK non compilé : pas de lien d'installation.
    }
  } else {
    console.log("  Accès Wi-Fi désactivé (HOST=127.0.0.1) : le téléphone ne peut pas joindre ce serveur.");
  }

  console.log("  Laissez cette fenêtre ouverte pendant la capture. Ctrl+C pour arrêter.");
  console.log('');

  if (instance.shouldOpen) openInBrowser(instance.url);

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
