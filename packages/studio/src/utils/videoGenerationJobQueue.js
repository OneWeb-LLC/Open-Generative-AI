/** @typedef {"queued" | "running" | "succeeded" | "failed"} VideoJobStatus */

export const VIDEO_JOB_STATUS = Object.freeze({
  QUEUED: "queued",
  RUNNING: "running",
  SUCCEEDED: "succeeded",
  FAILED: "failed",
});

/** Max simultaneous MuAPI / gateway video generations in Video Studio. */
export const DEFAULT_MAX_CONCURRENT_VIDEO_JOBS = 5;

/**
 * @param {{ status?: string } | null | undefined} entry
 * @returns {boolean}
 */
export function isPendingVideoJob(entry) {
  if (!entry?.status || entry.url) return false;
  return (
    entry.status === VIDEO_JOB_STATUS.QUEUED ||
    entry.status === VIDEO_JOB_STATUS.RUNNING ||
    entry.status === VIDEO_JOB_STATUS.FAILED
  );
}

/**
 * @param {ReadonlyArray<{ status?: string }> | null | undefined} history
 */
export function countRunningVideoJobs(history) {
  return (history ?? []).filter(
    (entry) => entry.status === VIDEO_JOB_STATUS.RUNNING,
  ).length;
}

export function countActiveVideoJobs(history) {
  return (history ?? []).filter(
    (entry) =>
      entry.status === VIDEO_JOB_STATUS.QUEUED ||
      entry.status === VIDEO_JOB_STATUS.RUNNING,
  ).length;
}

/** Promote queued jobs up to the configured running-job limit. */
export function promoteNextQueuedVideoJob(
  history,
  maxConcurrent = DEFAULT_MAX_CONCURRENT_VIDEO_JOBS,
) {
  const running = countRunningVideoJobs(history);
  if (running >= maxConcurrent) return history;
  const slots = Math.max(0, maxConcurrent - running);
  let promoted = 0;
  return (history ?? []).map((entry) => {
    if (promoted < slots && entry.status === VIDEO_JOB_STATUS.QUEUED) {
      promoted += 1;
      return { ...entry, status: VIDEO_JOB_STATUS.RUNNING, startedAt: Date.now() };
    }
    return entry;
  });
}

/**
 * @param {ReadonlyArray<{ id?: string; status?: string }> | null | undefined} history
 * @param {string | undefined} entryId
 * @returns {number | null} 1-based queue position among active jobs
 */
export function getVideoJobQueuePosition(history, entryId) {
  if (!entryId) return null;
  const active = (history ?? []).filter(
    (entry) =>
      entry.status === VIDEO_JOB_STATUS.QUEUED ||
      entry.status === VIDEO_JOB_STATUS.RUNNING,
  );
  const index = active.findIndex((entry) => entry.id === entryId);
  return index >= 0 ? index + 1 : null;
}

/**
 * @template T extends { id?: string }>
 * @param {T[]} history
 * @param {string} entryId
 * @param {Partial<T>} patch
 */
export function patchVideoHistoryEntry(history, entryId, patch) {
  return history.map((item) => (item.id === entryId ? { ...item, ...patch } : item));
}

/**
 * Drop in-flight jobs before persisting — they cannot resume after reload.
 * @template T extends { status?: string }>
 * @param {T[]} history
 */
export function stripNonPersistableVideoHistory(history) {
  return (history ?? []).filter(
    (entry) =>
      entry.status !== VIDEO_JOB_STATUS.QUEUED &&
      entry.status !== VIDEO_JOB_STATUS.RUNNING,
  );
}

const ESTIMATED_VIDEO_RENDER_MS = 120_000;
const ESTIMATED_IMAGE_RENDER_MS = 30_000;

/** UI progress stops here until the provider returns; tail phase creeps toward hard cap. */
export const JOB_PROGRESS_SOFT_CAP = 92;
export const JOB_PROGRESS_HARD_CAP = 99;

/**
 * Heuristic render budget from clip length (Seedance / Veo often exceed a flat ~2 min).
 * @param {{ duration?: number | string }} entry
 */
export function getEstimatedVideoRenderMs(entry) {
  const durationSec = Number(entry?.duration);
  const seconds =
    Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 5;
  return Math.min(480_000, Math.max(90_000, 90_000 + seconds * 8_000));
}

/**
 * @param {{ status?: string; startedAt?: number; queuedAt?: number }} entry
 * @param {number | null} queuePosition
 * @param {number} defaultEstimatedRenderMs
 */
