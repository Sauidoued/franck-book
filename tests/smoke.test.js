'use strict';

// Tests de fumée de Franck Book : aucune connexion réseau ni navigateur requis.
// Lancement : npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument, PDFName } = require('pdf-lib');

const { AppError } = require('../src/errors');
const { extractScribdUrl, isScribdHost } = require('../src/url');
const { computePdfPageSize } = require('../src/capture');
const { buildPdfFromImages } = require('../src/pdf');
const { startServer, buildPdfFilename, contentDisposition } = require('../server');

// Petit JPEG 24 x 36 px (fond papier + trait corail) encodé en base64.
const TINY_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAkABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD9EPEnjPRvCP2f+1rz7J9o3eV+6d923Gfug4+8OvrWJ/wufwd/0GP/ACVm/wDiKPiT8Nv+Fhf2d/xMfsH2PzP+WHmb9+3/AGhjG39a4r/hm7/qYv8AyR/+2V8lia2ZRqtYeknDo36f4l18j7nL8LkFTDRljcRKNTW6Sdlq7fYfS3U9Q8N+M9G8Xfaf7JvPtf2fb5v7p027s4+8Bn7p6elFYnw2+G3/AAr3+0f+Jj9v+2eX/wAsPL2bN3+0c53fpRXp4aVaVJPERtPql6+r6eZ89mEMLTxMo4KblT0s3u9Ffout+h21FFFdR54UUUUAFFFFABRRRQB//9k=';

function errorCode(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof AppError, `AppError attendue, reçu : ${err}`);
    return err.code;
  }
  assert.fail('Une erreur était attendue.');
}

// ---------------------------------------------------------------------------
// Liens Scribd
// ---------------------------------------------------------------------------

test('extractScribdUrl accepte les liens de documents Scribd', () => {
  assert.equal(
    extractScribdUrl(
      'https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1'
    ),
    'https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1'
  );
  assert.equal(
    extractScribdUrl('https://www.scribd.com/presentation/12345/Expose'),
    'https://www.scribd.com/presentation/12345/Expose'
  );
  assert.equal(
    extractScribdUrl('https://www.scribd.com/embeds/98765/content'),
    'https://www.scribd.com/embeds/98765/content'
  );
});

test('extractScribdUrl nettoie un lien collé au milieu d’un texte', () => {
  assert.equal(
    extractScribdUrl('Regarde ce document : https://fr.scribd.com/document/42/Rapport.'),
    'https://fr.scribd.com/document/42/Rapport'
  );
  assert.equal(
    extractScribdUrl('(https://www.scribd.com/document/7/Notes?context=1#page=2)'),
    'https://www.scribd.com/document/7/Notes?context=1'
  );
  assert.equal(
    extractScribdUrl('fr.scribd.com/doc/99/Article'),
    'https://fr.scribd.com/doc/99/Article'
  );
  assert.equal(
    extractScribdUrl('http://fr.scribd.com/read/555/Livre'),
    'https://fr.scribd.com/read/555/Livre'
  );
});

test('extractScribdUrl refuse les textes sans lien ou les domaines non pris en charge', () => {
  assert.equal(errorCode(() => extractScribdUrl('')), 'INVALID_URL');
  assert.equal(errorCode(() => extractScribdUrl('bonjour tout le monde')), 'INVALID_URL');
  assert.equal(errorCode(() => extractScribdUrl(null)), 'INVALID_URL');
  assert.equal(
    errorCode(() => extractScribdUrl('https://example.com/document/123')),
    'UNSUPPORTED_HOST'
  );
  assert.equal(
    errorCode(() => extractScribdUrl('https://html.scribd.com/document/123')),
    'UNSUPPORTED_HOST'
  );
  assert.equal(
    errorCode(() => extractScribdUrl('https://img.scribd.com/document/123')),
    'UNSUPPORTED_HOST'
  );
  assert.equal(
    errorCode(() => extractScribdUrl('https://scribd.com.evil.example/document/123')),
    'UNSUPPORTED_HOST'
  );
});

test('extractScribdUrl refuse les pages Scribd qui ne sont pas des documents', () => {
  assert.equal(errorCode(() => extractScribdUrl('https://fr.scribd.com/')), 'UNSUPPORTED_URL');
  assert.equal(errorCode(() => extractScribdUrl('https://fr.scribd.com/upload')), 'UNSUPPORTED_URL');
  assert.equal(
    errorCode(() => extractScribdUrl('https://fr.scribd.com/user/123/Scribd')),
    'UNSUPPORTED_URL'
  );
});

test('isScribdHost reconnaît les sous-domaines de scribd.com uniquement', () => {
  assert.equal(isScribdHost('scribd.com'), true);
  assert.equal(isScribdHost('fr.scribd.com'), true);
  assert.equal(isScribdHost('https://fr.scribd.com/document/1'), true);
  assert.equal(isScribdHost('notscribd.com'), false);
  assert.equal(isScribdHost('scribd.com.evil.example'), false);
});

// ---------------------------------------------------------------------------
// Noms de fichiers et en-têtes HTTP
// ---------------------------------------------------------------------------

