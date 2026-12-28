'use strict';

const { AppError } = require('./errors');

const SCRIBD_HOST = /(^|\.)scribd\.com$/i;
const SCRIBD_DOC_PATH = /^\/(?:document|doc|presentation|read|embeds)\/\d+(?:\/|$)/i;

function isScribdHost(hostnameOrUrl) {
  try {
    const hostname = /^https?:\/\//i.test(hostnameOrUrl)
      ? new URL(hostnameOrUrl).hostname
      : hostnameOrUrl;
    return SCRIBD_HOST.test(String(hostname || ''));
  } catch {
    return false;
  }
}

/**
 * Extrait et normalise un lien de document Scribd depuis un texte collé.
 * Seuls les domaines Scribd et les chemins de documents sont acceptés :
 * le serveur ne peut pas être utilisé pour ouvrir une autre destination.
 */
function extractScribdUrl(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new AppError('INVALID_URL', 'Collez un lien Scribd pour lancer la capture.');
  }

  const text = input.trim();
  const withoutQueryPunctuation = (value) => value.replace(/[),.;!?]+$/g, '');

  const rawUrls = text.match(/https?:\/\/[^\s<>"']+/gi) || [];
  const bareUrls = text.match(/(?:[a-z0-9-]+\.)*scribd\.com\/[^\s<>"']+/gi) || [];
  const candidates = [...rawUrls.map(withoutQueryPunctuation), ...bareUrls.map(withoutQueryPunctuation)];

  if (candidates.length === 0) {
    throw new AppError(
      'INVALID_URL',
      "Ce texte ne contient pas de lien de document Scribd. Exemple : https://fr.scribd.com/document/…"
    );
  }

  let lastError = null;

  for (let candidate of candidates) {
    if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      lastError = new AppError('INVALID_URL', "Ce lien Scribd n'est pas valide. Vérifiez qu'il est complet.");
      continue;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      lastError = new AppError('INVALID_URL', 'Seuls les liens HTTP et HTTPS sont acceptés.');
      continue;
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!isScribdHost(hostname) || hostname.startsWith('html.') || hostname.startsWith('img')) {
      lastError = new AppError(
        'UNSUPPORTED_HOST',
        'Seuls les liens Scribd sont pris en charge. Exemple : https://fr.scribd.com/document/…'
      );
      continue;
    }

    if (!SCRIBD_DOC_PATH.test(parsed.pathname)) {
      lastError = new AppError(
        'UNSUPPORTED_URL',
        "Ce lien Scribd ne pointe pas vers un document lisible. Ouvrez le document, puis copiez l'adresse de la page."
      );
      continue;
    }

    parsed.protocol = 'https:';
    parsed.hash = '';
    return parsed.toString();
  }

  throw lastError || new AppError('INVALID_URL', "Ce lien Scribd n'est pas valide.");
}

module.exports = { extractScribdUrl, isScribdHost };
