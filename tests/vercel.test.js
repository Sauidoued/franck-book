'use strict';

// Tests du mode serverless Vercel : fonctions API (sans navigateur) et sortie
// statique préparée par scripts/build-vercel.js.
// Lancement : npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const pkg = require('../package.json');
const infoHandler = require('../api/info');
const captureHandler = require('../api/capture');
const { captureBatch } = require('../src/serverless-capture');

const ROOT = path.resolve(__dirname, '..');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    writableEnded: false,
    destroyed: false,
    setHeader(key, value) {
      res.headers[String(key).toLowerCase()] = value;
    },
    end(chunk) {
      if (chunk !== undefined) res.body = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      res.writableEnded = true;
    },
  };
  return res;
}

function createMockReq(method, body) {
  const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
  const req = Readable.from(payload);
  req.method = method;
  req.headers = {};
  return req;
}

function jsonBody(res) {
  return JSON.parse(res.body);
}

test('Vercel : /api/info annonce le mode serverless', () => {
  const res = createMockRes();
  infoHandler(createMockReq('GET'), res);

  assert.equal(res.statusCode, 200);
  assert.match(res.headers['content-type'], /application\/json/);
  const data = jsonBody(res);
  assert.equal(data.name, 'Franck Book');
  assert.equal(data.version, pkg.version);
  assert.equal(data.runtime, 'vercel');
  assert.equal(data.batch, true);
  assert.equal(typeof data.maxPages, 'number');
});

test('Vercel : /api/info refuse les méthodes autres que GET/HEAD', () => {
  const res = createMockRes();
  infoHandler(createMockReq('POST', {}), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'GET');
});

test('Vercel : /api/capture refuse les méthodes autres que POST', async () => {
  const res = createMockRes();
  await captureHandler(createMockReq('GET'), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'POST');
  assert.equal(jsonBody(res).error.code, 'METHOD_NOT_ALLOWED');
});

test('Vercel : /api/capture rejette un JSON invalide', async () => {
  const res = createMockRes();
  await captureHandler(createMockReq('POST', '{invalide'), res);
  assert.equal(res.statusCode, 400);
  assert.equal(jsonBody(res).error.code, 'INVALID_JSON');
});

test('Vercel : /api/capture rejette les liens non Scribd', async () => {
  for (const url of ['https://example.com/document/123', 'javascript:alert(1)', '', 'https://scribd.com.evil.test/document/1']) {
    const res = createMockRes();
    await captureHandler(createMockReq('POST', { url, startPage: 1 }), res);
    assert.equal(res.statusCode, 400, `URL refusée attendue : ${url}`);
    const code = jsonBody(res).error.code;
    assert.ok(
      ['INVALID_URL', 'UNSUPPORTED_HOST', 'UNSUPPORTED_URL'].includes(code),
      `Code d'erreur inattendu pour ${url} : ${code}`
    );
  }
});

test('Vercel : /api/capture rejette une page de départ invalide', async () => {
  for (const startPage of [0, -2, 1.5, 'abc']) {
    const res = createMockRes();
    await captureHandler(
      createMockReq('POST', {
        url: 'https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1',
        startPage,
      }),
      res
    );
    assert.equal(res.statusCode, 400);
    assert.equal(jsonBody(res).error.code, 'INVALID_PAGE');
  }
});

test('Vercel : captureBatch valide la page de départ avant de lancer le navigateur', async () => {
  const outDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fb-vercel-test-'));
  try {
    await assert.rejects(
      captureBatch({
        url: 'https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1',
        outDir,
        startPage: 0,
      }),
      (err) => err && err.code === 'INVALID_PAGE' && err.status === 400
    );
  } finally {
    await fsp.rm(outDir, { recursive: true, force: true });
  }
});

test('Vercel : le build statique prépare l’interface dédiée et pdf-lib', () => {
  require('../scripts/build-vercel.js');

  const outDir = path.join(ROOT, 'dist-vercel');
  for (const file of [
    'index.html',
    'vercel.html',
    'vercel-app.js',
    'styles.css',
    'logo.png',
    'vendor/pdf-lib.min.js',
    'fonts/manrope-latin.woff2',
    'fonts/newsreader-normal-latin.woff2',
  ]) {
    assert.ok(fs.existsSync(path.join(outDir, file)), `${file} manquant dans dist-vercel/`);
  }

  const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.match(html, /\/vercel-app\.js/);
  assert.match(html, /\/vendor\/pdf-lib\.min\.js/);
  assert.doesNotMatch(html, /\/app\.js/);
  assert.doesNotMatch(html, /\/api\/jobs/);

  // Le serveur local/Render garde son propre frontend intact.
  const localHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(localHtml, /\/app\.js/);
  assert.doesNotMatch(localHtml, /\/vercel-app\.js/);
});

test('Vercel : le blocage Scribd propose le repli vers le serveur Render', () => {
  const vercelHtml = fs.readFileSync(path.join(ROOT, 'public', 'vercel.html'), 'utf8');
  assert.match(vercelHtml, /id="render-fallback"/);
  assert.match(vercelHtml, /franck-book\.onrender\.com/);
  const vercelJs = fs.readFileSync(path.join(ROOT, 'public', 'vercel-app.js'), 'utf8');
  assert.match(vercelJs, /VIEWER_UNAVAILABLE/);
  assert.match(vercelJs, /RENDER_FALLBACK_BASE = 'https:\/\/franck-book\.onrender\.com\/'/);
  assert.match(vercelJs, /\?url=\$\{encodeURIComponent/);
  const distJs = fs.readFileSync(path.join(ROOT, 'dist-vercel', 'vercel-app.js'), 'utf8');
  assert.match(distJs, /renderFallback/);
  // L'interface Render/local récupère le lien transmis (?url=...) et lance la capture.
  const localJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(localJs, /URLSearchParams\(window\.location\.search\)/);
  assert.match(localJs, /readSharedUrl\(\)/);
  // Le repli reste propre à la page Vercel : l'interface Render/local n'affiche pas ce bouton.
  const localHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.doesNotMatch(localHtml, /render-fallback/);
  assert.doesNotMatch(localHtml, /franck-book\.onrender\.com/);
});

test('Vercel : la configuration autorise les aperçus blob et le streaming', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const allHeaders = config.headers.flatMap((entry) => entry.headers);
  const csp = allHeaders.find((header) => header.key === 'Content-Security-Policy');
  assert.ok(csp, 'CSP manquante dans vercel.json');
  assert.match(csp.value, /img-src 'self' data: blob:/);
  assert.match(csp.value, /connect-src 'self'/);
  assert.equal(config.functions['api/capture.js'].maxDuration, 300);
  assert.match(config.functions['api/capture.js'].includeFiles, /@sparticuz\/chromium\/bin/);
  assert.ok(
    config.redirects.some((rule) => rule.source === '/app/franck-book.apk'),
    'redirection APK manquante'
  );
});