test('buildPdfFilename assainit le titre du document', () => {
  assert.equal(buildPdfFilename('Rapport : 2026/2027 ?'), 'Rapport 2026 2027.pdf');
  assert.equal(buildPdfFilename('Mon document.PDF'), 'Mon document.PDF');
  assert.equal(buildPdfFilename(''), 'Document Scribd.pdf');
  assert.equal(buildPdfFilename(null), 'Document Scribd.pdf');
  assert.equal(buildPdfFilename('a'.repeat(200)).length, 124);
});

test('contentDisposition fournit un nom ASCII et un nom UTF-8', () => {
  assert.equal(
    contentDisposition('Rapport été 2026.pdf'),
    'attachment; filename="Rapport_ete_2026.pdf"; filename*=UTF-8\'\'Rapport%20%C3%A9t%C3%A9%202026.pdf'
  );
  assert.match(contentDisposition('???'), /^attachment; filename="document-scribd\.pdf";/);
});

// ---------------------------------------------------------------------------
// Assemblage PDF
// ---------------------------------------------------------------------------

test('computePdfPageSize conserve les proportions du document', () => {
  assert.deepEqual(computePdfPageSize(432, 648), { width: 432, height: 648 });
  assert.deepEqual(computePdfPageSize(1200, 800), { width: 648, height: 432 });
  assert.deepEqual(computePdfPageSize(0, 0), { width: 432, height: 648 });
});

test('buildPdfFromImages assemble les captures JPEG en PDF paginé', async (t) => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'franck-book-pdf-'));
  t.after(() => fsp.rm(tmpDir, { recursive: true, force: true }));

  const images = [];
  for (let i = 1; i <= 3; i += 1) {
    const imagePath = path.join(tmpDir, `page-${i}.jpg`);
    await fsp.writeFile(imagePath, Buffer.from(TINY_JPEG_BASE64, 'base64'));
    images.push(imagePath);
  }
  const outputPath = path.join(tmpDir, 'document.pdf');

  const result = await buildPdfFromImages({
    images,
    outputPath,
    pageWidth: 432,
    pageHeight: 648,
    metadata: {
      title: 'Sanford Journal of Public Policy',
      author: 'Sanford',
      subject: 'PDF partiel : pages 1 à 3 sur 77',
    },
  });

  assert.equal(result.pages, 3);
  assert.equal(result.widthPt, 432);
  assert.equal(result.heightPt, 648);
  assert.ok(result.bytes > 0);

  const pdf = await PDFDocument.load(await fsp.readFile(outputPath));
  assert.equal(pdf.getPageCount(), 3);
  assert.equal(pdf.getTitle(), 'Sanford Journal of Public Policy');
  assert.equal(pdf.getAuthor(), 'Sanford');
  assert.equal(pdf.getSubject(), 'PDF partiel : pages 1 à 3 sur 77');
  assert.equal(pdf.getCreator(), 'Franck Book');
  assert.match(String(pdf.catalog.get(PDFName.of('Lang'))), /fr-FR/);
  for (const page of pdf.getPages()) {
    assert.equal(page.getWidth(), 432);
    assert.equal(page.getHeight(), 648);
  }
});

// ---------------------------------------------------------------------------
// API HTTP locale
// ---------------------------------------------------------------------------

test('API HTTP : information, page d’accueil, CSP et erreurs', async (t) => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'franck-book-api-'));
  const instance = await startServer({ port: 0, open: false, dataDir, maxPages: 77, discovery: false, host: '127.0.0.1' });
  t.after(async () => {
    await instance.close();
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  });

  const base = `http://127.0.0.1:${instance.port}`;
  const request = (route, options = {}) =>
    fetch(`${base}${route}`, {
      ...options,
      headers: { connection: 'close', ...(options.headers || {}) },
    });

  await t.test("GET /api/info décrit l'application", async () => {
    const res = await request('/api/info');
    assert.equal(res.status, 200);
    const info = await res.json();
    assert.equal(info.name, 'Franck Book');
    assert.equal(info.version, require('../package.json').version);
    assert.equal(info.maxPages, 77);
    assert.ok('browser' in info);
    assert.ok(Array.isArray(info.lan));
  });

  await t.test("GET / sert l'interface avec une CSP stricte", async () => {
    const res = await request('/');
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const html = await res.text();
    assert.match(html, /<title>Franck Book/);
    assert.match(html, /id="url-input"/);
  });

  await t.test('GET /api/jobs renvoie une liste vide au démarrage', async () => {
    const res = await request('/api/jobs');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { jobs: [] });
  });

  await t.test('POST /api/jobs refuse les requêtes invalides', async () => {
    let res = await request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/document/1' }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'UNSUPPORTED_HOST');

    res = await request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_URL');

    res = await request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'INVALID_JSON');
  });

  await t.test('Les captures inconnues renvoient 404', async () => {
    const routes = [
      ['GET', '/api/jobs/inconnu', 'JOB_NOT_FOUND'],
      ['DELETE', '/api/jobs/inconnu', 'JOB_NOT_FOUND'],
      ['GET', '/api/jobs/inconnu/pdf', 'JOB_NOT_FOUND'],
      ['GET', '/api/jobs/inconnu/pages/1', 'JOB_NOT_FOUND'],
      ['GET', '/api/inconnu', 'NOT_FOUND'],
    ];
    for (const [method, route, code] of routes) {
      const res = await request(route, { method });
      assert.equal(res.status, 404, `${method} ${route}`);
      assert.equal((await res.json()).error.code, code, `${method} ${route}`);
    }
  });
});
