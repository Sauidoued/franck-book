'use strict';

// Prépare la sortie statique du déploiement Vercel dans dist-vercel/ :
// - l'interface dédiée (vercel.html + vercel-app.js) devient index.html ;
// - les styles, polices et le logo sont repris de public/ ;
// - pdf-lib est copié depuis node_modules pour l'assemblage côté navigateur.
// Le serveur local/Render (server.js, public/index.html, public/app.js) n'est
// pas modifié.

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const outDir = path.join(root, 'dist-vercel');

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const asset of ['styles.css', 'logo.png', 'vercel-app.js', 'fonts']) {
  fs.cpSync(path.join(publicDir, asset), path.join(outDir, asset), { recursive: true });
}

const pdfLibSource = path.join(root, 'node_modules', 'pdf-lib', 'dist', 'pdf-lib.min.js');
if (!fs.existsSync(pdfLibSource)) {
  throw new Error('pdf-lib.min.js est introuvable : lancez npm install avant le build.');
}
fs.mkdirSync(path.join(outDir, 'vendor'), { recursive: true });
fs.copyFileSync(pdfLibSource, path.join(outDir, 'vendor', 'pdf-lib.min.js'));

const html = fs.readFileSync(path.join(publicDir, 'vercel.html'));
fs.writeFileSync(path.join(outDir, 'index.html'), html);
fs.writeFileSync(path.join(outDir, 'vercel.html'), html);

for (const required of [
  'index.html',
  'vercel-app.js',
  'styles.css',
  'logo.png',
  'vendor/pdf-lib.min.js',
  'fonts/manrope-latin.woff2',
]) {
  if (!fs.existsSync(path.join(outDir, required))) {
    throw new Error(`Sortie Vercel incomplète : ${required} manquant.`);
  }
}

console.log(`Franck Book (Vercel) : sortie statique prête dans ${path.relative(root, outDir)}`);
