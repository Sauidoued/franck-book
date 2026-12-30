'use strict';

(() => {
  const EXAMPLE_URL =
    'https://fr.scribd.com/document/169090248/Sanford-Journal-of-Public-Policy-Volume-3-No-1';

  const ACTIVE_STATUSES = new Set(['queued', 'starting', 'capturing', 'assembling']);
  const SCRIBD_LINK_PATTERN =
    /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*scribd\.com\/(?:document|doc|presentation|read|embeds)\/\d+/i;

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
    retryBtn: $('retry-btn'),
    retryBtnText: $('retry-btn-text'),

    exampleLink: $('example-link'),
    history: $('captures'),
    historyGrid: $('history-grid'),
    footerVersion: $('footer-version'),

    toast: $('toast'),
  };

  const state = {
    activeJobId: null,
    displayJob: null,
    pollTimer: null,
    pollErrors: 0,
    tickTimer: null,
    previewPage: 0,
    previewToken: 0,
    doneToken: 0,
    stage: 'idle',
    lastUrl: '',
    submitting: false,
    toastTimer: null,
    toastHideTimer: null,
  };

  // ------------------------------------------------------------------------
  // Utilitaires
  // ------------------------------------------------------------------------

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

  function formatDate(timestamp) {
    if (!timestamp) return '';
    try {
      return new Intl.DateTimeFormat('fr-FR', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(timestamp));
    } catch {
      return '';
    }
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

  // Lien transmis par la page Vercel (?url=...) quand Scribd bloque ses
  // serveurs : l'interface Render le récupère pour lancer la capture.
  function readSharedUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = extractFirstUrl(params.get('url') || '');
      return raw && looksLikeScribdUrl(raw) ? raw : '';
    } catch {
      return '';
    }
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
    // Force le navigateur à prendre en compte l'état initial avant la transition.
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
      throw new Error("Le serveur local ne répond pas. Vérifiez que Franck Book est toujours lancé.");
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

  async function startCapture() {
    if (state.submitting || state.activeJobId) return;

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
    setFormBusy(true);

    try {
      const job = await api('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: raw }),
      });

      els.input.value = '';
      updateClearButton();
      els.input.blur();
      beginTracking(job);

      if (window.matchMedia('(max-width: 960px)').matches) {
        setTimeout(() => {
          els.stageCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 140);
      }
    } catch (error) {
      setFormBusy(false);
      showFieldError(error.message);
      els.input.focus();
    }
  }

  async function handlePasteText(text) {
    if (state.submitting || state.activeJobId) return;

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

  // Sur Android, le bouton « Coller » passe par le pont natif (plus fiable que
  // navigator.clipboard dans une WebView) : le natif relit le presse-papiers
  // puis rappelle __scribcaptureReceiveClipboard avec le texte trouvé.
  window.__scribcaptureReceiveClipboard = (text) => {
    if (state.submitting || state.activeJobId) return;
    void handlePasteText(text);
  };

  async function handlePasteClick() {
    if (state.submitting || state.activeJobId) return;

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
    // Laisse le navigateur insérer le texte collé avant de l'analyser.
    setTimeout(() => {
      updateClearButton();
      if (state.submitting || state.activeJobId) return;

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

  // ------------------------------------------------------------------------
  // Scène et états
  // ------------------------------------------------------------------------

  function setStage(stage, visualState = stage) {
    state.stage = stage;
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

  function resetPreview() {
    state.previewPage = 0;
    state.previewToken += 1;
    els.previewImg.hidden = true;
    els.previewImg.removeAttribute('src');
    els.previewImg.classList.remove('page-flash');
    els.previewSkeleton.hidden = false;
    els.previewSkeleton.querySelector('span').textContent = 'En attente de la première page…';
    els.previewChip.hidden = true;
    els.pageNow.textContent = '0';
    els.pageTotal.textContent = '—';
  }

  function loadPreview(jobId, page) {
    const token = (state.previewToken += 1);
    const url = `/api/jobs/${encodeURIComponent(jobId)}/pages/${page}`;
    const loader = new Image();

    loader.onload = () => {
      if (token !== state.previewToken) return;
      if (!state.displayJob || state.displayJob.id !== jobId) return;
      if (!ACTIVE_STATUSES.has(state.displayJob.status)) return;

      els.previewImg.src = url;
      els.previewImg.hidden = false;
      els.previewSkeleton.hidden = true;
      els.previewImg.classList.remove('page-flash');
      void els.previewImg.offsetWidth;
      els.previewImg.classList.add('page-flash');
    };

    loader.src = url;
  }

  function showStageIdle() {
    stopPolling();
    stopTicker();

    state.activeJobId = null;
    state.displayJob = null;
    state.previewToken += 1;
    state.doneToken += 1;

    resetPreview();
    setStage('idle', 'idle');
    setStatePill('En veille');
    els.stageFootCount.textContent = '0 page';
    setFormBusy(false);
    updateClearButton();
  }

  function updateTimer(job) {
    if (!job) return;
    const start = job.startedAt || job.createdAt || Date.now();
    els.statTimer.textContent = formatClock((Date.now() - start) / 1000);
  }

  function startTicker() {
    stopTicker();
    state.tickTimer = setInterval(() => {
      const job = state.displayJob;
      if (job && ACTIVE_STATUSES.has(job.status)) updateTimer(job);
    }, 1000);
  }

  function stopTicker() {
    if (state.tickTimer) {
      clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function renderActive(job) {
    const visualState =
      job.status === 'starting' || job.status === 'capturing'
        ? 'active'
        : job.status === 'assembling'
          ? 'assembling'
          : 'queued';
    setStage('active', visualState);

    const pills = {
      queued: 'En attente',
      starting: 'Initialisation',
      capturing: 'Capture en cours',
      assembling: 'Assemblage',
    };
    setStatePill(pills[job.status] || 'En cours');

    let eyebrow = 'Capture en cours';
    let message = job.message || 'Capture en cours…';

    if (job.status === 'queued') {
      eyebrow = "File d'attente";
      message = "En attente d'un créneau…";
    } else if (job.status === 'starting') {
      eyebrow = 'Initialisation';
      message = job.message || 'Ouverture du navigateur…';
    } else if (job.status === 'capturing') {
      eyebrow = 'Capture en cours';
      const total = job.pageCount || 0;
      if (total > 0) {
        message =
          job.captured >= total
            ? 'Finalisation de la capture…'
            : `Capture de la page ${Math.min(job.captured + 1, total)} sur ${total}`;
      } else {
        message = job.message || 'Préparation de la capture…';
      }
    } else if (job.status === 'assembling') {
      eyebrow = 'Dernière étape';
      message = 'Assemblage du PDF…';
    }

    els.activeEyebrow.textContent = eyebrow;
    els.activeMessage.textContent = message;

    if (job.title) {
      els.activeDoc.textContent = job.title;
      els.activeDoc.hidden = false;
    } else {
      els.activeDoc.hidden = true;
    }

    const progress = Math.max(0, Math.min(100, Math.round(Number(job.progress) || 0)));
    els.progressPct.textContent = `${progress} %`;
    els.progressFill.style.width = `${progress}%`;
    els.progressTrack.setAttribute('aria-valuenow', String(progress));
    els.progressLabel.textContent =
      job.status === 'assembling'
        ? 'Assemblage'
        : job.status === 'queued'
          ? "File d'attente"
          : 'Progression';

    const total = job.pageCount || 0;
    const captured = job.captured || 0;
    els.pageNow.textContent = String(captured);
    els.pageTotal.textContent = total > 0 ? String(total) : '—';
    els.previewChip.hidden = captured <= 0;
    els.statPages.textContent = total > 0 ? `${captured} / ${total}` : String(captured);
    els.stageFootCount.textContent =
      total > 0 ? `${captured} / ${total} pages` : captured > 0 ? plural(captured) : '0 page';

    if (job.status === 'queued') {
      els.previewSkeleton.querySelector('span').textContent = "En attente d'un créneau…";
    }

    if (captured > state.previewPage) {
      state.previewPage = captured;
      loadPreview(job.id, captured);
    }

    updateTimer(job);
  }

  function renderDone(job) {
    stopPolling();
    stopTicker();

    state.previewToken += 1;
    state.doneToken += 1;

    setStage('done', 'done');
    setStatePill('Terminé');

    const result = job.result || {};
    const pages = result.pages || job.captured || job.pageCount || 0;
    const totalPages = result.totalPages || job.pageCount || pages;
    const restriction = result.partial && result.restriction ? result.restriction : null;
    const title = result.title || job.title || 'Document Scribd';

    els.doneTitle.textContent = title;
    els.doneTitle.title = title;
    els.donePages.textContent = restriction ? `${pages} / ${totalPages}` : String(pages);
    els.doneSize.textContent = formatBytes(result.bytes || 0);
    els.doneDuration.textContent = formatDuration(result.durationMs || 0);
    els.doneNotice.hidden = !restriction;
    if (restriction) {
      els.doneNoticeText.textContent =
        restriction.message ||
        `Scribd a demandé le déverrouillage à la page ${restriction.page || pages + 1} sur ${totalPages}. Seules les ${pages} pages affichées librement ont été enregistrées.`;
    }
    els.downloadLabel.textContent = restriction ? 'Télécharger le PDF partiel' : 'Télécharger le PDF';
    els.downloadBtn.href = result.pdfUrl || `/api/jobs/${encodeURIComponent(job.id)}/pdf`;
    els.stageFootCount.textContent = restriction ? `${pages} / ${totalPages} pages` : plural(pages);

    els.doneImg.hidden = true;
    els.doneImg.removeAttribute('src');
    els.doneSheetFallback.hidden = false;

    const token = state.doneToken;
    const loader = new Image();
    loader.onload = () => {
      if (token !== state.doneToken) return;
      if (!state.displayJob || state.displayJob.id !== job.id) return;
      if (state.stage !== 'done') return;
      els.doneImg.src = `/api/jobs/${encodeURIComponent(job.id)}/pages/1`;
      els.doneImg.hidden = false;
      els.doneSheetFallback.hidden = true;
    };
    loader.src = `/api/jobs/${encodeURIComponent(job.id)}/pages/1`;
  }

  function renderError(job) {
    stopPolling();
    stopTicker();

    state.previewToken += 1;
    state.doneToken += 1;

    setStage('error', 'error');
    setStatePill('Interrompu');

    const code = job.error && job.error.code;
    els.errorTitle.textContent =
      code === 'BROWSER_NOT_FOUND'
        ? 'Navigateur introuvable'
        : code === 'DOCUMENT_RESTRICTED'
          ? 'Document restreint par Scribd'
          : "La capture s'est arrêtée";
    els.errorMessage.textContent =
      (job.error && job.error.message) || "Une erreur inattendue a interrompu la capture.";
    els.retryBtnText.textContent = job.url || state.lastUrl ? 'Réessayer' : 'Coller un lien';
    els.stageFootCount.textContent =
      job.captured > 0 ? `${plural(job.captured)} capturée${job.captured > 1 ? 's' : ''}` : '0 page';
  }

  function renderCancelled(job) {
    stopPolling();
    stopTicker();

    state.previewToken += 1;
    state.doneToken += 1;

    setStage('error', 'error');
    setStatePill('Annulée');

    els.errorTitle.textContent = 'Capture annulée';
    els.errorMessage.textContent =
      "La capture a été interrompue avant l'assemblage du PDF. Aucune page n'a été enregistrée.";
    els.retryBtnText.textContent = 'Relancer la capture';
    els.stageFootCount.textContent =
      job.captured > 0 ? `${plural(job.captured)} capturée${job.captured > 1 ? 's' : ''}` : '0 page';
  }

  function finishJob(job) {
    stopPolling();
    stopTicker();

    state.activeJobId = null;
    state.displayJob = job;
    if (job.url) state.lastUrl = job.url;
    setFormBusy(false);

    if (job.status === 'done') renderDone(job);
    else if (job.status === 'cancelled') renderCancelled(job);
    else renderError(job);

    void refreshHistory();
  }

  // ------------------------------------------------------------------------
  // Suivi d'une capture
  // ------------------------------------------------------------------------

  async function pollJob(id) {
    if (state.activeJobId !== id) return;

    try {
      const job = await api(`/api/jobs/${encodeURIComponent(id)}`);
      if (state.activeJobId !== id) return;

      state.pollErrors = 0;
      state.displayJob = job;

      if (ACTIVE_STATUSES.has(job.status)) {
        renderActive(job);
        state.pollTimer = setTimeout(() => void pollJob(id), 450);
      } else {
        finishJob(job);
      }
    } catch (error) {
      if (state.activeJobId !== id) return;

      state.pollErrors += 1;
      if (state.pollErrors >= 8) {
        stopPolling();
        stopTicker();
        state.activeJobId = null;
        state.displayJob = null;
        state.previewToken += 1;
        setFormBusy(false);
        setStage('error', 'error');
        setStatePill('Interrompu');
        els.errorTitle.textContent = 'Connexion au serveur perdue';
        els.errorMessage.textContent =
          "Impossible de suivre la capture. Vérifiez que Franck Book est toujours lancé, puis réessayez.";
        els.retryBtnText.textContent = 'Réessayer';
        els.stageFootCount.textContent = '0 page';
      } else {
        state.pollTimer = setTimeout(() => void pollJob(id), 900);
      }
    }
  }

  function startPolling(id) {
    stopPolling();
    state.pollErrors = 0;
    void pollJob(id);
  }

  function beginTracking(job) {
    stopPolling();
    stopTicker();

    state.activeJobId = job.id;
    state.displayJob = job;
    state.doneToken += 1;
    state.previewPage = 0;

    els.cancelBtn.disabled = false;
    els.cancelBtnText.textContent = 'Annuler la capture';
    resetPreview();
    setFormBusy(true);
    clearFieldError();

    renderActive(job);
    startTicker();
    startPolling(job.id);
  }

  async function cancelCurrentJob() {
    const id = state.activeJobId;
    if (!id || els.cancelBtn.disabled) return;

    els.cancelBtn.disabled = true;
    els.cancelBtnText.textContent = 'Annulation…';

    try {
      const job = await api(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (state.activeJobId === id && job.status === 'cancelled') {
        finishJob(job);
      }
    } catch (error) {
      if (state.activeJobId === id) {
        els.cancelBtn.disabled = false;
        els.cancelBtnText.textContent = 'Annuler la capture';
      }
      showToast(error.message);
    }
  }

  function resetForNewCapture() {
    if (state.activeJobId) return;
    showStageIdle();
    els.input.value = '';
    clearFieldError();
    updateClearButton();
    els.input.focus();
  }

  async function retryLast() {
    if (state.submitting || state.activeJobId) return;

    const candidate = els.input.value.trim() || state.lastUrl;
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
    if (state.submitting || state.activeJobId) {
      showToast('Une capture est déjà en cours.');
      return;
    }

    els.input.value = EXAMPLE_URL;
    clearFieldError();
    updateClearButton();
    await startCapture();
  }

  // ------------------------------------------------------------------------
  // Historique
  // ------------------------------------------------------------------------

  function renderHistory(items) {
    els.history.hidden = items.length === 0;
    els.historyGrid.replaceChildren();

    for (const job of items) {
      const result = job.result || {};
      const pdfUrl = result.pdfUrl || `/api/jobs/${encodeURIComponent(job.id)}/pdf`;
      const title = result.title || job.title || 'Document Scribd';
      const pages = result.pages || job.pageCount || 0;
      const partial = Boolean(result.partial);
      const totalPages = result.totalPages || job.pageCount || pages;

      const card = document.createElement('article');
      card.className = 'history-card';

      const thumb = document.createElement('a');
      thumb.className = 'history-thumb';
      thumb.href = pdfUrl;
      thumb.setAttribute('download', '');
      thumb.setAttribute('aria-label', `Télécharger ${title} en PDF`);
      thumb.innerHTML = '<svg aria-hidden="true"><use href="#i-file"/></svg>';

      if (pages > 0) {
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = `/api/jobs/${encodeURIComponent(job.id)}/pages/1`;
        img.addEventListener('error', () => img.remove(), { once: true });
        thumb.appendChild(img);
      }

      const body = document.createElement('div');
      body.className = 'history-body';

      const heading = document.createElement('h3');
      heading.textContent = title;
      heading.title = title;

      const meta = document.createElement('p');
      meta.textContent = [
        partial ? `${pages} / ${totalPages} pages (partiel)` : plural(pages),
        formatBytes(result.bytes || 0),
        formatDate(job.completedAt || job.createdAt),
      ]
        .filter(Boolean)
        .join(' · ');

      body.append(heading, meta);

      const download = document.createElement('a');
      download.className = 'history-dl';
      download.href = pdfUrl;
      download.setAttribute('download', '');
      download.setAttribute('aria-label', `Télécharger ${title} en PDF`);
      download.innerHTML = '<svg aria-hidden="true"><use href="#i-download"/></svg>';

      card.append(thumb, body, download);
      els.historyGrid.appendChild(card);
    }
  }

  async function refreshHistory(prefetchedJobs) {
    let jobs = prefetchedJobs;

    if (!jobs) {
      try {
        const data = await api('/api/jobs');
        jobs = data.jobs || [];
      } catch {
        return;
      }
    }

    const completed = jobs
      .filter((job) => job.status === 'done' && job.result)
      .sort((a, b) => (b.completedAt || b.createdAt) - (a.completedAt || a.createdAt))
      .slice(0, 6);

    renderHistory(completed);
  }

  // Sur Android, les liens de téléchargement PDF passent par le pont natif :
  // le DownloadListener de la WebView ne se déclenche pas toujours pour les
  // liens « download ». Le natif valide l'adresse puis enfile le téléchargement
  // dans DownloadManager (dossier Téléchargements/Franck Book).
  function bindNativeDownloadBridge() {
    document.addEventListener(
      'click',
      (event) => {
        const bridge = window.ScribCaptureNative;
        if (!bridge || typeof bridge.downloadPdf !== 'function') return;

        const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
        if (!anchor) return;

        let url;
        try {
          url = new URL(anchor.getAttribute('href'), window.location.href);
        } catch {
          return;
        }
        if (url.origin !== window.location.origin) return;
        if (!/^\/api\/jobs\/[A-Za-z0-9_-]{4,32}\/pdf$/.test(url.pathname)) return;

        event.preventDefault();
        event.stopPropagation();

        let title = '';
        if (anchor.id === 'download-btn') {
          title = els.doneTitle.textContent || '';
        } else {
          const card = anchor.closest('.history-card');
          const heading = card ? card.querySelector('h3') : null;
          title = heading ? heading.textContent || '' : '';
        }

        try {
          bridge.downloadPdf(url.href, title);
        } catch {
          showToast('Téléchargement impossible. Réessayez.');
        }
      },
      true
    );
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
    els.cancelBtn.addEventListener('click', () => void cancelCurrentJob());
    els.retryBtn.addEventListener('click', () => void retryLast());
    els.againBtn.addEventListener('click', resetForNewCapture);
    els.exampleLink.addEventListener('click', () => void tryExample());
  }

  async function init() {
    bindEvents();
    stopTicker();

    try {
      const info = await api('/api/info');
      if (info && info.version) els.footerVersion.textContent = `v${info.version}`;
    } catch {
      // L'information de version est facultative.
    }

    try {
      const data = await api('/api/jobs');
      setServerStatus(true);
      const jobs = data.jobs || [];

      await refreshHistory(jobs);

      const active = jobs.find((job) => ACTIVE_STATUSES.has(job.status));
      if (active) {
        state.lastUrl = active.url || '';
        beginTracking(active);
      } else {
        const sharedUrl = readSharedUrl();
        if (sharedUrl) {
          els.input.value = sharedUrl;
          clearFieldError();
          updateClearButton();
          try {
            window.history.replaceState(null, '', window.location.pathname + window.location.hash);
          } catch {
            // L'URL de la barre d'adresse n'est pas essentielle.
          }
          await startCapture();
        } else {
          updateClearButton();
        }
      }
    } catch {
      setServerStatus(false);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void init(), { once: true });
  } else {
    void init();
  }
})();