function resolveEstimatedRenderMs(entry, defaultEstimatedRenderMs) {
  if (defaultEstimatedRenderMs === ESTIMATED_VIDEO_RENDER_MS) {
    return getEstimatedVideoRenderMs(entry);
  }
  return defaultEstimatedRenderMs;
}

/**
 * @param {{ status?: string; startedAt?: number; queuedAt?: number }} entry
 * @param {number | null} queuePosition
 * @param {number} defaultEstimatedRenderMs
 */
function estimateJobProgress(entry, queuePosition, defaultEstimatedRenderMs) {
  if (entry.status === VIDEO_JOB_STATUS.FAILED) return 0;
  if (entry.status === VIDEO_JOB_STATUS.QUEUED) {
    const slot = queuePosition ?? 1;
    return Math.min(18, 6 + slot * 3);
  }
  const estimatedRenderMs = resolveEstimatedRenderMs(
    entry,
    defaultEstimatedRenderMs,
  );
  const started = entry.startedAt ?? entry.queuedAt ?? Date.now();
  const elapsed = Math.max(0, Date.now() - started);
  const ratio = Math.min(1, elapsed / estimatedRenderMs);
  if (ratio < 1) {
    return Math.min(
      JOB_PROGRESS_SOFT_CAP,
      Math.max(12, Math.round(ratio * JOB_PROGRESS_SOFT_CAP)),
    );
  }
  const overtimeMs = elapsed - estimatedRenderMs;
  const tailSpanMs = estimatedRenderMs * 0.85;
  const tailRatio = 1 - Math.exp(-overtimeMs / tailSpanMs);
  return Math.min(
    JOB_PROGRESS_HARD_CAP,
    JOB_PROGRESS_SOFT_CAP +
      Math.round(tailRatio * (JOB_PROGRESS_HARD_CAP - JOB_PROGRESS_SOFT_CAP)),
  );
}

/**
 * True when the job is still running but past the primary time estimate (encoding / polling tail).
 * @param {{ status?: string; startedAt?: number; queuedAt?: number; duration?: number | string }} entry
 */
export function isVideoJobFinalizing(entry) {
  if (entry?.status !== VIDEO_JOB_STATUS.RUNNING) return false;
  const started = entry.startedAt ?? entry.queuedAt ?? Date.now();
  const elapsed = Math.max(0, Date.now() - started);
  return elapsed >= getEstimatedVideoRenderMs(entry);
}

export function isImageJobFinalizing(entry) {
  if (entry?.status !== VIDEO_JOB_STATUS.RUNNING) return false;
  const started = entry.startedAt ?? entry.queuedAt ?? Date.now();
  const elapsed = Math.max(0, Date.now() - started);
  return elapsed >= ESTIMATED_IMAGE_RENDER_MS;
}

/**
 * @param {{ duration?: number | string }} entry
 * @param {{ estimatedTime?: string; estimatedTimeMinutes?: string }} jobCopy
 */
export function formatVideoEstimatedTimeLabel(entry, jobCopy = {}) {
  const minutes = Math.max(1, Math.ceil(getEstimatedVideoRenderMs(entry) / 60_000));
  if (minutes <= 2 && jobCopy.estimatedTime) {
    return jobCopy.estimatedTime;
  }
  const template =
    jobCopy.estimatedTimeMinutes ?? "Est. ~{minutes} min";
  return template.replace("{minutes}", String(minutes));
}

/**
 * @param {{ status?: string; startedAt?: number; queuedAt?: number }} entry
 * @param {number | null} queuePosition
 */
export function estimateVideoJobProgress(entry, queuePosition = null) {
  return estimateJobProgress(entry, queuePosition, ESTIMATED_VIDEO_RENDER_MS);
}

/**
 * @param {{ status?: string; startedAt?: number; queuedAt?: number }} entry
 * @param {number | null} queuePosition
 */
export function estimateImageJobProgress(entry, queuePosition = null) {
  return estimateJobProgress(entry, queuePosition, ESTIMATED_IMAGE_RENDER_MS);
}

/** Alias helpers so image studio can share the same job-status vocabulary. */
export const IMAGE_JOB_STATUS = VIDEO_JOB_STATUS;
export const isPendingImageJob = isPendingVideoJob;
export const countActiveImageJobs = countActiveVideoJobs;
export const getImageJobQueuePosition = getVideoJobQueuePosition;
export const patchImageHistoryEntry = patchVideoHistoryEntry;
export const stripNonPersistableImageHistory = stripNonPersistableVideoHistory;
