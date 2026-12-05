"use client";

/**
 * Flow-style fullscreen preview for generated studio outputs with prompt-based edit entry.
 */
export default function StudioOutputPreviewModal({
  open,
  mediaType = "image",
  url,
  prompt,
  copy,
  onClose,
  onEdit,
}) {
  if (!open || !url) return null;

  const editLabel = copy?.editWithPrompt ?? "Edit with prompt";
  const closeLabel = copy?.close ?? "Close";
  const originalPromptLabel = copy?.originalPrompt ?? "Original prompt";

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/95 backdrop-blur-sm animate-fade-in p-4 md:p-8"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={copy?.previewTitle ?? "Preview"}
    >
      <button
        type="button"
        className="absolute top-4 right-4 md:top-6 md:right-6 p-3 bg-white/10 hover:bg-white/20 rounded-full text-white transition-colors border border-white/10 z-10"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-label={closeLabel}
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      <div
        className="flex flex-col items-center justify-center gap-4 w-full max-w-6xl flex-1 min-h-0"
        onClick={(e) => e.stopPropagation()}
      >
        {mediaType === "video" ? (
          <video
            src={url}
            controls
            autoPlay
            loop
            className="max-w-full max-h-[min(70vh,900px)] rounded-2xl shadow-2xl object-contain animate-scale-up bg-black"
          />
        ) : (
          <img
            src={url}
            alt={copy?.previewAlt ?? "Preview"}
            className="max-w-full max-h-[min(70vh,900px)] rounded-2xl shadow-2xl object-contain animate-scale-up"
          />
        )}

        <div className="w-full max-w-3xl flex flex-col sm:flex-row items-stretch sm:items-center gap-3 px-1">
          {prompt ? (
            <p className="flex-1 text-xs md:text-sm text-white/60 line-clamp-2 sm:line-clamp-3 text-center sm:text-left" title={prompt}>
              <span className="text-white/40 uppercase tracking-wide text-[10px] font-semibold mr-2">{originalPromptLabel}</span>
              {prompt}
            </p>
          ) : (
            <p className="flex-1 text-xs text-white/40 text-center sm:text-left hidden sm:block" />
          )}
          <div className="flex flex-col sm:flex-row gap-2 shrink-0">
            <button
              type="button"
              className="px-5 py-2.5 rounded-full bg-[#22d3ee] text-black text-sm font-semibold hover:bg-[#67e8f9] transition-colors shadow-lg shadow-cyan-500/20"
              onClick={(e) => {
                e.stopPropagation();
                onEdit?.();
              }}
            >
              {editLabel}
            </button>
            <button
              type="button"
              className="px-5 py-2.5 rounded-full bg-white/10 text-white text-sm font-medium hover:bg-white/15 transition-colors border border-white/10"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
            >
              {closeLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
