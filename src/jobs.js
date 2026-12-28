'use strict';

const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');

const { AppError } = require('./errors');
const { extractScribdUrl } = require('./url');
const { captureToPdf, CancelledError } = require('./capture');

const ACTIVE_STATUSES = new Set(['queued', 'starting', 'capturing', 'assembling']);
const FINISHED_STATUSES = new Set(['done', 'error', 'cancelled']);
const JOB_TTL_MS = 2 * 60 * 60 * 1000;

function createId() {
  return crypto.randomBytes(9).toString('base64url');
}

class JobManager {
  constructor({ dataDir, maxConcurrent = 1, maxPages = 500 }) {
    this.dataDir = dataDir;
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.maxPages = maxPages;
    this.jobs = new Map();
    this.queue = [];
    this.running = 0;
    this.cleanupTimer = null;
  }

  create(rawUrl) {
    const url = extractScribdUrl(rawUrl);
    const id = createId();
    const job = {
      id,
      url,
      status: 'queued',
      title: null,
      author: null,
      pageCount: 0,
      captured: 0,
      currentPage: 0,
      progress: 0,
      message: 'En attente…',
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
      error: null,
      result: null,
      controller: null,
    };

    this.jobs.set(id, job);
    this.queue.push(id);
    this._pump();

    return this.toPublic(job);
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  list() {
    return Array.from(this.jobs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((job) => this.toPublic(job));
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return null;

    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.completedAt = Date.now();
      job.message = 'Capture annulée.';
      this.queue = this.queue.filter((queuedId) => queuedId !== id);
    } else if (ACTIVE_STATUSES.has(job.status)) {
      job.message = 'Annulation en cours…';
      if (job.controller) job.controller.abort();
    }

    return this.toPublic(job);
  }

  pagePath(job, pageNumber) {
    return path.join(this.dataDir, job.id, 'pages', `page-${String(pageNumber).padStart(4, '0')}.jpg`);
  }

  pdfPath(job) {
    return path.join(this.dataDir, job.id, 'document.pdf');
  }

  toPublic(job) {
    const result = job.result
      ? {
          ...job.result,
          pdfUrl: `/api/jobs/${job.id}/pdf`,
        }
      : null;

    return {
      id: job.id,
      url: job.url,
      status: job.status,
      title: job.title,
      author: job.author,
      pageCount: job.pageCount,
      captured: job.captured,
      currentPage: job.currentPage,
      previewPage: job.captured > 0 ? job.captured : 0,
      progress: job.progress,
      message: job.message,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      error: job.error,
      result,
    };
  }

  _pump() {
    while (this.running < this.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift();
      const job = this.jobs.get(id);
      if (!job || job.status !== 'queued') continue;

      this.running += 1;
      this._run(job)
        .catch((err) => {
          console.error('[ScribCapture] Erreur interne de traitement :', err);
        })
        .finally(() => {
          this.running -= 1;
          this._pump();
        });
    }
  }

  async _run(job) {
    job.status = 'starting';
    job.startedAt = Date.now();
    job.message = 'Ouverture du navigateur…';
    job.controller = new AbortController();

    const outDir = path.join(this.dataDir, job.id);
    const signal = job.controller.signal;

    try {
      const result = await captureToPdf({
        url: job.url,
        outDir,
        signal,
        maxPages: this.maxPages,
        onProgress: (event) => this._handleProgress(job, event),
      });

      if (signal.aborted) throw new CancelledError();

      job.status = 'done';
      job.completedAt = Date.now();
      job.progress = 100;
      job.title = result.title;
      job.author = result.author;
      job.captured = result.pages;
      job.pageCount = result.totalPages || result.pages;
      job.currentPage = result.pages;
      job.message = result.partial
        ? `PDF partiel prêt : ${result.pages} pages sur ${job.pageCount}.`
        : 'PDF prêt à télécharger.';
      job.error = null;
      job.result = {
        title: result.title,
        author: result.author,
        pages: result.pages,
        totalPages: job.pageCount,
        partial: Boolean(result.partial),
        restriction: result.restriction || null,
        bytes: result.pdfBytes,
        durationMs: job.completedAt - job.startedAt,
        pageWidthPt: result.pageWidthPt,
        pageHeightPt: result.pageHeightPt,
      };
    } catch (err) {
      job.completedAt = Date.now();

      if (err instanceof CancelledError || signal.aborted) {
        job.status = 'cancelled';
        job.message = 'Capture annulée.';
        job.error = null;
      } else {
        const appError = err instanceof AppError ? err : null;
        job.status = 'error';
        job.error = {
          code: appError ? appError.code : 'CAPTURE_FAILED',
          message: appError
            ? appError.message
            : "Une erreur inattendue a interrompu la capture. Réessayez dans un instant.",
        };
        job.message = job.error.message;

        if (!appError) {
          console.error(`[ScribCapture] La capture ${job.id} a échoué :`, err);
        }
      }

      // Les pages partielles ne servent plus à rien : on libère l'espace disque.
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {});
    } finally {
      job.controller = null;
    }
  }

