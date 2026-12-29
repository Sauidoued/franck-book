'use strict';

const pkg = require('../package.json');

module.exports = function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET');
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Méthode non autorisée.' } }));
    return;
  }

  const maxPages = Number(process.env.SCRIBCAPTURE_MAX_PAGES) > 0 ? Number(process.env.SCRIBCAPTURE_MAX_PAGES) : 500;

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      name: 'Franck Book',
      version: pkg.version,
      browser: 'Chromium serverless',
      maxPages,
      lan: [],
      runtime: 'vercel',
      batch: true,
    })
  );
};
