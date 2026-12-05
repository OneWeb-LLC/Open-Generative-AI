"use client";

import { useEffect, useMemo, useState } from "react";
import {
  VIDEO_JOB_STATUS,
  estimateVideoJobProgress,
  formatVideoEstimatedTimeLabel,
  isVideoJobFinalizing,
} from "../utils/videoGenerationJobQueue.js";

const LATENT_COLS = 12;
const LATENT_ROWS = 8;

function LatentFieldPreview({ progress, isQueued }) {
  const cells = useMemo(() => {
    const list = [];
    for (let r = 0; r < LATENT_ROWS; r++) {
      for (let c = 0; c < LATENT_COLS; c++) {
        list.push({ r, c, i: r * LATENT_COLS + c });
      }
    }
    return list;
  }, []);

  const sigma = (1.15 - progress / 130).toFixed(2);
  const settledCount = Math.floor((progress / 100) * cells.length);

  return (
    <div
      className="ogi-video-job-latent relative aspect-video w-full overflow-hidden rounded-md bg-black"
      data-ogi-video-latent-preview
    >
      <div className="ogi-video-job-latent-vignette pointer-events-none absolute inset-0 z-[1]" />
      <div
        className="pointer-events-none absolute inset-x-0 top-2 z-[3] flex flex-wrap gap-x-3 gap-y-0.5 px-2.5 font-mono text-[9px] tracking-wide text-slate-400/90"
        aria-hidden
      >
        <span>{`latent[${LATENT_COLS}×${LATENT_ROWS}]`}</span>
        <span>{`σ=${sigma}`}</span>
        <span>mode=t2v</span>
      </div>
      <div
        className="ogi-video-job-latent-grid absolute inset-2 bottom-3 top-7 z-[2] grid gap-px rounded-sm p-px"
        style={{
          gridTemplateColumns: `repeat(${LATENT_COLS}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${LATENT_ROWS}, minmax(0, 1fr))`,
        }}
      >
        {cells.map(({ r, c, i }) => {
          const settled = i < settledCount;
          return (
            <div
              key={i}
              className={`ogi-video-job-latent-cell rounded-[1px]${settled ? " ogi-video-job-latent-cell--settled" : ""}${isQueued ? " ogi-video-job-latent-cell--queued" : ""}`}
              style={{
                animationDelay: `${((r + c) * 0.06 + (i % 5) * 0.04).toFixed(2)}s`,
              }}
            />
          );
        })}
      </div>
      <div
        className="ogi-video-job-latent-scan pointer-events-none absolute inset-x-0 top-7 z-[2] h-[45%] overflow-hidden opacity-30"
        aria-hidden
      >
        <div className="ogi-video-job-latent-scan-bar h-[22%] w-full bg-[#22d3ee]" />
      </div>
      <div className="absolute inset-x-2.5 bottom-2 z-[4] h-[3px] overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className="h-full rounded-full bg-[#22d3ee] transition-[width] duration-500 ease-out"
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}

function formatModelLabel(modelId) {
  if (!modelId || typeof modelId !== "string") return "Video model";
  return modelId
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatDurationLabel(entry) {
  if (entry?.duration == null || entry.duration === "") return null;
  const n = Number(entry.duration);
  if (Number.isFinite(n)) return `${n}s`;
  return String(entry.duration);
}

export function VideoGenerationPendingCard({
  entry,
  queuePosition = null,
  copy,
  onDelete,
}) {
  const jobCopy = copy?.jobStatus ?? {};
  const isQueued = entry.status === VIDEO_JOB_STATUS.QUEUED;
  const isFailed = entry.status === VIDEO_JOB_STATUS.FAILED;
  const isFinalizing = isVideoJobFinalizing(entry);
  const [progress, setProgress] = useState(() =>
    estimateVideoJobProgress(entry, queuePosition),
  );

  useEffect(() => {
    setProgress(estimateVideoJobProgress(entry, queuePosition));
    if (isFailed) return undefined;
    const id = window.setInterval(() => {
      setProgress(estimateVideoJobProgress(entry, queuePosition));
    }, 400);
    return () => window.clearInterval(id);
  }, [entry, queuePosition, isFailed, entry.status, entry.startedAt]);

  const statusLabel = isFailed
    ? jobCopy.failed ?? "Generation failed"
    : isQueued
      ? queuePosition != null
        ? (jobCopy.queuedPosition ?? "Queued · position {position}").replace(
            "{position}",
            String(queuePosition),
          )
        : (jobCopy.queued ?? "Queued")
      : isFinalizing
        ? (jobCopy.finalizing ?? "Finalizing")
        : (jobCopy.rendering ?? "Rendering");

  const promptText =
    entry.prompt?.trim() || copy?.gallery?.noPromptProvided || "No prompt provided";
  const modelLabel = formatModelLabel(entry.model);
  const durationLabel = formatDurationLabel(entry);

  return (
    <article
      className="flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#050810] shadow-xl"
      data-ogi-video-pending-card
      aria-busy={!isFailed && !isQueued ? true : undefined}
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] bg-black/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {!isFailed ? (
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-2 border-transparent border-t-[#22d3ee]"
              aria-hidden
            />
          ) : null}
          <span className="truncate font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-300">
            {statusLabel}
          </span>
        </div>
        {!isFailed && !isQueued ? (
          <span className="shrink-0 font-mono text-[10px] text-slate-500">
            {formatVideoEstimatedTimeLabel(entry, jobCopy)}
          </span>
        ) : null}
      </div>

      {isFailed ? (
        <div className="flex flex-col gap-3 px-3 py-4">
          <p className="text-sm text-red-300/90">{entry.error || statusLabel}</p>
          {onDelete ? (
            <button
              type="button"
              onClick={onDelete}
              className="self-start rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
            >
              {jobCopy.dismiss ?? "Dismiss"}
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="bg-[#030508] p-2">
            <LatentFieldPreview progress={progress} isQueued={isQueued} />
          </div>
          <div className="space-y-2 border-t border-white/[0.06] bg-black/90 px-3 py-2.5">
            <p className="line-clamp-2 text-sm font-medium leading-snug text-slate-100">
              {promptText}
            </p>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="rounded border border-[#22d3ee]/25 bg-[#22d3ee]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#22d3ee]">
                {modelLabel}
              </span>
              {durationLabel ? (
                <span className="text-slate-500">{durationLabel}</span>
              ) : null}
              <span className="font-mono text-[#22d3ee]">{progress}%</span>
            </div>
          </div>
        </>
      )}
    </article>
  );
}