  _handleProgress(job, event) {
    if (!event || !event.stage) return;

    if (event.stage === 'starting') {
      job.status = 'starting';
      job.message = event.message || job.message;
      job.progress = Math.max(job.progress, 2);
      return;
    }

    if (event.stage === 'preparing') {
      job.status = 'capturing';
      job.title = event.title || job.title;
      job.author = event.author || job.author;
      job.pageCount = event.pageCount || job.pageCount;
      job.progress = Math.max(job.progress, 4);
      job.message = 'Préparation de la capture…';
      return;
    }

    if (event.stage === 'capturing') {
      job.status = 'capturing';
      if (event.pageCount) job.pageCount = event.pageCount;
      if (typeof event.captured === 'number') {
        job.captured = Math.max(job.captured, Math.min(event.captured, job.pageCount || event.captured));
      }
      if (event.currentPage) job.currentPage = event.currentPage;

      const total = Math.max(1, job.pageCount || 1);
      job.progress = Math.max(
        job.progress,
        Math.min(95, Math.round(4 + (job.captured / total) * 91))
      );

      if (job.pageCount > 0 && job.captured >= job.pageCount) {
        job.message = 'Finalisation de la capture…';
        job.progress = Math.max(job.progress, 95);
      } else {
        job.message = `Capture de la page ${Math.min(job.captured + 1, total)} sur ${total}…`;
      }
      return;
    }

    if (event.stage === 'assembling') {
      job.status = 'assembling';
      if (event.pageCount) job.pageCount = event.pageCount;
      if (typeof event.captured === 'number' && event.captured > job.captured) {
        job.captured = event.captured;
      }
      job.currentPage = job.pageCount;
      job.progress = Math.max(job.progress, 96);
      job.message = 'Assemblage du PDF…';
    }
  }

  startCleanup(ttlMs = JOB_TTL_MS) {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanup(ttlMs);
    }, 15 * 60 * 1000);
    if (typeof this.cleanupTimer.unref === 'function') this.cleanupTimer.unref();
  }

  async cleanup(ttlMs = JOB_TTL_MS) {
    const now = Date.now();
    const removals = [];

    for (const [id, job] of this.jobs) {
      if (job.completedAt && FINISHED_STATUSES.has(job.status) && now - job.completedAt > ttlMs) {
        this.jobs.delete(id);
        removals.push(fsp.rm(path.join(this.dataDir, id), { recursive: true, force: true }).catch(() => {}));
      }
    }

    await Promise.all(removals);
  }

  async shutdown() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    for (const job of this.jobs.values()) {
      if (ACTIVE_STATUSES.has(job.status)) {
        if (job.controller) job.controller.abort();
      }
    }

    // Laisse un court instant aux navigateurs pour se fermer proprement.
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

module.exports = { JobManager, ACTIVE_STATUSES, JOB_TTL_MS };
