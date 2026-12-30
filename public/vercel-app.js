'use strict';

// Application Franck Book pour le déploiement serverless Vercel :
// la capture se fait par lots streamés (NDJSON) depuis /api/capture et le PDF
// est assemblé directement dans le navigateur avec pdf-lib.
(() => {
  const EXAMPLE_URL =
    'https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1';

  const SCRIBD_LINK_PATTERN =
    /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*scribd\.com\/(?:document|doc|presentation|read|embeds)\/\d+/i;
  const MAX_AUTO_RETRIES = 3;

  const $ = (id) => document.getElementById(id);

  const els = {
    serverPill: $('server-pill'),
    serverPillText: $('server-pill-text'),

    form: $('capture-form'),
    fieldShell: $('field-shell'),
    input: $('url-input'),
    clearBtn: $('clear-btn'),
    pasteBtn: $('paste-btn'),
    fieldError: $('field-error'),
    submitBtn: $('submit-btn'),
    submitLabel: $('submit-label'),

    stageCard: $('stage-card'),
    stageKicker: $('stage-kicker'),
    stageStateText: $('stage-state-text'),
    stageFootCount: $('stage-foot-count'),

    paneIdle: $('pane-idle'),
    paneActive: $('pane-active'),
    paneDone: $('pane-done'),
    paneError: $('pane-error'),

    previewSkeleton: $('preview-skeleton'),
    previewImg: $('preview-img'),
    previewChip: $('preview-chip'),
    pageNow: $('page-now'),
    pageTotal: $('page-total'),

    activeEyebrow: $('active-eyebrow'),
    activeMessage: $('active-message'),
    activeDoc: $('active-doc'),
    progressLabel: $('progress-label'),
    progressPct: $('progress-pct'),
    progressTrack: $('progress-track'),
    progressFill: $('progress-fill'),
    statTimer: $('stat-timer'),
    statPages: $('stat-pages'),
    cancelBtn: $('cancel-btn'),
    cancelBtnText: $('cancel-btn-text'),

    doneImg: $('done-img'),
    doneSheetFallback: $('done-sheet-fallback'),
    doneTitle: $('done-title'),
    donePages: $('done-pages'),
    doneSize: $('done-size'),
    doneDuration: $('done-duration'),
    doneNotice: $('done-notice'),
    doneNoticeText: $('done-notice-text'),
    downloadBtn: $('download-btn'),
    downloadLabel: $('download-label'),
    againBtn: $('again-btn'),

    errorTitle: $('error-title'),
    errorMessage: $('error-message'),
    renderFallback: $('render-fallback'),
    retryBtn: $('retry-btn'),
    retryBtnText: $('retry-btn-text'),

    exampleLink: $('example-link'),
    history: $('captures'),
    historyGrid: $('history-grid'),
    footerVersion: $('footer-version'),

    toast: $('toast'),
  };

  const state = {
    active: false,
    capture: null,
    tickTimer: null,
    previewPage: 0,
    submitting: false,
    lastUrl: '',
    toastTimer: null,
    toastHideTimer: null,
  };

  // ------------------------------------------------------------------------
  // Utilitaires
  // ------------------------------------------------------------------------

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function formatClock(totalSeconds) {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    return hours > 0 ? `${hours}:${pad2(minutes)}:${pad2(rest)}` : `${pad2(minutes)}:${pad2(rest)}`;
  }

  function formatDuration(ms) {
    const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (seconds < 1) return '< 1 s';
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    if (minutes < 60) return rest === 0 ? `${minutes} min` : `${minutes} min ${pad2(rest)} s`;
    const hours = Math.floor(minutes / 60);
    const restMinutes = minutes % 60;
    return `${hours} h ${pad2(restMinutes)} min`;
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} Ko`;
    const mega = value / (1024 * 1024);
    const digits = mega >= 100 ? 0 : 1;
    return `${mega.toFixed(digits).replace('.', ',')} Mo`;
  }

  function plural(count, singular = 'page', pluralForm = 'pages') {
    return `${count} ${count > 1 ? pluralForm : singular}`;
  }

  function looksLikeScribdUrl(text) {
    return SCRIBD_LINK_PATTERN.test(String(text || ''));
  }

  function extractFirstUrl(text) {
    const match = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
    if (match) return match[0].replace(/[),.;!?]+$/g, '');
    return String(text || '').trim();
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

  function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function isAbortError(err) {
    return Boolean(err && (err.name === 'AbortError' || err.code === 20));
  }

  function setServerStatus(online) {
    els.serverPill.classList.toggle('is-offline', !online);
    els.serverPillText.textContent = online ? 'Prêt' : 'Serveur indisponible';
  }

  function showToast(message) {
    clearTimeout(state.toastTimer);
    clearTimeout(state.toastHideTimer);
    els.toast.textContent = message;
    els.toast.hidden = false;
    void els.toast.offsetWidth;
    els.toast.classList.add('is-visible');
    state.toastTimer = setTimeout(() => {
      els.toast.classList.remove('is-visible');
      state.toastHideTimer = setTimeout(() => {
        els.toast.hidden = true;
      }, 260);
    }, 3600);
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, { cache: 'no-store', ...options });
    } catch {
      setServerStatus(false);
      throw new Error("Le serveur ne répond pas. Vérifiez votre connexion internet puis réessayez.");
    }

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    setServerStatus(true);

    if (!response.ok) {
      const error = new Error(
        (data && data.error && data.error.message) || `Erreur inattendue (${response.status}).`
      );
      error.code = data && data.error && data.error.code;
      throw error;
    }

    return data;
  }

  // ------------------------------------------------------------------------
  // Formulaire
  // ------------------------------------------------------------------------

  function updateClearButton() {
    els.clearBtn.hidden = !els.input.value || els.input.disabled;
  }

  function showFieldError(message) {
    els.fieldError.textContent = message;
    els.fieldError.hidden = false;
    els.input.setAttribute('aria-invalid', 'true');
    els.fieldShell.classList.remove('is-invalid');
    void els.fieldShell.offsetWidth;
    els.fieldShell.classList.add('is-invalid');
  }

  function clearFieldError() {
    els.fieldError.hidden = true;
    els.fieldError.textContent = '';
    els.input.removeAttribute('aria-invalid');
    els.fieldShell.classList.remove('is-invalid');
  }

  function setFormBusy(busy) {
    state.submitting = busy;
    els.input.disabled = busy;
    els.pasteBtn.disabled = busy;
    els.submitBtn.disabled = busy;
    els.submitBtn.classList.toggle('is-busy', busy);
    els.fieldShell.classList.toggle('is-busy', busy);
    els.submitLabel.textContent = busy ? 'Capture en cours…' : 'Capturer en PDF';
    updateClearButton();
  }

  function resetPreview() {
    state.previewPage = 0;
    els.previewImg.hidden = true;
    els.previewImg.removeAttribute('src');
    els.previewImg.classList.remove('page-flash');
    els.previewSkeleton.hidden = false;
    els.previewSkeleton.querySelector('span').textContent = 'En attente de la première page…';
    els.previewChip.hidden = true;
    els.pageNow.textContent = '0';
    els.pageTotal.textContent = '—';
  }

  function releaseCapture(capture) {
    if (!capture) return;
    for (const page of capture.pages || []) {
      if (page.url) {
        try {
          URL.revokeObjectURL(page.url);
        } catch {
          // ignore
        }
      }
    }
    if (capture.pdfUrl) {
      try {
        URL.revokeObjectURL(capture.pdfUrl);
      } catch {
        // ignore
      }
    }
    capture.pages = [];
    capture.pdfUrl = null;
    capture.pdfBlob = null;
    capture.captured = 0;
  }

  // ------------------------------------------------------------------------
  // Scène et états
  // ------------------------------------------------------------------------

  function setStage(stage, visualState = stage) {
    els.paneIdle.hidden = stage !== 'idle';
    els.paneActive.hidden = stage !== 'active';
    els.paneDone.hidden = stage !== 'done';
    els.paneError.hidden = stage !== 'error';

    els.stageCard.dataset.state = visualState;
    els.stageKicker.textContent =
      { idle: 'Aperçu', active: 'Capture en direct', done: 'Résultat', error: 'Oups' }[stage] ||
      'Aperçu';
  }

  function setStatePill(text) {
    els.stageStateText.textContent = text;
  }

  function updateTimer(capture) {
    if (!capture) return;
    const start = capture.startedAt || Date.now();
    els.statTimer.textContent = formatClock((Date.now() - start) / 1000);
  }

  function startTicker() {
    stopTicker();
    state.tickTimer = setInterval(() => {
      if (state.capture && state.active) updateTimer(state.capture);
    }, 1000);
  }

  function stopTicker() {
    if (state.tickTimer) {
      clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
  }

  function updateCaptureProgress(capture) {
    const total = capture.pageCount || 0;
    if (total > 0) {
      const captured = capture.pages.length;
      capture.progress = Math.max(
        capture.progress || 0,
        Math.min(95, Math.round(4 + (captured / total) * 91))
      );
    }
  }

  function renderActive(capture) {
    const visualState =
      capture.status === 'starting' || capture.status === 'capturing'
        ? 'active'
        : capture.status === 'assembling'
          ? 'assembling'
          : 'queued';
    setStage('active', visualState);

    const pills = {
      queued: 'En attente',
      starting: 'Initialisation',
      capturing: 'Capture en cours',
      assembling: 'Assemblage',
    };
    setStatePill(pills[capture.status] || 'En cours');

    let eyebrow = 'Capture en cours';
    let message = capture.message || 'Capture en cours…';

    if (capture.status === 'starting') {
      eyebrow = 'Initialisation';
      message = capture.message || 'Ouverture du navigateur…';
    } else if (capture.status === 'capturing') {
      eyebrow = 'Capture en cours';
      const total = capture.pageCount || 0;
      const captured = capture.pages.length;
      if (total > 0) {
        message =
          captured >= total
            ? 'Finalisation de la capture…'
            : capture.message || `Capture de la page ${Math.min(capture.currentPage || captured + 1, total)} sur ${total}`;
      } else {
        message = capture.message || 'Préparation de la capture…';
      }
    } else if (capture.status === 'assembling') {
      eyebrow = 'Dernière étape';
      message = capture.message || 'Assemblage du PDF…';
    }

    els.activeEyebrow.textContent = eyebrow;
    els.activeMessage.textContent = message;

    if (capture.title) {
      els.activeDoc.textContent = capture.title;
      els.activeDoc.hidden = false;
    } else {
      els.activeDoc.hidden = true;
    }

    const progress = Math.max(0, Math.min(100, Math.round(Number(capture.progress) || 0)));
    els.progressPct.textContent = `${progress} %`;
    els.progressFill.style.width = `${progress}%`;
    els.progressTrack.setAttribute('aria-valuenow', String(progress));
    els.progressLabel.textContent = capture.status === 'assembling' ? 'Assemblage' : 'Progression';

    const total = capture.pageCount || 0;
    const captured = capture.pages.length;
    els.pageNow.textContent = String(captured);
    els.pageTotal.textContent = total > 0 ? String(total) : '—';
    els.previewChip.hidden = captured <= 0;
    els.statPages.textContent = total > 0 ? `${captured} / ${total}` : String(captured);
    els.stageFootCount.textContent =
      total > 0 ? `${captured} / ${total} pages` : captured > 0 ? plural(captured) : '0 page';

    if (captured > state.previewPage && captured > 0) {
      state.previewPage = captured;
      const page = capture.pages[capture.pages.length - 1];
      els.previewImg.src = page.url;
      els.previewImg.hidden = false;
      els.previewSkeleton.hidden = true;
      els.previewImg.classList.remove('page-flash');
      void els.previewImg.offsetWidth;
      els.previewImg.classList.add('page-flash');
    }

    updateTimer(capture);
  }

  function renderDone(capture) {
    stopTicker();
    setStage('done', 'done');
    setStatePill('Terminé');

    const pages = capture.pages.length;
    const totalPages = capture.pageCount || pages;
    const restriction = capture.partial && capture.restriction ? capture.restriction : null;
    const title = capture.title || 'Document Scribd';
    const durationMs = (capture.completedAt || Date.now()) - (capture.startedAt || Date.now());

    els.doneTitle.textContent = title;
    els.doneTitle.title = title;
    els.donePages.textContent = restriction ? `${pages} / ${totalPages}` : String(pages);
    els.doneSize.textContent = formatBytes(capture.pdfBytes || 0);
    els.doneDuration.textContent = formatDuration(durationMs);
    els.doneNotice.hidden = !restriction;
    if (restriction) {
      els.doneNoticeText.textContent =
        restriction.message ||
        `Scribd a demandé le déverrouillage à la page ${restriction.page || pages + 1} sur ${totalPages}. Seules les ${pages} pages affichées librement ont été enregistrées.`;
    }
    els.downloadLabel.textContent = restriction ? 'Télécharger le PDF partiel' : 'Télécharger le PDF';
    els.downloadBtn.href = capture.pdfUrl || '#';
    els.downloadBtn.download = buildPdfFilename(title);
    els.stageFootCount.textContent = restriction ? `${pages} / ${totalPages} pages` : plural(pages);

    if (capture.pages.length > 0) {
      els.doneImg.src = capture.pages[0].url;
      els.doneImg.hidden = false;
      els.doneSheetFallback.hidden = true;
    } else {
      els.doneImg.hidden = true;
      els.doneSheetFallback.hidden = false;
    }
  }

  // Repli honnête quand Scribd bloque les serveurs Vercel : le même lien est
  // confié au serveur Render de Franck Book, qui capture réellement le document.
  const RENDER_FALLBACK_BASE = 'https://franck-book.onrender.com/';

  function renderError(capture) {
    stopTicker();
    setStage('error', 'error');
    setStatePill('Interrompu');

    const code = capture.error && capture.error.code;
    const blocked = code === 'VIEWER_UNAVAILABLE';
    els.errorTitle.textContent = blocked
      ? "Scribd n'a pas affiché le lecteur"
      : code === 'BROWSER_NOT_FOUND'
        ? 'Navigateur indisponible'
        : code === 'DOCUMENT_RESTRICTED'
          ? 'Document restreint par Scribd'
          : "La capture s'est arrêtée";
    els.errorMessage.textContent = blocked
      ? "Depuis les serveurs de Vercel, Scribd affiche souvent une page de vérification (CAPTCHA « Client Challenge ») et n'ouvre pas le lecteur. Franck Book ne contourne pas cette vérification. Continuez sur le serveur Render de Franck Book : le même lien y sera capturé automatiquement (le service peut mettre jusqu'à une minute à se réveiller)."
      : (capture.error && capture.error.message) || "Une erreur inattendue a interrompu la capture.";
    if (els.renderFallback) {
      const target = capture.url || state.lastUrl || '';
      els.renderFallback.hidden = !blocked;
      if (blocked) {
        els.renderFallback.href =
          RENDER_FALLBACK_BASE + (target ? `?url=${encodeURIComponent(target)}` : '');
      }
    }
    els.retryBtnText.textContent = capture.url || state.lastUrl ? 'Réessayer' : 'Coller un lien';
    els.stageFootCount.textContent = '0 page';
  }

  function showStageIdle() {
    stopTicker();
    state.active = false;
    state.capture = null;
    resetPreview();
    setStage('idle', 'idle');
    setStatePill('En veille');
    els.stageFootCount.textContent = '0 page';
    setFormBusy(false);
    updateClearButton();
  }

  function finishWithError(capture, message, code) {
    stopTicker();
    state.active = false;
    capture.status = 'error';
    capture.error = { code: code || 'CAPTURE_FAILED', message };
    // Les pages partielles ne sont pas conservées en cas d'erreur.
    releaseCapture(capture);
    state.previewPage = 0;
    resetPreview();
    setFormBusy(false);
    renderError(capture);
  }

  function finalizeCancel(capture) {
    if (!capture || capture.uiCancelled) return;
    capture.uiCancelled = true;
    capture.cancelled = true;
    stopTicker();
    state.active = false;
    capture.status = 'cancelled';
    releaseCapture(capture);
    state.previewPage = 0;
    resetPreview();
    setFormBusy(false);

    setStage('error', 'error');
    setStatePill('Annulée');
    els.errorTitle.textContent = 'Capture annulée';
    els.errorMessage.textContent =
      "La capture a été interrompue avant l'assemblage du PDF. Aucune page n'a été enregistrée.";
    els.retryBtnText.textContent = 'Relancer la capture';
    els.stageFootCount.textContent = '0 page';
  }

  function cancelCurrentCapture() {
    const capture = state.capture;
    if (!capture || !state.active || capture.cancelled || els.cancelBtn.disabled) return;
    els.cancelBtn.disabled = true;
    els.cancelBtnText.textContent = 'Annulation…';
    capture.cancelled = true;
    try {
      capture.controller.abort();
    } catch {
      // ignore
    }
    finalizeCancel(capture);
  }

  // ------------------------------------------------------------------------
  // Capture serverless par lots
  // ------------------------------------------------------------------------

  function createCapture(url) {
    return {
      id: `vercel-${Date.now().toString(36)}`,
      url,
      status: 'starting',
      title: '',
      author: '',
      pageCount: 0,
      currentPage: 0,
      captured: 0,
      progress: 2,
      message: 'Ouverture du navigateur…',
      startedAt: Date.now(),
      completedAt: null,
      pages: [],
      pdfWidth: 432,
      pdfHeight: 648,
      pdfUrl: null,
      pdfBlob: null,
      pdfBytes: 0,
      partial: false,
      restriction: null,
      error: null,
      controller: new AbortController(),
      cancelled: false,
      uiCancelled: false,
    };
  }

  async function readNdjson(response, onEvent) {
    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      onEvent(event);
    };

    if (!response.body || typeof response.body.getReader !== 'function') {
      const text = await response.text();
      for (const line of text.split('\n')) handleLine(line);
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        handleLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
      }
    }
    buffer += decoder.decode();
    handleLine(buffer);
  }

  function applyEvent(capture, event) {
    if (!event || capture !== state.capture || capture.cancelled) return;

    if (event.type === 'meta') {
      capture.title = event.title || capture.title || 'Document Scribd';
      capture.author = event.author || capture.author || '';
      capture.pageCount = Number(event.pageCount) || capture.pageCount || 0;
      capture.totalPages = Number(event.totalPages) || capture.pageCount;
      capture.pdfWidth = Number(event.pdfWidth) || capture.pdfWidth;
      capture.pdfHeight = Number(event.pdfHeight) || capture.pdfHeight;
      capture.status = 'capturing';
      capture.progress = Math.max(capture.progress, 4);
      updateCaptureProgress(capture);
      renderActive(capture);
      return;
    }

    if (event.type === 'status') {
      capture.message = event.message || capture.message;
      if (capture.pages.length === 0) capture.status = 'starting';
      renderActive(capture);
      return;
    }

    if (event.type === 'progress') {
      capture.status = 'capturing';
      capture.currentPage = Number(event.page) || capture.currentPage;
      capture.message = event.message || capture.message;
      updateCaptureProgress(capture);
      renderActive(capture);
      return;
    }

    if (event.type === 'page') {
      const bytes = base64ToBytes(event.data);
      const blob = new Blob([bytes], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      capture.pages.push({
        page: Number(event.page) || capture.pages.length + 1,
        bytes: Number(event.bytes) || bytes.length,
        width: Number(event.width) || 0,
        height: Number(event.height) || 0,
        blob,
        url,
      });
      capture.captured = capture.pages.length;
      capture.currentPage = capture.pages[capture.pages.length - 1].page;
      capture.status = 'capturing';
      if (event.pageCount) capture.pageCount = capture.pageCount || Number(event.pageCount);
      updateCaptureProgress(capture);
      renderActive(capture);
    }
  }

  async function requestBatch(capture, startPage) {
    let response;
    try {
      response = await fetch('/api/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: capture.url, startPage }),
        signal: capture.controller.signal,
        cache: 'no-store',
      });
    } catch (err) {
      if (capture.cancelled || isAbortError(err)) throw err;
      setServerStatus(false);
      const error = new Error(
        "La connexion au serveur a échoué. Vérifiez votre connexion internet puis réessayez."
      );
      error.transport = true;
      throw error;
    }

    setServerStatus(true);

    if (!response.ok) {
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      const error = new Error(
        (data && data.error && data.error.message) ||
          (response.status === 504 || response.status === 502 || response.status === 503
            ? 'Le serveur de capture a mis trop de temps à répondre. Réessayez dans un instant.'
            : `Erreur du serveur (${response.status}).`)
      );
      error.code = data && data.error && data.error.code;
      error.fromServer = Boolean(data && data.error);
      error.status = response.status;
      error.transport = !error.fromServer;
      throw error;
    }

    let batchEnd = null;
    let serverError = null;

    try {
      await readNdjson(response, (event) => {
        if (!event || typeof event !== 'object') return;
        if (event.type === 'batch_end') {
          batchEnd = event;
          return;
        }
        if (event.type === 'error') {
          const error = new Error(
            (event.error && event.error.message) || "La capture s'est arrêtée sur le serveur."
          );
          error.code = event.error && event.error.code;
          error.fromServer = true;
          serverError = error;
          return;
        }
        applyEvent(capture, event);
      });
    } catch (err) {
      if (capture.cancelled || isAbortError(err)) throw err;
      const error = new Error("La connexion avec le serveur s'est interrompue avant la fin du lot.");
      error.transport = true;
      throw error;
    }

    if (capture.cancelled) throw new DOMException('Capture annulée', 'AbortError');
    if (serverError) throw serverError;
    if (!batchEnd) {
      const error = new Error("La connexion avec le serveur s'est interrompue avant la fin du lot.");
      error.transport = true;
      throw error;
    }
    return batchEnd;
  }

  async function assemblePdf(capture) {
    const PDFLib = window.PDFLib;
    if (!PDFLib || !PDFLib.PDFDocument) {
      throw new Error("La bibliothèque d'assemblage PDF n'a pas pu être chargée. Rechargez la page puis réessayez.");
    }

    const { PDFDocument } = PDFLib;
    const pdf = await PDFDocument.create();
    const now = new Date();
    const dateLabel = now.toLocaleDateString('fr-FR');
    const restriction = capture.restriction;
    const subject =
      capture.partial && restriction
        ? `Document Scribd capturé le ${dateLabel} — PDF partiel : pages 1 à ${capture.pages.length} sur ${capture.pageCount} (déverrouillage demandé par Scribd à la page ${restriction.page || capture.pages.length + 1})`
        : `Document Scribd capturé le ${dateLabel}`;

    pdf.setTitle(capture.title || 'Document Scribd');
    if (capture.author) pdf.setAuthor(capture.author);
    pdf.setSubject(subject);
    pdf.setCreator('Franck Book');
    pdf.setProducer('Franck Book (pdf-lib)');
    pdf.setCreationDate(now);
    pdf.setModificationDate(now);
    pdf.setLanguage('fr-FR');

    const width = capture.pdfWidth || 432;
    const height = capture.pdfHeight || 648;

    for (const page of capture.pages) {
      const bytes = new Uint8Array(await page.blob.arrayBuffer());
      const image = await pdf.embedJpg(bytes);
      const pdfPage = pdf.addPage([width, height]);
      pdfPage.drawImage(image, { x: 0, y: 0, width, height });
    }

    const bytes = await pdf.save({ useObjectStreams: true, addDefaultPage: false });
    return new Blob([bytes], { type: 'application/pdf' });
  }

  async function finishCapture(capture) {
    capture.status = 'assembling';
    capture.progress = Math.max(capture.progress, 96);
    capture.message = capture.partial ? 'Assemblage du PDF partiel…' : 'Assemblage du PDF…';
    renderActive(capture);
    setStatePill('Assemblage');

    // Laisse le navigateur peindre l'état « Assemblage » avant le calcul.
    await sleep(30);

    let pdfBlob;
    try {
      pdfBlob = await assemblePdf(capture);
    } catch (err) {
      const error = new Error(
        "Les pages ont été capturées, mais l'assemblage du PDF a échoué. Le document est peut-être trop volumineux pour la mémoire de cet appareil."
      );
      error.code = 'PDF_FAILED';
      throw error;
    }

    if (capture !== state.capture || capture.cancelled) {
      return;
    }

    capture.pdfBlob = pdfBlob;
    capture.pdfBytes = pdfBlob.size;
    capture.pdfUrl = URL.createObjectURL(pdfBlob);
    capture.status = 'done';
    capture.completedAt = Date.now();
    capture.progress = 100;
    capture.message = capture.partial
      ? `PDF partiel prêt : ${capture.pages.length} pages sur ${capture.pageCount}.`
      : 'PDF prêt à télécharger.';

    state.active = false;
    setFormBusy(false);
    renderDone(capture);
  }

  async function runCapture(rawUrl) {
    if (state.capture) {
      releaseCapture(state.capture);
      state.capture = null;
    }

    const capture = createCapture(rawUrl);
    state.capture = capture;
    state.active = true;
    state.previewPage = 0;

    els.cancelBtn.disabled = false;
    els.cancelBtnText.textContent = 'Annuler la capture';
    resetPreview();
    setFormBusy(true);
    clearFieldError();
    startTicker();
    renderActive(capture);

    if (window.matchMedia('(max-width: 960px)').matches) {
      setTimeout(() => {
        els.stageCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 140);
    }

    let nextPage = 1;
    let stalls = 0;

    try {
      while (state.active && capture === state.capture) {
        const before = capture.pages.length;
        let batchEnd;

        try {
          batchEnd = await requestBatch(capture, nextPage);
        } catch (err) {
          if (capture.cancelled || isAbortError(err)) {
            finalizeCancel(capture);
            return;
          }

          // Le flux a été coupé après réception de pages : on reprend au lot
          // suivant sans perdre les pages déjà affichées dans le navigateur.
          if (capture.pages.length > before) {
            nextPage = capture.pages[capture.pages.length - 1].page + 1;
            stalls = 0;
            capture.status = 'starting';
            capture.message = `Reprise de la capture à la page ${nextPage}…`;
            renderActive(capture);
            continue;
          }

          // Coupure réseau / timeout sans page reçue : nouvelles tentatives.
          if (!err.fromServer && stalls < MAX_AUTO_RETRIES) {
            stalls += 1;
            capture.status = capture.pages.length > 0 ? 'starting' : capture.status;
            capture.message = `Connexion interrompue, nouvelle tentative (${stalls}/${MAX_AUTO_RETRIES})…`;
            renderActive(capture);
            await sleep(1200 * stalls);
            continue;
          }

          throw err;
        }

        if (capture !== state.capture || capture.cancelled) {
          finalizeCancel(capture);
          return;
        }

        stalls = 0;
        if (batchEnd.done) {
          capture.partial = Boolean(batchEnd.partial);
          capture.restriction = batchEnd.restriction || null;
          break;
        }

        nextPage = Number(batchEnd.nextPage) || 0;
        if (!nextPage || nextPage > capture.pageCount) break;

        capture.status = 'starting';
        capture.message = `Chargement de la suite (page ${nextPage} sur ${capture.pageCount})…`;
        renderActive(capture);
      }

      if (!state.active || capture !== state.capture || capture.cancelled) return;

      if (capture.pages.length === 0) {
        const error = new Error("Aucune page n'a été capturée. Réessayez dans un instant.");
        error.code = 'PAGE_UNAVAILABLE';
        throw error;
      }

      await finishCapture(capture);
    } catch (err) {
      if (capture.cancelled || isAbortError(err)) {
        finalizeCancel(capture);
        return;
      }
      finishWithError(
        capture,
        (err && err.message) || "Une erreur inattendue a interrompu la capture.",
        (err && err.code) || 'CAPTURE_FAILED'
      );
    }
  }

  // ------------------------------------------------------------------------
  // Actions
  // ------------------------------------------------------------------------

  async function startCapture() {
    if (state.submitting || state.active) return;

    const raw = els.input.value.trim();
    if (!raw) {
      showFieldError('Collez un lien Scribd pour lancer la capture.');
      els.input.focus();
      return;
    }

    if (!looksLikeScribdUrl(raw)) {
      showFieldError(
        "Ce lien n'est pas un lien de document Scribd valide. Exemple : https://fr.scribd.com/document/…"
      );
      els.input.focus();
      return;
    }

    clearFieldError();
    state.lastUrl = raw;
    els.input.value = '';
    updateClearButton();
    els.input.blur();

    await runCapture(raw);
  }

  async function handlePasteText(text) {
    if (state.submitting || state.active) return;

    if (!text || !String(text).trim()) {
      showToast('Le presse-papiers est vide.');
      els.input.focus();
      return;
    }

    const candidate = extractFirstUrl(text);
    els.input.value = candidate;
    updateClearButton();

    if (looksLikeScribdUrl(text)) {
      clearFieldError();
      await startCapture();
    } else {
      showFieldError("Le presse-papiers ne contient pas de lien de document Scribd.");
      els.input.focus();
    }
  }

  window.__scribcaptureReceiveClipboard = (text) => {
    if (state.submitting || state.active) return;
    void handlePasteText(text);
  };

  async function handlePasteClick() {
    if (state.submitting || state.active) return;

    const nativeBridge = window.ScribCaptureNative;
    if (nativeBridge && typeof nativeBridge.pasteFromClipboard === 'function') {
      nativeBridge.pasteFromClipboard();
      return;
    }

    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      showToast('Presse-papiers indisponible : utilisez Ctrl+V dans le champ.');
      els.input.focus();
      return;
    }

    try {
      const text = await navigator.clipboard.readText();
      await handlePasteText(text);
    } catch {
      showToast('Accès au presse-papiers refusé. Collez avec Ctrl+V dans le champ.');
      els.input.focus();
    }
  }

  function handlePasteEvent() {
    setTimeout(() => {
      updateClearButton();
      if (state.submitting || state.active) return;

      const text = els.input.value;
      if (!text.trim()) return;

      if (looksLikeScribdUrl(text)) {
        clearFieldError();
        void startCapture();
      } else if (/https?:\/\//i.test(text) || /scribd\.com/i.test(text)) {
        showFieldError(
          "Ce lien n'est pas un document Scribd valide. Exemple : https://fr.scribd.com/document/…"
        );
      }
    }, 0);
  }

  function resetForNewCapture() {
    if (state.active) return;
    if (state.capture) {
      releaseCapture(state.capture);
      state.capture = null;
    }
    showStageIdle();
    els.input.value = '';
    clearFieldError();
    updateClearButton();
    els.input.focus();
  }

  async function retryLast() {
    if (state.submitting || state.active) return;
    const candidate = els.input.value.trim() || state.lastUrl;
    if (state.capture) {
      releaseCapture(state.capture);
      state.capture = null;
    }
    showStageIdle();
    clearFieldError();

    if (!candidate) {
      els.input.focus();
      return;
    }

    els.input.value = candidate;
    updateClearButton();
    await startCapture();
  }

  async function tryExample() {
    if (state.submitting || state.active) {
      showToast('Une capture est déjà en cours.');
      return;
    }

    els.input.value = EXAMPLE_URL;
    clearFieldError();
    updateClearButton();
    await startCapture();
  }

  // Sur Android, si le pont natif expose savePdfBase64 (APK >= 1.3), le PDF
  // assemblé dans le navigateur lui est transmis pour être enregistré dans
  // Téléchargements/Franck Book. Sinon le lien blob classique est utilisé.
  function bindNativeDownloadBridge() {
    els.downloadBtn.addEventListener('click', (event) => {
      const capture = state.capture;
      if (!capture || capture.status !== 'done' || !capture.pdfBlob) return;
      const bridge = window.ScribCaptureNative;
      if (!bridge || typeof bridge.savePdfBase64 !== 'function') return;

      event.preventDefault();
      const filename = buildPdfFilename(capture.title);
      void capture.pdfBlob
        .arrayBuffer()
        .then((buffer) => {
          const base64 = bytesToBase64(new Uint8Array(buffer));
          const result = bridge.savePdfBase64(base64, filename);
          if (result === false) showToast('Enregistrement impossible. Réessayez.');
        })
        .catch(() => showToast('Enregistrement impossible. Réessayez.'));
    });
  }

  // ------------------------------------------------------------------------
  // Démarrage
  // ------------------------------------------------------------------------

  function bindEvents() {
    bindNativeDownloadBridge();

    els.form.addEventListener('submit', (event) => {
      event.preventDefault();
      void startCapture();
    });

    els.input.addEventListener('input', () => {
      updateClearButton();
      if (!state.submitting) {
        els.fieldError.hidden = true;
        els.input.removeAttribute('aria-invalid');
        els.fieldShell.classList.remove('is-invalid');
      }
    });

    els.input.addEventListener('paste', handlePasteEvent);

    els.clearBtn.addEventListener('click', () => {
      if (state.submitting) return;
      els.input.value = '';
      clearFieldError();
      updateClearButton();
      els.input.focus();
    });

    els.pasteBtn.addEventListener('click', () => void handlePasteClick());
    els.cancelBtn.addEventListener('click', cancelCurrentCapture);
    els.retryBtn.addEventListener('click', () => void retryLast());
    els.againBtn.addEventListener('click', resetForNewCapture);
    els.exampleLink.addEventListener('click', () => void tryExample());
  }

  async function init() {
    bindEvents();
    stopTicker();

    if (els.history) els.history.hidden = true;
    if (els.historyGrid) els.historyGrid.replaceChildren();

    try {
      const info = await api('/api/info');
      if (info && info.version) els.footerVersion.textContent = `v${info.version}`;
      setServerStatus(true);
    } catch {
      setServerStatus(false);
    }

    updateClearButton();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void init(), { once: true });
  } else {
    void init();
  }
})();
