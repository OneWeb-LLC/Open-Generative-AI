"use client";

import { useState, useEffect, useRef, useCallback, useMemo, useId } from "react";
import toast, { Toaster } from "react-hot-toast";
import {
  generateVideo,
  generateI2V,
  processV2V,
  uploadFile,
  buildGenerationMetadata,
  formatGenerationCostLabel,
} from "../muapi.js";
import { fetchVideoGenerationCostEstimate } from "../utils/videoGenerationCostEstimate.js";
import { buildVideoCostEstimatePayload } from "../utils/buildVideoCostEstimatePayload.js";
import { useVideoCostEstimate } from "../hooks/useVideoCostEstimate.js";
import VideoGenerationCostEstimate from "./VideoGenerationCostEstimate.jsx";
import { VideoGenerationPendingCard } from "./VideoGenerationPendingCard.jsx";
import {
  VIDEO_JOB_STATUS,
  countActiveVideoJobs,
  getVideoJobQueuePosition,
  isPendingVideoJob,
  patchVideoHistoryEntry,
  stripNonPersistableVideoHistory,
} from "../utils/videoGenerationJobQueue.js";
import { createVideoGenerationConcurrencyPool } from "../utils/videoGenerationConcurrencyPool.js";
import { formatErrorMessage } from "../utils/formatError.js";
import { scopedPersistKey, migrateLegacyPersistKey } from "../persistKey.js";
import DrawModal from "./DrawModal.jsx";
import StudioOutputPreviewModal from "./StudioOutputPreviewModal.jsx";
import ModelParameterControls from "./ModelParameterControls.jsx";
import { VideoOptionControl, VideoSettingsControl } from "./VideoModelControls.jsx";
import MobileGenerationActions, {
  GenerationCopyButtons,
} from "./MobileGenerationActions.jsx";
import {
  t2vModels,
  getAspectRatiosForVideoModel,
  getDurationsForModel,
  getResolutionsForVideoModel,
  getAspectRatiosForI2VModel,
  getDurationsForI2VModel,
  getResolutionsForI2VModel,
  getEffectsForI2VModel,
  getDefaultEffectForI2VModel,
  getV2VModelById,
} from "../models.js";
import {
  getFamilyVariant,
  videoModelCatalog,
  videoModelMenuEntries as videoModelPickerEntries,
  videoModelMenuEntryByVariantId as videoModelPickerEntryByVariantId,
} from "../modelFamilies.js";
import {
  isVideoPickerEntryVisibleForApiProvider,
  isVideoModelVisibleForApiProvider,
  resolveVideoVariantForApiProvider,
} from "../videoGenerativeProviders.js";
import {
  pickerEntryGatewaySlug,
  resolveVideoPickerUsdPriceLabel,
} from "../utils/gatewayVideoPickerLabels.js";
import { buildGatewayApiPickerEntry } from "../vercelGatewayVideoModels.js";
import { getSeedanceEndpointResolution, getSeedanceToolConfiguration } from "../seedanceModels.js";
import { getVeoToolConfiguration } from "../veoModels.js";
import { getGroupedVideoConfiguration, getGroupedVideoCopyKey, getGroupedVideoVariantOptions } from "../groupedVideoModels.js";
import {
  getVideoCommonOptions,
  getVideoCommonValues,
  buildVideoCommonPayload,
} from "../videoModelParameters.js";
import {
  getGroupedVideoResolutionOptions,
  planGroupedVideoSelection,
  getGroupedVideoSelectionAdjustments,
} from "../groupedVideoParameters.js";
import { migrateSeedanceResolutionSelection } from "../seedanceParameters.js";
import { getVideoAspectRatioLabel, getVideoDurationLabel, getVideoModeDescription } from "../videoModelCopy.js";
import {
  buildReferenceParams,
  getModelMediaCapabilities,
  recordGenerationSource,
  shouldDisableVideoPrompt,
} from "../modelCapabilities.js";
import {
  buildSupplementalInputPayload,
  createModelParameterValues,
  getPromptSupplementalModelInputs,
  mergeModelParameterValues,
} from "../modelParameters.js";
import {
  getCompatibleContinuationSources,
  getContinuationConfig,
  getVideoStudioUploadMaxBytes,
  getVideoToolPresentation,
  isContinuationSourceModel,
} from "../videoToolCapabilities.js";
import {
  appendVideoWorkflowMedia,
  buildVideoWorkflowMediaParams,
  getVideoWorkflowControlLabel,
  getVideoWorkflowControlState,
  getVideoWorkflowDraftKey,
  getVideoWorkflowFamily,
  getVideoWorkflowMediaConfig,
  getVideoWorkflowMediaSlots,
  migrateVideoWorkflowMediaDrafts,
  getVideoWorkflowSlotRemaining,
  inferVideoWorkflowId,
  legacyVideoMediaToWorkflowDraft,
  projectVideoWorkflowMedia,
  removeVideoWorkflowMedia,
  resolvePersistedVideoWorkflowSelection,
  resolveVideoBaseVariant,
  resolveVideoWorkflowVariant,
  validateVideoWorkflowMedia,
  videoWorkflowCatalog,
} from "../videoWorkflows.js";
import {
  PROMPT_CONTROL_LABEL_CLASS,
  PROMPT_MEDIA_PREVIEW_CLASS,
  PromptAspectRatioIcon,
  PromptAction,
  PromptChevronIcon,
  PromptComposer,
  PromptControls,
  PromptFooter,
  PromptMenuItem,
  PromptMenuList,
  PromptPopover,
  PromptPopoverHeader,
  PromptDurationIcon,
  PromptQualityIcon,
  PromptTextarea,
  promptControlClassName,
  promptMediaButtonClassName,
} from "./prompt/PromptComposer.jsx";
import MobileFlowPrompt from "./prompt/MobileFlowPrompt.jsx";
import useCompactStudioLayout from "./prompt/useCompactStudioLayout.js";
import usePromptMenu from "./prompt/usePromptMenu.js";
import { useRouter } from "next/navigation";
import en from "../messages/en/videoStudio.json";
import zh from "../messages/zh/videoStudio.json";
import { resolveCopy } from "../i18nUtils";

async function downloadFile(url, filename) {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);
  } catch {
    window.open(url, "_blank");
  }
}

function mergeReferenceUrls(current, incoming, limit) {
  return [...new Set([...current, ...incoming])].slice(0, limit);
}

const EMPTY_WORKFLOW_MEDIA_DRAFT = Object.freeze({});

function workflowContextKey(familyId, workflowId) {
  return `${familyId}:${workflowId || "base"}`;
}

function isSameSelection(left, right) {
  return (
    left?.selectedFamilyId === right?.selectedFamilyId &&
    left?.selectedModel === right?.selectedModel &&
    left?.selectedWorkflowId === right?.selectedWorkflowId
  );
}

function ReferenceMediaLabel({ label, required = false }) {
  if (!label) return null;
  return (
    <span
      className={`flex min-h-6 max-w-[88px] items-start justify-center text-balance text-center text-[10px] font-semibold leading-3 ${
        required ? "text-white/60" : "text-white/45"
      }`}
    >
      {label}
      {required && (
        <span className="ml-0.5 text-[#22d3ee]" aria-hidden="true">
          *
        </span>
      )}
    </span>
  );
}

function ReferencePreview({
  type,
  url,
  index,
  onRemove,
  label = null,
  description = null,
  copy = en,
}) {
  const mediaLabel = label || (type === "image" ? copy.media.image : type === "video" ? copy.media.video : copy.media.audio);
  const actionLabel = description || mediaLabel;
  return (
    <div className="flex min-w-[60px] flex-col items-center gap-1.5">
      <div className={PROMPT_MEDIA_PREVIEW_CLASS}>
        {type === "image" ? (
          <img src={url} alt="" className="w-full h-full object-cover" />
        ) : type === "video" ? (
          <video src={url} className="w-full h-full object-cover" muted />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-white/5 text-primary">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M9 18V5l10-2v13" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="16" cy="16" r="3" />
            </svg>
          </div>
        )}
        <button
          type="button"
          aria-label={`${copy.media.removePrefix} ${actionLabel}`}
          title={`${copy.media.removePrefix} ${actionLabel}`}
          onClick={() => onRemove(index)}
          className="absolute top-0.5 right-0.5 w-4 h-4 bg-black/60 hover:bg-black rounded-full flex items-center justify-center text-white/85 hover:text-white text-[8px] border border-white/5"
        >
          ×
        </button>
      </div>
      <ReferenceMediaLabel label={mediaLabel} />
    </div>
  );
}

function ReferenceUploadButton({
  inputRef,
  accept,
  multiple,
  onChange,
  onClick,
  title,
  uploading,
  progress,
  type,
  label = null,
  required = false,
  disabled = false,
  copy = en,
}) {
  const localInputRef = useRef(null);
  const resolvedInputRef = inputRef || localInputRef;
  const announcedProgress = Math.min(
    100,
    Math.max(0, Math.floor(progress / 10) * 10),
  );
  const [isUploadDragging, setIsUploadDragging] = useState(false);
  const uploadDragCounterRef = useRef(0);

  const acceptPrefixes = (accept || "")
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  const fileMatchesAccept = (file) => {
    if (acceptPrefixes.length === 0) return true;
    return acceptPrefixes.some((token) => {
      if (token.endsWith("/*")) {
        return file.type?.startsWith(token.slice(0, -1));
      }
      if (token.startsWith(".")) {
        return file.name?.toLowerCase().endsWith(token.toLowerCase());
      }
      return file.type === token;
    });
  };

  const handleUploadDragEnter = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (disabled || uploading) return;
    uploadDragCounterRef.current += 1;
    if (e.dataTransfer?.items && e.dataTransfer.items.length > 0) {
      setIsUploadDragging(true);
    }
  };

  const handleUploadDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    uploadDragCounterRef.current -= 1;
    if (uploadDragCounterRef.current <= 0) {
      uploadDragCounterRef.current = 0;
      setIsUploadDragging(false);
    }
  };

  const handleUploadDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleUploadDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    uploadDragCounterRef.current = 0;
    setIsUploadDragging(false);
    if (disabled || uploading) return;
    const droppedFiles = Array.from(e.dataTransfer?.files || []).filter(
      fileMatchesAccept,
    );
    if (droppedFiles.length === 0) return;
    const filesToUse = multiple ? droppedFiles : [droppedFiles[0]];
    onChange?.({ target: { files: filesToUse, value: "" } });
  };

  return (
    <div
      className={
        label
          ? "relative flex min-w-[60px] flex-col items-center gap-1.5"
          : "relative"
      }
    >
      <input
        ref={resolvedInputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="hidden"
        onChange={onChange}
      />
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-busy={uploading || undefined}
        disabled={disabled}
        onClick={onClick || (() => resolvedInputRef.current?.click())}
        onDragEnter={handleUploadDragEnter}
        onDragLeave={handleUploadDragLeave}
        onDragOver={handleUploadDragOver}
        onDrop={handleUploadDrop}
        className={`${promptMediaButtonClassName()} disabled:cursor-not-allowed disabled:opacity-50${
          isUploadDragging ? " ring-2 ring-primary border-primary bg-primary/10" : ""
        }`}
      >
        {uploading ? (
          <div className="flex flex-col items-center justify-center w-full h-full absolute inset-0 bg-black/80 z-20 backdrop-blur-[2px]">
            <svg className="w-8 h-8 -rotate-90">
              <circle cx="16" cy="16" r="14" stroke="currentColor" strokeWidth="2" fill="transparent" className="text-white/10" />
              <circle
                cx="16"
                cy="16"
                r="14"
                stroke="currentColor"
                strokeWidth="2"
                fill="transparent"
                strokeDasharray={88}
                strokeDashoffset={88 - (88 * progress) / 100}
                className="text-[#22d3ee] transition-all duration-300"
              />
            </svg>
            <span className="absolute text-[9px] font-black text-[#22d3ee] leading-none">{progress}%</span>
          </div>
        ) : type === "video" ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-white/40 group-hover:text-[#22d3ee] transition-colors">
            <polygon points="23 7 16 12 23 17 23 7" />
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
          </svg>
        ) : type === "audio" ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-white/40 group-hover:text-[#22d3ee] transition-colors">
            <path d="M9 18V5l10-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="16" cy="16" r="3" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-white/40 group-hover:text-[#22d3ee] transition-colors">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        )}
      </button>
      <span
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {uploading ? copy.upload.uploadingProgress.replace('{title}', title).replace('{progress}', announcedProgress) : ""}
      </span>
      <ReferenceMediaLabel label={label} required={required} />
    </div>
  );
}

// ── SVG icons (kept inline to avoid extra deps) ───────────────────────────────

const CheckSvg = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="#22d3ee"
    strokeWidth="4"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const VideoIconSvg = ({ className }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    className={className}
  >
    <polygon points="23 7 16 12 23 17 23 7" />
    <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
  </svg>
);

const VideoReadySvg = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    className="text-primary"
  >
    <polygon points="23 7 16 12 23 17 23 7" />
    <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
    <polyline points="7 10 10 13 15 8" stroke="#22d3ee" strokeWidth="2.5" />
  </svg>
);

// ── Dropdown components ───────────────────────────────────────────────────────

const PROVIDER_LOGOS = {
  openai: "https://cdn.muapi.ai/models/openai.png",
  google: "https://cdn.muapi.ai/models/gemini.png",
  kling: "https://cdn.muapi.ai/models/kling.png",
  alibaba: "https://cdn.muapi.ai/models/alibaba.png",
  bytedance: "https://cdn.muapi.ai/models/bytedance.png",
  blackforest: "https://cdn.muapi.ai/models/bfl.png",
  minimax: "https://cdn.muapi.ai/models/minimax.png",
  suno: "https://cdn.muapi.ai/models/suno.png",
  anthropic: "https://cdn.muapi.ai/models/claude.png",
  meshy: "https://cdn.muapi.ai/models/meshy-3.png",
  tripo3d: "https://cdn.muapi.ai/models/tripo3d.png",
  grok: "https://cdn.muapi.ai/models/xai.png",
  muapi: "https://cdn.muapi.ai/models/muapi.png",
  midjourney: "https://cdn.muapi.ai/models/midjourney.png",
  vidu: "https://cdn.muapi.ai/models/vidu.png",
  runway: "https://cdn.muapi.ai/models/runway.png",
  luma: "https://cdn.muapi.ai/models/luma.png",
  ideogram: "https://cdn.muapi.ai/models/ideogram.png",
  leonardoai: "https://cdn.muapi.ai/models/leonardoai.png",
  hunyuan: "https://cdn.muapi.ai/models/hunyuan.png",
  hidream: "https://cdn.muapi.ai/models/hidream.png",
  lightricks: "https://cdn.muapi.ai/models/lightricks.png",
  pixverse: "https://cdn.muapi.ai/models/pixverse.png",
  reve: "https://cdn.muapi.ai/models/reve.png",
  stability: "https://cdn.muapi.ai/models/stability.png"
};

const invertLogos = ['openai', 'blackforest', 'runway', 'ideogram', 'lightricks', 'grok'];

function seedanceToolLabel(tool, copy, includeAction = false) {
  return [
    includeAction ? copy.seedance.toolNames[tool.group] : null,
    copy.seedance.toolVariants[tool.variant],
    tool.resolution,
  ].filter(Boolean).join(" · ");
}

const OGI_PICKER_FG = "text-[color:var(--ogi-fg,var(--foreground))]";
const OGI_PICKER_MUTED = "text-[color:var(--ogi-muted,var(--muted-foreground))]";
const OGI_PICKER_FAINT = "text-[color:var(--ogi-faint,color-mix(in_oklab,var(--muted-foreground)_72%,transparent))]";
const OGI_PICKER_BORDER = "border-[color:var(--ogi-border,color-mix(in_oklab,var(--border)_85%,transparent))]";
const OGI_PICKER_HOVER = "hover:bg-[color-mix(in_oklab,var(--ogi-fg,var(--foreground))_6%,transparent)]";
const OGI_PICKER_SURFACE = "bg-[color-mix(in_oklab,var(--ogi-fg,var(--foreground))_4%,transparent)]";

function ModelDropdown({
  selectedModel,
  onSelect,
  onClose,
  copy = en,
  apiProviderId = "muapi-proxy",
  gatewayPricingByGatewayModelId = {},
  dynamicGatewayPickerEntries = [],
  estimateDurationSeconds = 5,
}) {
  const [search, setSearch] = useState("");
  const selectedEntry = videoModelPickerEntryByVariantId.get(selectedModel);
  const selectedModelProvider = selectedEntry?.family.provider || "all";
  const providerVisibleEntries = useMemo(() => {
    const base = videoModelPickerEntries.filter((entry) =>
      isVideoPickerEntryVisibleForApiProvider(entry, apiProviderId),
    );
    if (apiProviderId !== "vercel-ai-gateway" || dynamicGatewayPickerEntries.length === 0) {
      return base;
    }
    const knownSlugs = new Set();
    for (const entry of base) {
      const slug = pickerEntryGatewaySlug(entry, selectedModel, gatewayPricingByGatewayModelId);
      if (slug) knownSlugs.add(slug);
    }
    const extras = dynamicGatewayPickerEntries.filter((entry) => {
      const slug = pickerEntryGatewaySlug(entry, selectedModel, gatewayPricingByGatewayModelId);
      return slug && !knownSlugs.has(slug);
    });
    return [...base, ...extras];
  }, [
    apiProviderId,
    dynamicGatewayPickerEntries,
    gatewayPricingByGatewayModelId,
    selectedModel,
  ]);
  const modelCategories = [
    {
      id: "all",
      label: copy.categories.all,
      entries: providerVisibleEntries,
    },
    {
      id: "t2v",
      label: copy.categories.t2v,
      entries: providerVisibleEntries.filter((entry) => entry.variantsByMode.t2v && !getVeoToolConfiguration(entry.defaultVariant.model.id)),
    },
    {
      id: "i2v",
      label: copy.categories.i2v,
      entries: providerVisibleEntries.filter((entry) => entry.variantsByMode.i2v),
    },
    {
      id: "v2v",
      label: copy.categories.v2v,
      entries: providerVisibleEntries.filter((entry) => entry.variantsByMode.v2v || getVeoToolConfiguration(entry.defaultVariant.model.id)),
    },
  ];
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [selectedProvider, setSelectedProvider] = useState(
    () => selectedModelProvider,
  );
  const activeCategory = modelCategories.find((category) => category.id === selectedCategory) || modelCategories[0];
  const modelEntries = activeCategory.entries;

  const activeItemRef = useRef(null);

  useEffect(() => {
    // Automatically scroll the active model into view when opening
    if (activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ block: "nearest" });
    }
  }, []);

  const getProviderStyle = (provider) => {
    switch (provider) {
      case "grok":
        return { text: "xI", bg: "bg-orange-500/10 text-orange-400 border-orange-500/25" };
      case "openai":
        return { text: "O", bg: "bg-emerald-500/10 text-emerald-400 border-emerald-500/25" };
      case "google":
        return { text: "G", bg: "bg-blue-500/10 text-blue-400 border-blue-500/25" };
      case "blackforest":
        return { text: "BF", bg: "bg-amber-500/10 text-amber-400 border-amber-500/25" };
      case "bytedance":
        return { text: "BD", bg: "bg-purple-500/10 text-purple-400 border-purple-500/25" };
      case "midjourney":
        return { text: "MJ", bg: "bg-indigo-500/10 text-indigo-400 border-indigo-500/25" };
      case "kling":
        return { text: "KL", bg: "bg-rose-500/10 text-rose-400 border-rose-500/25" };
      case "vidu":
        return { text: "VD", bg: "bg-cyan-500/10 text-cyan-400 border-cyan-500/25" };
      case "minimax":
        return { text: "MX", bg: "bg-pink-500/10 text-pink-400 border-pink-500/25" };
      case "ideogram":
        return { text: "ID", bg: "bg-yellow-500/10 text-yellow-400 border-yellow-500/25" };
      case "luma":
        return { text: "LM", bg: "bg-teal-500/10 text-teal-400 border-teal-500/25" };
      case "alibaba":
        return { text: "AL", bg: "bg-sky-500/10 text-sky-400 border-sky-500/25" };
      case "leonardoai":
        return { text: "LE", bg: "bg-violet-500/10 text-violet-400 border-violet-500/25" };
      case "stability":
        return { text: "SD", bg: "bg-fuchsia-500/10 text-fuchsia-400 border-fuchsia-500/25" };
      default:
        const name = provider ? provider.toUpperCase() : "AI";
        return { text: name.substring(0, 2), bg: "bg-primary/10 text-primary border-primary/25" };
    }
  };

  // Dynamically compute list of providers from the input models lists
  const availableProviders = [];
  const seenProviders = new Set();
  
  modelEntries.forEach(({ family }) => {
    const pId = family.provider || 'muapi';
    const pName = family.provider_name || 'Muapi';
    if (!seenProviders.has(pId)) {
      seenProviders.add(pId);
      availableProviders.push({ id: pId, name: pName });
    }
  });

  const lf = search.toLowerCase();

  const filtered = modelEntries.filter((entry) => {
    const { family } = entry;
    // 1. Filter by provider tab
    if (selectedProvider !== "all") {
      const pId = family.provider || 'muapi';
      if (pId !== selectedProvider) return false;
    }
    // 2. Filter by search query
    return entry.searchText.includes(lf);
  });
  const selectedTool = getSeedanceToolConfiguration(selectedModel);
  const selectedVeoTool = getVeoToolConfiguration(selectedModel);
  const mainEntries = [];
  const seedanceToolsByGroup = { continueGenerated: [], removeWatermark: [] };
  const veoTools = [];
  for (const entry of filtered) {
    const tool = getSeedanceToolConfiguration(entry.defaultVariant.model.id);
    const veoTool = getVeoToolConfiguration(entry.defaultVariant.model.id);
    if (tool) seedanceToolsByGroup[tool.group][tool.order] = entry;
    else if (veoTool) veoTools[veoTool.order] = entry;
    else mainEntries.push(entry);
  }

  const getIconColor = (family) => {
    if (family.id.includes("kling")) return "bg-blue-500/10 text-blue-400 border-blue-500/10";
    if (family.id.includes("veo")) return "bg-purple-500/10 text-purple-400 border-purple-500/10";
    if (family.id.includes("sora")) return "bg-rose-500/10 text-rose-400 border-rose-500/10";
    return "bg-primary/10 text-primary border-primary/10";
  };

  const labelForEntry = (entry) => entry.name;

  const priceForEntry = (entry) => {
    if (apiProviderId !== "vercel-ai-gateway") return null;
    const variant =
      (selectedModel && entry.variantsByMode
        ? Object.values(entry.variantsByMode).find((v) => v?.model?.id === selectedModel)
        : null) || entry.defaultVariant;
    const slug = pickerEntryGatewaySlug(entry, selectedModel, gatewayPricingByGatewayModelId);
    return resolveVideoPickerUsdPriceLabel(slug, gatewayPricingByGatewayModelId, {
      modelId: variant?.model?.id,
      durationSeconds: estimateDurationSeconds,
    });
  };

  const renderItem = (entry, label = labelForEntry(entry)) => {
    const { family } = entry;
    const isSelected = selectedEntry === entry;
    const usdPrice = priceForEntry(entry);
    return (
    <button
      type="button"
      key={entry.id}
      aria-pressed={isSelected}
      ref={isSelected ? activeItemRef : null}
      className={`flex w-full text-left items-center justify-between gap-2 p-3.5 rounded-2xl cursor-pointer transition-all border border-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${OGI_PICKER_HOVER} hover:border-[color:var(--ogi-border,color-mix(in_oklab,var(--border)_85%,transparent))] ${isSelected ? `${OGI_PICKER_SURFACE} ${OGI_PICKER_BORDER}` : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(entry, activeCategory.id);
        onClose();
      }}
    >
      <div className="flex items-center gap-3.5">
        {PROVIDER_LOGOS[family.provider] ? (
          <div className={`w-8 h-8 rounded-xl border ${OGI_PICKER_BORDER} overflow-hidden shrink-0 flex items-center justify-center ${OGI_PICKER_SURFACE}`}>
            <img
              src={PROVIDER_LOGOS[family.provider]}
              alt={family.provider_name}
              className={`w-full h-full object-contain p-1 ${invertLogos.includes(family.provider) ? "invert" : ""}`}
            />
          </div>
        ) : (
          <div
            className={`w-9 h-9 ${getIconColor(family)} border rounded-xl flex items-center justify-center font-black text-xs shadow-inner uppercase`}
          >
            {entry.name.charAt(0)}
          </div>
        )}
        <div className="flex flex-col gap-0.5 min-w-0 flex-1">
          <span className={`text-xs font-bold ${OGI_PICKER_FG} tracking-tight truncate`}>
            {label}
          </span>
          <div className="flex items-center gap-1.5">
            {selectedProvider === "all" && family.provider_name && (
              <span className={`text-[9px] ${OGI_PICKER_FAINT}`}>
                {family.provider_name}
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0 pl-2">
        {usdPrice ? (
          <span
            className={`text-[10px] font-mono tabular-nums ${OGI_PICKER_MUTED}`}
            title="Estimated USD (default duration)"
          >
            {usdPrice}
          </span>
        ) : null}
        {isSelected ? <CheckSvg /> : null}
      </div>
    </button>
    );
  };

  return (
    <div className="flex gap-4 h-full max-h-[70vh] min-h-[350px]" data-ogi-model-picker="">
      {/* Left Sidebar: Provider tabs */}
      <div className={`flex flex-col gap-2.5 items-center pr-2 border-r ${OGI_PICKER_BORDER} shrink-0 select-none overflow-y-auto custom-scrollbar w-14 pt-0.5`}>
        <button
          type="button"
          onClick={() => setSelectedProvider("all")}
          className={`w-8 h-8 rounded-full flex items-center justify-center border transition-all flex-shrink-0 cursor-pointer ${
            selectedProvider === "all"
              ? "bg-[color-mix(in_oklab,var(--ogi-fg,var(--foreground))_10%,transparent)] text-yellow-500 border-yellow-500/30 shadow-md scale-105"
              : `${OGI_PICKER_SURFACE} ${OGI_PICKER_MUTED} ${OGI_PICKER_BORDER} ${OGI_PICKER_HOVER} hover:text-[color:var(--ogi-fg,var(--foreground))]`
          }`}
          title={copy.providers.allProviders}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill={selectedProvider === "all" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
        </button>
        
        {availableProviders.map(p => {
          const style = getProviderStyle(p.id);
          const isSelected = selectedProvider === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedProvider(p.id)}
              aria-pressed={isSelected}
              className={`w-8 h-8 flex-shrink-0 rounded-full flex items-center justify-center overflow-hidden font-black text-[10px] border transition-all cursor-pointer ${
                isSelected
                  ? `${style.bg} scale-105 shadow-md shadow-black/10`
                  : `${OGI_PICKER_SURFACE} ${OGI_PICKER_FAINT} ${OGI_PICKER_BORDER} ${OGI_PICKER_HOVER}`
              }`}
              title={p.name}
            >
              {PROVIDER_LOGOS[p.id] ? (
                <img
                  src={PROVIDER_LOGOS[p.id]}
                  alt={p.name}
                  className={`w-full h-full rounded-full object-contain ${invertLogos.includes(p.id) ? "invert" : ""}`}
                />
              ) : (
                style.text
              )}
            </button>
          );
        })}
      </div>

      {/* Right Pane: Search + Lists */}
      <div className="flex-1 flex flex-col gap-2 min-w-0">
        <div className={`px-1 pb-2 border-b ${OGI_PICKER_BORDER} shrink-0 space-y-2`}>
          <div className="flex gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">
            {modelCategories.map((category) => (
              <button
                key={category.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(category.id);
                  setSelectedProvider("all");
                }}
                className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[10px] font-bold transition-colors border ${
                  selectedCategory === category.id
                    ? "bg-primary/15 text-primary border-primary/30"
                    : `${OGI_PICKER_SURFACE} ${OGI_PICKER_MUTED} ${OGI_PICKER_BORDER} ${OGI_PICKER_HOVER}`
                }`}
              >
                {category.label}
              </button>
            ))}
          </div>
          <div className={`flex items-center gap-3 ${OGI_PICKER_SURFACE} rounded-xl px-4 py-2 border ${OGI_PICKER_BORDER} focus-within:border-primary/50 transition-colors`}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              className="text-muted"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="M21 21l-4.35-4.35" />
            </svg>
            <input
              type="text"
              placeholder={copy.search.placeholder}
              value={search}
              onChange={(e) => {
                const value = e.target.value;
                setSearch(value);
                if (value.trim()) setSelectedProvider("all");
              }}
              onClick={(e) => e.stopPropagation()}
              className={`bg-transparent border-none text-xs ${OGI_PICKER_FG} focus:ring-0 w-full p-0 outline-none placeholder:${OGI_PICKER_FAINT}`}
            />
          </div>
        </div>
        
        <div className="text-xs font-bold text-secondary px-2 py-1 shrink-0 flex items-center justify-between">
          <span>{activeCategory.label} models</span>
          {selectedProvider !== "all" && (
            <span className={`text-[10px] ${OGI_PICKER_SURFACE} px-2 py-0.5 rounded ${OGI_PICKER_MUTED}`}>
              {availableProviders.find(p => p.id === selectedProvider)?.name || selectedProvider}
            </span>
          )}
        </div>
        
        <div className="flex flex-col gap-1.5 overflow-y-auto custom-scrollbar pr-1 pb-2 flex-1">
          {filtered.length === 0 ? (
            <div className={`text-xs ${OGI_PICKER_FAINT} text-center py-6`}>
              No models found
            </div>
          ) : (
            <>
              {mainEntries.map((entry) => renderItem(entry))}
              {Object.values(seedanceToolsByGroup).some((entries) => entries.length > 0) && (
                <details open={Boolean(search.trim()) || Boolean(selectedTool)} className="mt-2 border-t border-white/5 pt-2">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-white/50">
                    {copy.seedance.tools}
                  </summary>
                  {["continueGenerated", "removeWatermark"].map((group) => {
                    const entries = seedanceToolsByGroup[group].filter(Boolean);
                    return entries.length > 0 && (
                      <div key={group} role="group" aria-label={copy.seedance[group]} className="pt-2">
                        <p className="px-3 pb-1 text-[11px] font-semibold text-white/60">{copy.seedance[group]}</p>
                        {entries.map((entry) => renderItem(entry, seedanceToolLabel(getSeedanceToolConfiguration(entry.defaultVariant.model.id), copy)))}
                      </div>
                    );
                  })}
                </details>
              )}
              {veoTools.length > 0 && (
                <details open={Boolean(search.trim()) || Boolean(selectedVeoTool)} className="mt-2 border-t border-white/5 pt-2">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-semibold text-white/50">{copy.veo.tools}</summary>
                  <p className="px-3 pb-2 text-[11px] text-white/45">{copy.veo.toolsHelp}</p>
                  {veoTools.filter(Boolean).map((entry) => renderItem(
                    entry, copy.veo.toolNames[getVeoToolConfiguration(entry.defaultVariant.model.id).key],
                  ))}
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Control button ────────────────────────────────────────────────────────────

// ── Dropdown panel ─────────────────────────────────────────────────────────────
// Rendered inside a `relative` wrapper div; floats above the anchor button.

// ── Main component ────────────────────────────────────────────────────────────

export default function VideoStudio({
  apiKey,
  storageScope = null,
  apiProviderId = "muapi-proxy",
  /** OWeb host: `"t2v"` on `/studio/video`, `"i2v"` on `/studio/video/image-to-video`. */
  routeMode = null,
  onGenerationStart,
  onGenerationEnd,
  onGenerationComplete,
  onGenerationError,
  historyItems,
  onDeleteHistoryItem,
  droppedFiles,
  onFilesHandled,
  locale = "en",
  initialPrompt = null,
  autoGenerateToken = null,
}) {
  const copy = useMemo(() => resolveCopy(en, zh, locale), [locale]);
  const router = useRouter();
  const isCompactLayout = useCompactStudioLayout();
  const LEGACY_PERSIST_KEY = "hg_video_studio_persistent";
  const PERSIST_KEY = scopedPersistKey(LEGACY_PERSIST_KEY, apiKey, storageScope);
  useEffect(() => {
    migrateLegacyPersistKey(LEGACY_PERSIST_KEY, PERSIST_KEY);
  }, [PERSIST_KEY]);

  const [gatewayPricingByGatewayModelId, setGatewayPricingByGatewayModelId] = useState({});
  const [dynamicGatewayPickerEntries, setDynamicGatewayPickerEntries] = useState([]);
  useEffect(() => {
    if (apiProviderId !== "vercel-ai-gateway") {
      setGatewayPricingByGatewayModelId({});
      setDynamicGatewayPickerEntries([]);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/vercel-gateway/models");
        if (!response.ok) return;
        const data = await response.json();
        if (!cancelled) {
          setGatewayPricingByGatewayModelId(data.pricingByGatewayModelId || {});
          const dynamic = (data.gatewayVideoModels || []).map((model) =>
            buildGatewayApiPickerEntry(model),
          );
          setDynamicGatewayPickerEntries(dynamic);
        }
      } catch {
        /* pricing is optional UI sugar */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiProviderId]);

  // ── generation state ──
  const [imageMode, setImageMode] = useState(() => routeMode === "i2v"); // i2v
  const [v2vMode, setV2vMode] = useState(false);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(null);

  // ── model / params ──
  const defaultModel = t2vModels[0];
  const defaultFamily = videoModelCatalog.familyByVariantId.get(defaultModel.id);
  const [selectedModel, setSelectedModel] = useState(defaultModel.id);
  const [selectedFamilyId, setSelectedFamilyId] = useState(defaultFamily.id);
  const [selectedAr, setSelectedAr] = useState(
    defaultModel.inputs?.aspect_ratio?.default || "16:9",
  );
  const [selectedDuration, setSelectedDuration] = useState(
    defaultModel.inputs?.duration?.default || 5,
  );
  const [selectedResolution, setSelectedResolution] = useState(
    defaultModel.inputs?.resolution?.default || "",
  );
  const [selectedQuality, setSelectedQuality] = useState(
    defaultModel.inputs?.quality?.default || "",
  );
  const [selectedEffect, setSelectedEffect] = useState("");
  const [modelParameterValues, setModelParameterValues] = useState(() =>
    createModelParameterValues(defaultModel),
  );

  // ── upload progress ──
  const [imageProgress, setImageProgress] = useState(0);
  const [videoProgress, setVideoProgress] = useState(0);

  // ── control visibility ──
  const [showAr, setShowAr] = useState(true);
  const [showDuration, setShowDuration] = useState(true);
  const [showResolution, setShowResolution] = useState(false);
  const [showQuality, setShowQuality] = useState(false);
  const [showEffect, setShowEffect] = useState(false);

  // ── uploads ──
  const [uploadedImageUrls, setUploadedImageUrls] = useState([]);
  const [imageUploading, setImageUploading] = useState(false);
  const [uploadedEndImageUrl, setUploadedEndImageUrl] = useState(null);
  const [endImageUploading, setEndImageUploading] = useState(false);
  const [endImageProgress, setEndImageProgress] = useState(0);
  const [uploadedVideoUrls, setUploadedVideoUrls] = useState([]);
  const [videoUploading, setVideoUploading] = useState(false);
  const [uploadedAudioUrls, setUploadedAudioUrls] = useState([]);
  const [audioUploading, setAudioUploading] = useState(false);
  const [audioProgress, setAudioProgress] = useState(0);
  const [workflowMediaDrafts, setWorkflowMediaDrafts] = useState({});
  const [workflowUploadSlotId, setWorkflowUploadSlotId] = useState(null);
  const mediaUploading = imageUploading || endImageUploading || videoUploading ||
    audioUploading || Boolean(workflowUploadSlotId);
  const uploadedImageUrl = uploadedImageUrls[0] || null;
  const uploadedVideoUrl = uploadedVideoUrls[0] || null;

  // ── generation / canvas ──
  const [generateError, setGenerateError] = useState(null);
  const [outputPreview, setOutputPreview] = useState(null);
  const [canvasUrl, setCanvasUrl] = useState(null);
  const [canvasModel, setCanvasModel] = useState(null);
  const [showCanvas, setShowCanvas] = useState(false);
  const [isDrawModalOpen, setIsDrawModalOpen] = useState(false);
  const [generationSources, setGenerationSources] = useState({});
  const [selectedVeoSourceId, setSelectedVeoSourceId] = useState("");

  // ── history ──
  const [localHistory, setLocalHistory] = useState([]);
  const [activeHistoryIdx, setActiveHistoryIdx] = useState(0);

  // ── dropdown ──
  const [openDropdown, setOpenDropdown] = useState(null);
  const [flowOptionsOpen, setFlowOptionsOpen] = useState(false);
  const [videoBatchSize, setVideoBatchSize] = useState(1);

  // ── prompt ──
  const [prompt, setPrompt] = useState("");

  // ── refs ──
  const containerRef = useRef(null);
  const textareaRef = useRef(null);
  const dropdownRef = useRef(null);
  const imageFileInputRef = useRef(null);
  const endImageFileInputRef = useRef(null);
  const videoFileInputRef = useRef(null);
  const audioFileInputRef = useRef(null);
  const resultVideoRef = useRef(null);
  const workflowControlId = useId();
  const workflowMenuId = `${workflowControlId}-menu`;
  const hasRestored = useRef(false);
  const selectionRef = useRef(null);
  selectionRef.current = {
    selectedFamilyId,
    selectedModel,
    selectedWorkflowId,
    imageMode,
    v2vMode,
  };
  const workflowVariantPreferencesRef = useRef(new Map());
  const workflowUploadSlotRef = useRef(null);
  const workflowDraftSessionRef = useRef(0);
  const generationPoolRef = useRef(null);
  const mediaRef = useRef(null);
  mediaRef.current = {
    imageUrls: uploadedImageUrls,
    endImageUrl: uploadedEndImageUrl,
    videoUrls: uploadedVideoUrls,
    audioUrls: uploadedAudioUrls,
  };
  const workflowMediaDraftsRef = useRef(workflowMediaDrafts);
  workflowMediaDraftsRef.current = workflowMediaDrafts;
  const commonParameterValuesRef = useRef(null);
  commonParameterValuesRef.current = {
    ...modelParameterValues,
    aspectRatio: selectedAr,
    duration: selectedDuration,
    resolution: selectedResolution,
    quality: selectedQuality,
  };

  // ── derived data ──
  const history = historyItems ?? localHistory;
  const activeVideoJobs = useMemo(() => countActiveVideoJobs(history), [history]);
  // Compact panels (viewport <= 1023px, including the Command studio rail) render
  // MobileFlowPrompt, which reads `generating` on every paint. Wide layout does not.
  const generating = activeVideoJobs > 0;

  const patchLocalHistoryEntry = useCallback((entryId, patch) => {
    setLocalHistory((prev) => patchVideoHistoryEntry(prev, entryId, patch));
  }, []);

  const enqueueVideoGeneration = useCallback(
    (jobId, run) => {
      if (!generationPoolRef.current) {
        generationPoolRef.current = createVideoGenerationConcurrencyPool({
          patchLocalHistoryEntry,
        });
      }
      generationPoolRef.current.enqueueVideoGeneration(jobId, run);
    },
    [patchLocalHistoryEntry],
  );

  // See ImageStudio's handleDeleteEntry: when historyItems is server-backed
  // (White Label / backfilled sessions), localHistory isn't what's rendered,
  // so removal has to go through the parent to delete server-side and
  // update the same state `history` reads from.
  const handleDeleteEntry = useCallback(async (entry, idx) => {
    if (historyItems && onDeleteHistoryItem) {
      await onDeleteHistoryItem(entry);
    } else {
      setLocalHistory((prev) => prev.filter((_, i) => i !== idx));
    }
  }, [historyItems, onDeleteHistoryItem]);

  const getCurrentAspectRatios = useCallback(
    (id) =>
      imageMode
        ? getAspectRatiosForI2VModel(id)
        : getAspectRatiosForVideoModel(id),
    [imageMode],
  );

  const getCurrentDurations = useCallback(
    (id) =>
      imageMode ? getDurationsForI2VModel(id) : getDurationsForModel(id),
    [imageMode],
  );

  const getCurrentResolutions = useCallback(
    (id) =>
      imageMode
        ? getResolutionsForI2VModel(id)
        : getResolutionsForVideoModel(id),
    [imageMode],
  );

  const getCurrentModel = useCallback(
    () => videoModelCatalog.variantById.get(selectedModel)?.model,
    [selectedModel],
  );

  const isMotionControlSelection = useCallback(
    (modelId, isV2v) => {
      if (!isV2v) return false;
      const m = videoModelCatalog.variantById.get(modelId)?.model;
      return !!m?.imageField;
    },
    [],
  );

  // ── update controls when the selected model changes ─────────────────────
  const applyControlsForModel = useCallback(
    (modelId, isImageMode, isV2vMode) => {
      if (getGroupedVideoConfiguration(modelId)) {
        const model = videoModelCatalog.variantById.get(modelId)?.model;
        const options = getVideoCommonOptions(model, commonParameterValuesRef.current);
        const values = getVideoCommonValues(model, commonParameterValuesRef.current);
        setShowAr(options.aspectRatios.length > 0);
        setShowDuration(options.durations.length > 0);
        setShowResolution(options.resolutions.length > 0);
        setShowQuality(options.qualities.length > 0);
        setShowEffect(false);
        if (values.aspectRatio !== undefined) setSelectedAr(values.aspectRatio);
        if (values.duration !== undefined) setSelectedDuration(values.duration);
        const resolution = values.resolution ?? getSeedanceEndpointResolution(modelId);
        if (resolution !== undefined) setSelectedResolution(resolution);
        if (values.quality !== undefined) setSelectedQuality(values.quality);
        return;
      }
      if (isV2vMode || getVeoToolConfiguration(modelId)) {
        setShowAr(false);
        setShowDuration(false);
        setShowResolution(false);
        setShowQuality(false);
        setShowEffect(false);
        return;
      }

      const model = videoModelCatalog.variantById.get(modelId)?.model;

      const ars = isImageMode
        ? getAspectRatiosForI2VModel(modelId)
        : getAspectRatiosForVideoModel(modelId);
      if (ars.length > 0) {
        setSelectedAr(ars[0]);
        setShowAr(true);
      } else {
        setShowAr(false);
      }

      const durations = isImageMode
        ? getDurationsForI2VModel(modelId)
        : getDurationsForModel(modelId);
      if (durations.length > 0) {
        setSelectedDuration(model?.inputs?.duration?.default ?? durations[0]);
        setShowDuration(true);
      } else {
        setShowDuration(false);
      }

      const resolutions = isImageMode
        ? getResolutionsForI2VModel(modelId)
        : getResolutionsForVideoModel(modelId);
      if (resolutions.length > 0) {
        setSelectedResolution(resolutions[0]);
        setShowResolution(true);
      } else {
        setShowResolution(false);
      }

      const qualities = model?.inputs?.quality?.enum || [];
      if (qualities.length > 0) {
        setSelectedQuality(model?.inputs?.quality?.default || qualities[0]);
        setShowQuality(true);
      } else {
        setSelectedQuality("");
        setShowQuality(false);
      }

      const effects = isImageMode ? getEffectsForI2VModel(modelId) : [];
      if (effects.length > 0) {
        setSelectedEffect(getDefaultEffectForI2VModel(modelId) || effects[0]);
        setShowEffect(true);
      } else {
        setSelectedEffect("");
        setShowEffect(false);
      }
    },
    [],
  );

  const selectedFamily =
    videoModelCatalog.familyById.get(selectedFamilyId) || defaultFamily;
  const currentFamilyMode = v2vMode ? "v2v" : imageMode ? "i2v" : "t2v";
  const v2vToolSelected = Boolean(getV2VModelById(selectedModel));
  const useV2VGeneration = v2vMode || v2vToolSelected;
  const workflowFamily = getVideoWorkflowFamily(selectedFamilyId);
  const selectedWorkflow = selectedWorkflowId
    ? workflowFamily?.workflowById.get(selectedWorkflowId) || null
    : null;
  const groupedConfiguration = getGroupedVideoConfiguration(selectedModel);
  const groupCopyKey = getGroupedVideoCopyKey(selectedFamilyId);
  const providerCopy = copy[groupCopyKey] || copy.seedance;
  const groupCopy = useMemo(() => ({
    ...copy.modelControls,
    ...providerCopy,
    fields: { ...copy.modelControls.fields, ...providerCopy.fields },
    adjustments: { ...copy.modelControls.adjustments, ...providerCopy.adjustments },
  }), [copy, providerCopy]);
  const workflowControlState = groupedConfiguration && workflowFamily
    ? { kind: "menu", workflow: null }
    : getVideoWorkflowControlState(
    workflowFamily,
    selectedModel,
  );
  const workflowMediaDraftKey = selectedWorkflowId
    ? getVideoWorkflowDraftKey(selectedFamilyId, selectedWorkflowId)
    : null;
  const selectedVariant = videoModelCatalog.variantById.get(selectedModel);
  const activeWorkflowMediaDraft = useMemo(
    () => workflowMediaDraftKey
      ? projectVideoWorkflowMedia(
          selectedVariant?.model,
          selectedWorkflowId,
          workflowMediaDrafts[workflowMediaDraftKey] || EMPTY_WORKFLOW_MEDIA_DRAFT,
        )
      : null,
    [
      selectedVariant,
      selectedWorkflowId,
      workflowMediaDraftKey,
      workflowMediaDrafts,
    ],
  );
  const selectedPickerEntry = videoModelPickerEntryByVariantId.get(selectedModel);
  const selectedTool = getSeedanceToolConfiguration(selectedModel);
  const selectedVeoTool = getVeoToolConfiguration(selectedModel);
  const veoContinuation = selectedVeoTool ? getContinuationConfig(selectedModel) : null;
  const veoSources = useMemo(() => selectedVeoTool
    ? getCompatibleContinuationSources(selectedModel, history) : [],
  [selectedModel, selectedVeoTool, history]);
  const selectedVeoSource = veoSources.find((entry) => entry.requestId === selectedVeoSourceId) || veoSources[0];
  const selectedPickerBaseLabel = selectedTool
    ? seedanceToolLabel(selectedTool, copy, true)
    : selectedVeoTool ? copy.veo.toolNames[selectedVeoTool.key]
    : selectedPickerEntry?.name || selectedFamily.name;

  const costEstimateModelKind = useMemo(
    () => (v2vMode ? "v2v" : imageMode ? "i2v" : "t2v"),
    [v2vMode, imageMode],
  );

  const costEstimateParams = useMemo(() => {
    const currentModel = getCurrentModel();
    const workflowMedia = selectedWorkflowId
      ? activeWorkflowMediaDraft || {}
      : {
          imageUrls: uploadedImageUrls,
          endImageUrl: uploadedEndImageUrl,
          videoUrls: uploadedVideoUrls,
          audioUrls: uploadedAudioUrls,
        };
    return (
      buildVideoCostEstimatePayload({
        currentModel,
        selectedModel,
        modelKind: costEstimateModelKind,
        modelParameterValues,
        selectedAr,
        selectedDuration,
        selectedResolution,
        selectedQuality,
        selectedWorkflowId,
        workflowMedia,
        showEffect,
        selectedEffect,
        selectedVeoTool,
        prompt,
      }) ?? {
        model: selectedModel,
        duration: selectedDuration,
        resolution: selectedResolution || undefined,
        aspect_ratio: selectedAr,
        quality: selectedQuality || undefined,
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      }
    );
  }, [
    getCurrentModel,
    selectedModel,
    costEstimateModelKind,
    modelParameterValues,
    selectedAr,
    selectedDuration,
    selectedResolution,
    selectedQuality,
    selectedWorkflowId,
    activeWorkflowMediaDraft,
    uploadedImageUrls,
    uploadedEndImageUrl,
    uploadedVideoUrls,
    uploadedAudioUrls,
    showEffect,
    selectedEffect,
    selectedVeoTool,
    prompt,
  ]);

  const liveCostEstimate = useVideoCostEstimate({
    apiProviderId,
    apiKey,
    modelKind: costEstimateModelKind,
    params: costEstimateParams,
    freeLabel: copy.gallery.costUnknown,
  });

  const selectedPickerLabel = selectedPickerBaseLabel;

  const getSelectionPlan = useCallback((options = {}) => planGroupedVideoSelection({
    familyId: selectedFamilyId,
    workflowId: selectedWorkflowId,
    currentWorkflowId: selectedWorkflowId,
    media: activeWorkflowMediaDraft,
    currentModelId: selectedModel,
    nativeResolution: selectedResolution,
    commonValues: {
      ...modelParameterValues,
      aspectRatio: selectedAr, duration: selectedDuration,
      quality: selectedQuality,
    },
    ...options,
  }), [selectedFamilyId, selectedWorkflowId, selectedModel, selectedResolution, selectedAr, selectedDuration, selectedQuality, modelParameterValues, activeWorkflowMediaDraft]);
  const describeSelectionAdjustments = useCallback((adjustments) => {
    const valueLabel = (key, value) => {
      if (key === "duration") return getVideoDurationLabel(value, groupCopy);
      if (key === "aspectRatio") return getVideoAspectRatioLabel(value, groupCopy);
      if (key === "profile") return groupCopy.profiles[value]?.label || value;
      if (key === "speed") return groupCopy.speeds[value] || value;
      if (key === "resolution" && value === "default") return groupCopy.defaultResolution;
      return String(value).toLowerCase() === "4k" ? "4K" : value;
    };
    return adjustments.map(({ key, to }) =>
      groupCopy.adjustments[key].replace("{value}", valueLabel(key, to))).join(" · ");
  }, [groupCopy]);
  const groupedVariantOptions = useMemo(() => groupedConfiguration
    ? getGroupedVideoVariantOptions(selectedFamilyId, selectedWorkflowId, selectedModel)
      .filter((field) => field.key !== "resolution")
      .map((field) => ({
        ...field,
        options: field.options.map((option) => {
          const plan = getSelectionPlan({ changes: { [field.key]: option.value } });
          return {
            ...option,
            description: groupCopy.speedDescriptions?.[option.value],
            disabled: !plan,
            adjustmentDescription: plan ? describeSelectionAdjustments(plan.adjustments) : "",
          };
        }),
      }))
    : [], [groupedConfiguration, selectedFamilyId, selectedWorkflowId, selectedModel, getSelectionPlan, describeSelectionAdjustments, groupCopy]);
  const groupedProfile = groupedVariantOptions.find((field) => field.key === "profile");
  const groupedSpeed = groupedVariantOptions.find((field) => field.key === "speed");
  const groupedResolution = useMemo(() => {
    if (!groupedConfiguration) return null;
    const field = getGroupedVideoResolutionOptions(selectedFamilyId, selectedWorkflowId, selectedModel, selectedResolution, {
      aspectRatio: selectedAr, duration: selectedDuration, quality: selectedQuality,
    });
    return {
      ...field,
      key: "resolution",
      ...(groupCopyKey === "seedance" && !field.value && selectedWorkflowId !== "extend_uploaded_video"
        ? { label: groupCopy.defaultResolution } : {}),
      options: field.options.map((option) => {
        const adjustments = option.disabled ? [] : getGroupedVideoSelectionAdjustments({
          currentModelId: selectedModel, nativeResolution: selectedResolution,
          currentWorkflowId: selectedWorkflowId, media: activeWorkflowMediaDraft,
          commonValues: { ...modelParameterValues, aspectRatio: selectedAr, duration: selectedDuration, quality: selectedQuality },
          selection: option, changes: { resolution: option.value },
        });
        return { ...option, adjustmentDescription: describeSelectionAdjustments(adjustments) };
      }),
    };
  }, [groupedConfiguration, selectedFamilyId, selectedWorkflowId, selectedModel, selectedResolution, selectedAr, selectedDuration, selectedQuality, modelParameterValues, describeSelectionAdjustments, groupCopy, groupCopyKey, activeWorkflowMediaDraft]);
  const commonOptions = useMemo(
    () => getVideoCommonOptions(selectedVariant?.model, {
      ...modelParameterValues, aspectRatio: selectedAr, duration: selectedDuration,
      resolution: selectedResolution, quality: selectedQuality,
    }), [selectedVariant, modelParameterValues, selectedAr, selectedDuration, selectedResolution, selectedQuality],
  );
  const aspectRatioHelp = groupCopy[selectedVariant?.model.inputs?.aspect_ratio?.descriptionKey];
  const groupedModes = useMemo(() => groupedConfiguration && workflowFamily
    ? [...(workflowFamily.hasBase ? [{ id: null }] : []), ...workflowFamily.workflows].map((workflow) => {
        const plan = getSelectionPlan({ workflowId: workflow.id });
        return {
          id: workflow.id,
          label: groupCopy.modes[workflow.id || "text"],
          description: getVideoModeDescription(
            videoModelCatalog.variantById.get(plan?.selection.modelId)?.model,
            workflow.id, groupCopy,
          ),
          adjustmentDescription: plan ? describeSelectionAdjustments(plan.adjustments) : "",
          disabled: !plan,
        };
      })
    : [], [groupedConfiguration, workflowFamily, getSelectionPlan, describeSelectionAdjustments, groupCopy]);
  const promptDisabled = Boolean(selectedVeoTool && !selectedVariant?.model.inputs?.prompt) || shouldDisableVideoPrompt(
    selectedVariant?.model,
    useV2VGeneration ? "v2v" : currentFamilyMode,
  );
  const workflowMediaSlots = useMemo(
    () => selectedWorkflowId
      ? getVideoWorkflowMediaSlots(selectedVariant?.model, selectedWorkflowId)
      : [],
    [selectedVariant, selectedWorkflowId],
  );
  const currentModelCapabilities = getModelMediaCapabilities(selectedVariant?.model);
  const supplementalInputs = useMemo(
    () => {
      const inputs = getPromptSupplementalModelInputs(selectedVariant?.model);
      return groupedConfiguration
        ? inputs.filter(({ key }) => key !== "omni_reference_task_type").map(({ key, schema }) => ({
            key, schema: {
              ...schema, ...groupCopy.fields[key],
              ...(schema.descriptionKey ? { description: groupCopy[schema.descriptionKey] } : {}),
              ...(key === "generate_audio" && selectedWorkflowId === "edit_video" ? groupCopy.editAudio : {}),
            },
          }))
        : inputs;
    }, [selectedVariant, groupedConfiguration, selectedWorkflowId, groupCopy],
  );
  const handleModelParameterChange = useCallback((key, value) => {
    setModelParameterValues((values) => ({ ...values, [key]: value }));
    if (selectedVariant?.model.commonParameterRules) {
      commonParameterValuesRef.current = { ...commonParameterValuesRef.current, [key]: value };
      applyControlsForModel(selectedModel, imageMode, v2vMode);
    }
  }, [selectedVariant, selectedModel, imageMode, v2vMode, applyControlsForModel]);

  const applySelectedVariant = useCallback(
    (variant, mode, family, workflowId = null) => {
      const model = variant.model;
      const nextV2VMode = mode === "v2v";
      const nextImageMode = mode === "i2v";

      const previous = selectionRef.current;
      if (previous?.selectedFamilyId && previous?.selectedModel) {
        workflowVariantPreferencesRef.current.set(
          workflowContextKey(previous.selectedFamilyId, previous.selectedWorkflowId),
          previous.selectedModel,
        );
      }
      workflowVariantPreferencesRef.current.set(
        workflowContextKey(family.id, workflowId),
        model.id,
      );

      selectionRef.current = {
        selectedFamilyId: family.id,
        selectedModel: model.id,
        selectedWorkflowId: workflowId,
        imageMode: nextImageMode,
        v2vMode: nextV2VMode,
      };
      setSelectedFamilyId(family.id);
      setSelectedModel(model.id);
      setSelectedWorkflowId(workflowId);
      setModelParameterValues((values) =>
        mergeModelParameterValues(model, values),
      );
      setV2vMode(nextV2VMode);
      setImageMode(nextImageMode);
      applyControlsForModel(model.id, nextImageMode, nextV2VMode);
    },
    [applyControlsForModel],
  );

  const reconcileReferencesForModel = useCallback((model) => {
    const capabilities = getModelMediaCapabilities(model);
    setUploadedImageUrls((urls) => urls.slice(0, capabilities.image.maxItems));
    setUploadedVideoUrls((urls) => urls.slice(0, capabilities.video.maxItems));
    setUploadedAudioUrls((urls) => urls.slice(0, capabilities.audio.maxItems));
    if (!capabilities.image.separateLastItem) setUploadedEndImageUrl(null);
  }, []);

  const applyUserSelectedVariant = useCallback(
    (variant, mode, family, workflowId = null) => {
      if (workflowId) {
        const draftKey = getVideoWorkflowDraftKey(family.id, workflowId);
        const previous = selectionRef.current;
        const sourceWorkflowId = previous?.selectedFamilyId === family.id
          ? previous.selectedWorkflowId : null;
        const sourceDraftKey = sourceWorkflowId
          ? getVideoWorkflowDraftKey(family.id, sourceWorkflowId) : null;
        const sourceModel = sourceDraftKey
          ? videoModelCatalog.variantById.get(previous.selectedModel)?.model : null;
        const legacyMedia = mediaRef.current;
        setWorkflowMediaDrafts((drafts) => {
          if (drafts[draftKey]) return drafts;
          // Seed a new mode from matching active slots; keep existing drafts intact.
          const media = sourceDraftKey
            ? projectVideoWorkflowMedia(sourceModel, sourceWorkflowId, drafts[sourceDraftKey])
            : legacyMedia;
          return {
            ...drafts,
            [draftKey]: projectVideoWorkflowMedia(
              variant.model,
              workflowId,
              media,
            ),
          };
        });
      } else {
        reconcileReferencesForModel(variant.model);
      }
      if (shouldDisableVideoPrompt(variant.model, mode)) {
        setPrompt("");
      }
      applySelectedVariant(variant, mode, family, workflowId);
    },
    [applySelectedVariant, reconcileReferencesForModel],
  );

  useEffect(() => {
    const current = videoModelCatalog.variantById.get(selectedModel)?.model;
    if (current && isVideoModelVisibleForApiProvider(current, apiProviderId)) {
      if (apiProviderId === "comfy-runpod" && v2vMode) setV2vMode(false);
      if (apiProviderId === "heygen-gateway" && !v2vMode) setV2vMode(true);
      return;
    }

    const mappedVariant = resolveVideoVariantForApiProvider(
      videoModelCatalog,
      selectedModel,
      apiProviderId,
      v2vMode ? "v2v" : imageMode ? "i2v" : "t2v",
    );
    if (mappedVariant) {
      const mappedFamily = videoModelCatalog.familyByVariantId.get(mappedVariant.model.id);
      if (mappedFamily) {
        if (apiProviderId === "comfy-runpod" && v2vMode) setV2vMode(false);
        if (apiProviderId === "heygen-gateway" && !v2vMode) setV2vMode(true);
        applyUserSelectedVariant(mappedVariant, mappedVariant.mode, mappedFamily);
        return;
      }
    }

    const preferredVariantId =
      apiProviderId === "comfy-runpod"
        ? imageMode
          ? "oweb-sol-i2v"
          : "oweb-sol-t2v"
        : apiProviderId === "heygen-gateway"
          ? "heygen-video-translate"
          : null;
    const preferred = preferredVariantId
      ? videoModelCatalog.variantById.get(preferredVariantId)
      : null;
    const fallbackEntry = videoModelPickerEntries.find((entry) =>
      isVideoPickerEntryVisibleForApiProvider(entry, apiProviderId),
    );
    const target = preferred || fallbackEntry?.defaultVariant;
    if (!target?.model?.id) return;

    const family = videoModelCatalog.familyByVariantId.get(target.model.id);
    if (!family) return;

    if (apiProviderId === "comfy-runpod") setV2vMode(false);
    if (apiProviderId === "heygen-gateway") {
      setV2vMode(true);
      setImageMode(false);
    }
    const mode = target.mode || (imageMode ? "i2v" : "t2v");
    setImageMode(mode === "i2v");
    applyUserSelectedVariant(target, mode, family);
  }, [
    apiProviderId,
    selectedModel,
    imageMode,
    v2vMode,
    applyUserSelectedVariant,
  ]);

  // ── Persistence: Load ────────────────────────────────────────────────────
  useEffect(() => {
    try {
      const stored = localStorage.getItem(PERSIST_KEY);
      if (!stored) {
        if (routeMode === "i2v") {
          const variant = getFamilyVariant(
            videoModelCatalog,
            defaultFamily,
            "i2v",
            defaultModel.id,
          );
          if (variant) {
            applySelectedVariant(variant, "i2v", defaultFamily, null);
          } else {
            setImageMode(true);
            setV2vMode(false);
          }
        }
      } else {
        const data = JSON.parse(stored);
        let restoredMode = data.v2vMode ? "v2v" : data.imageMode ? "i2v" : "t2v";
        let restoredModelId = data.selectedModel || defaultModel.id;
        let restoredWorkflowId = null;
        let restoredModel = defaultModel;
        let restoredFamilyId = defaultFamily.id;
        let restoredResolution = data.selectedResolution;
        if (data.selectedModel) {
          const restored = resolvePersistedVideoWorkflowSelection(
            migrateSeedanceResolutionSelection(data.selectedModel, data.selectedResolution),
            data.selectedWorkflowId || null,
            { hasEndFrame: Boolean(data.uploadedEndImageUrl || data.uploadedImageUrls?.[1]) },
          );
          if (restored.family && restored.variant) {
            restoredModelId = restored.variant.model.id;
            restoredMode = restored.variant.mode;
            restoredWorkflowId = restored.workflowId;
            restoredModel = restored.variant.model;
            restoredFamilyId = restored.family.id;
            const resolutionField = getGroupedVideoResolutionOptions(
              restoredFamilyId, restoredWorkflowId, restoredModelId, restoredResolution,
            );
            // Restore the exact endpoint while respecting the workflow's allowed resolutions.
            restoredResolution = resolutionField.options.find((option) =>
              option.modelId === restoredModelId && option.value === resolutionField.value,
            )?.resolution ?? restoredResolution;
            setSelectedModel(restoredModelId);
            setSelectedFamilyId(restored.family.id);
            setSelectedWorkflowId(restored.workflowId);
            setModelParameterValues(
              mergeModelParameterValues(
                restoredModel,
                data.modelParameterValues || {},
              ),
            );
          }
        }
        // URL wins over last-session mode so Image to video nav actually opens i2v.
        if ((routeMode === "i2v" || routeMode === "t2v") && restoredMode !== routeMode) {
          const family =
            videoModelCatalog.familyById.get(restoredFamilyId) || defaultFamily;
          const variant = getFamilyVariant(
            videoModelCatalog,
            family,
            routeMode,
            restoredModelId,
          );
          if (variant) {
            restoredModelId = variant.model.id;
            restoredModel = variant.model;
            restoredFamilyId = family.id;
            restoredWorkflowId = null;
            setSelectedModel(restoredModelId);
            setSelectedFamilyId(restoredFamilyId);
            setSelectedWorkflowId(null);
            setModelParameterValues(
              mergeModelParameterValues(
                restoredModel,
                data.modelParameterValues || {},
              ),
            );
          }
          restoredMode = routeMode;
        }
        if (getV2VModelById(restoredModelId) && restoredMode !== "v2v") {
          restoredMode = "v2v";
        }
        setImageMode(restoredMode === "i2v");
        setV2vMode(restoredMode === "v2v");
        if (data.selectedAr) setSelectedAr(data.selectedAr);
        if (data.selectedDuration) setSelectedDuration(data.selectedDuration);
        if (restoredResolution) setSelectedResolution(restoredResolution);
        if (data.selectedQuality) setSelectedQuality(data.selectedQuality);
        if (data.selectedEffect) setSelectedEffect(data.selectedEffect);
        if (data.selectedVeoSourceId) setSelectedVeoSourceId(data.selectedVeoSourceId);
        if (data.uploadedImageUrls) {
          setUploadedImageUrls(data.uploadedImageUrls);
        } else if (data.uploadedImageUrl) {
          setUploadedImageUrls([data.uploadedImageUrl]);
        }
        if (data.uploadedEndImageUrl) setUploadedEndImageUrl(data.uploadedEndImageUrl);
        if (data.uploadedVideoUrls) {
          setUploadedVideoUrls(data.uploadedVideoUrls);
        } else if (data.uploadedVideoUrl) {
          setUploadedVideoUrls([data.uploadedVideoUrl]);
        }
        if (data.uploadedAudioUrls) setUploadedAudioUrls(data.uploadedAudioUrls);
        const persistedDrafts =
          data.workflowMediaDrafts && typeof data.workflowMediaDrafts === "object"
            ? migrateVideoWorkflowMediaDrafts(data.workflowMediaDrafts)
            : {};
        if (restoredWorkflowId) {
          const draftKey = getVideoWorkflowDraftKey(
            restoredFamilyId,
            restoredWorkflowId,
          );
          if (!data.selectedWorkflowId || !persistedDrafts[draftKey]) {
            persistedDrafts[draftKey] = legacyVideoMediaToWorkflowDraft(
              restoredModel,
              restoredWorkflowId,
              {
                imageUrls: data.uploadedImageUrls ||
                  (data.uploadedImageUrl ? [data.uploadedImageUrl] : []),
                endImageUrl: data.uploadedEndImageUrl ||
                  (restoredWorkflowId === "keyframes" ? data.uploadedImageUrls?.[1] : null),
                videoUrls: data.uploadedVideoUrls ||
                  (data.uploadedVideoUrl ? [data.uploadedVideoUrl] : []),
                audioUrls: data.uploadedAudioUrls || [],
              },
            );
          }
        }
        setWorkflowMediaDrafts(persistedDrafts);
        // A chat handoff already on this mount replaces the stored draft below.
        const handoffPrompt = typeof initialPrompt === "string" ? initialPrompt.trim() : "";
        if (data.prompt && !handoffPrompt) setPrompt(data.prompt);
        if (data.localHistory) {
          setLocalHistory(stripNonPersistableVideoHistory(data.localHistory));
        }

        // Update control visibility based on restored model/mode
        commonParameterValuesRef.current = {
          ...data.modelParameterValues,
          aspectRatio: data.selectedAr,
          duration: data.selectedDuration,
          resolution: restoredResolution,
          quality: data.selectedQuality,
        };
        applyControlsForModel(
          restoredModelId,
          restoredMode === "i2v",
          restoredMode === "v2v",
        );
      }
    } catch (err) {
      console.warn("Failed to load VideoStudio persistence:", err);
    } finally {
      hasRestored.current = true;
    }
    // Initial routeMode / applySelectedVariant are intentional mount-only captures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyControlsForModel, defaultModel.id]);

  // Declared after the load effect so this setPrompt wins in the same flush.
  // The ref ignores a repeat of the same text (including Strict Mode's second pass).
  const appliedInitialPromptRef = useRef(null);
  useEffect(() => {
    if (typeof initialPrompt !== "string") return;
    const nextPrompt = initialPrompt.trim();
    if (!nextPrompt) return;
    if (appliedInitialPromptRef.current === nextPrompt) return;
    appliedInitialPromptRef.current = nextPrompt;
    setPrompt(nextPrompt);
  }, [initialPrompt]);

  // Keep generation mode aligned with `/studio/video` vs `/studio/video/image-to-video`.
  useEffect(() => {
    if (!hasRestored.current) return;
    if (routeMode !== "i2v" && routeMode !== "t2v") return;
    const current = v2vMode ? "v2v" : imageMode ? "i2v" : "t2v";
    if (current === routeMode) return;
    const family =
      videoModelCatalog.familyById.get(selectionRef.current.selectedFamilyId) ||
      defaultFamily;
    const variant = getFamilyVariant(
      videoModelCatalog,
      family,
      routeMode,
      selectionRef.current.selectedModel,
    );
    if (variant) {
      applyUserSelectedVariant(variant, routeMode, family, null);
    } else {
      setV2vMode(false);
      setImageMode(routeMode === "i2v");
    }
    // Only react to URL changes — mode/v2v are read for comparison, not as triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeMode, applyUserSelectedVariant, defaultFamily]);

  // When the user switches t2v/i2v inside the studio, keep the sidebar URL in sync.
  // Intentionally depends on imageMode/v2vMode only — not routeMode — so a nav click
  // that updates the URL does not immediately bounce back to the previous path.
  useEffect(() => {
    if (!hasRestored.current) return;
    if (routeMode !== "i2v" && routeMode !== "t2v") return;
    if (v2vMode) return;
    const onI2vRoute = routeMode === "i2v";
    if (imageMode === onI2vRoute) return;
    router.push(imageMode ? "/studio/video/image-to-video" : "/studio/video");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageMode, v2vMode, router]);

  // ── Persistence: Save ────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const state = {
          imageMode,
          v2vMode,
          selectedWorkflowId,
          selectedModel,
          selectedFamilyId,
          selectedAr,
          selectedDuration,
          selectedResolution,
          selectedQuality,
          selectedEffect,
          selectedVeoSourceId,
          modelParameterValues,
          uploadedImageUrls,
          uploadedEndImageUrl,
          uploadedVideoUrls,
          uploadedAudioUrls,
          workflowMediaDrafts,
          prompt,
          localHistory: stripNonPersistableVideoHistory(localHistory),
        };
        localStorage.setItem(PERSIST_KEY, JSON.stringify(state));
      } catch (err) {
        console.warn("Failed to save VideoStudio persistence:", err);
      }
    }, 500); // 500ms debounce
    return () => clearTimeout(timer);
  }, [
    imageMode,
    v2vMode,
    selectedWorkflowId,
    selectedModel,
    selectedFamilyId,
    selectedAr,
    selectedDuration,
    selectedResolution,
    selectedQuality,
    selectedEffect,
    selectedVeoSourceId,
    modelParameterValues,
    uploadedImageUrls,
    uploadedEndImageUrl,
    uploadedVideoUrls,
    uploadedAudioUrls,
    workflowMediaDrafts,
    prompt,
    localHistory,
  ]);

  // ── Derived UI values ────────────────────────────────────────────────────

  const resolveMediaTarget = useCallback((mediaType) => {
    const selection = selectionRef.current;
    const family = videoModelCatalog.familyById.get(selection.selectedFamilyId);
    const currentVariant = videoModelCatalog.variantById.get(selection.selectedModel);
    const currentCapabilities = getModelMediaCapabilities(currentVariant?.model);
    if (currentCapabilities[mediaType].maxItems > 0) {
      return {
        family,
        mode: selection.v2vMode ? "v2v" : selection.imageMode ? "i2v" : "t2v",
        variant: currentVariant,
      };
    }

    // Families with explicit workflows never switch endpoints because a file
    // was uploaded. The user chooses the workflow first.
    if (getVideoWorkflowFamily(family?.id)) return null;

    const targetMode = mediaType === "image" ? "i2v" : mediaType === "video" ? "v2v" : null;
    if (!targetMode || !family?.supports[targetMode]) return null;
    const variant = getFamilyVariant(
      videoModelCatalog,
      family,
      targetMode,
      selection.selectedModel,
    );
    return variant ? { family, mode: targetMode, variant } : null;
  }, []);

  const applyReferenceUrls = useCallback(
    (mediaType, urls, target = null, selectionAtStart = null) => {
      const validUrls = urls.filter(Boolean);
      if (validUrls.length === 0) return;
      if (selectionAtStart && !isSameSelection(selectionAtStart, selectionRef.current)) {
        toast.error(copy.errors.modelChangedDuringUpload);
        return;
      }
      const resolvedTarget = target || resolveMediaTarget(mediaType);
      if (!resolvedTarget) {
        const family = videoModelCatalog.familyById.get(selectionRef.current.selectedFamilyId);
        toast.error(copy.errors.modelDoesNotSupportReference.replace('{family}', family.name).replace('{mediaType}', mediaType));
        return;
      }

      const isCurrentVariant =
        resolvedTarget.variant.model.id === selectionRef.current.selectedModel;
      if (!isCurrentVariant) {
        reconcileReferencesForModel(resolvedTarget.variant.model);
        applySelectedVariant(
          resolvedTarget.variant,
          resolvedTarget.mode,
          resolvedTarget.family,
        );
      }

      const activeWorkflowId = selectionRef.current.selectedWorkflowId;
      const workflowConfig = activeWorkflowId
        ? getVideoWorkflowMediaConfig(resolvedTarget.variant.model, activeWorkflowId)
        : null;
      const limit = workflowConfig
        ? mediaType === "image"
          ? workflowConfig.imageLimit
          : mediaType === "video"
            ? workflowConfig.videoLimit
            : workflowConfig.audioLimit
        : getModelMediaCapabilities(resolvedTarget.variant.model)[mediaType].maxItems;
      const setter = mediaType === "image"
        ? setUploadedImageUrls
        : mediaType === "video"
          ? setUploadedVideoUrls
          : setUploadedAudioUrls;
      setter((current) => mergeReferenceUrls(current, validUrls, limit));
    },
    [applySelectedVariant, reconcileReferencesForModel, resolveMediaTarget],
  );

  const handleDrawReference = useCallback(
    (entry) => {
      if (!selectedWorkflowId) {
        applyReferenceUrls("image", [entry?.url]);
        return;
      }
      const slot = workflowMediaSlots.find((item) => {
        return (
          item.mediaType === "image" &&
          item.acceptDrop !== false &&
          getVideoWorkflowSlotRemaining(item, activeWorkflowMediaDraft) > 0
        );
      });
      if (!slot || !workflowMediaDraftKey || !entry?.url) {
        toast.error(copy.errors.sourceDoesNotAcceptImages);
        return;
      }
      setWorkflowMediaDrafts((drafts) => {
        const draft = drafts[workflowMediaDraftKey] || {};
        const activeDraft = projectVideoWorkflowMedia(
          selectedVariant?.model,
          selectedWorkflowId,
          draft,
        );
        return appendVideoWorkflowMedia(
          drafts,
          workflowMediaDraftKey,
          slot,
          [entry.url],
          activeDraft,
        );
      });
    },
    [
      activeWorkflowMediaDraft,
      applyReferenceUrls,
      selectedWorkflowId,
      selectedVariant,
      workflowMediaDraftKey,
      workflowMediaSlots,
    ],
  );

  const uploadFiles = useCallback(
    async (files, { label, maxBytes, setUploading, setProgress }) => {
      const selectedFiles = Array.from(files);
      const tooLarge = selectedFiles.find((file) => file.size > maxBytes);
      if (tooLarge) {
        alert(copy.errors.labelExceedsLimit.replace('{label}', label).replace('{limit}', Math.round(maxBytes / 1024 / 1024)));
        return [];
      }
      setUploading(true);
      setProgress(0);
      try {
        const progress = new Array(selectedFiles.length).fill(0);
        const results = await Promise.allSettled(
          selectedFiles.map((file, index) =>
            uploadFile(apiKey, file, (value) => {
              progress[index] = value;
              setProgress(
                Math.round(progress.reduce((sum, item) => sum + item, 0) / progress.length),
              );
            }),
          ),
        );
        const failures = results.flatMap((result, index) =>
          result.status === "rejected"
            ? [`${selectedFiles[index].name}: ${result.reason?.message || result.reason}`]
            : [],
        );
        if (failures.length > 0) {
          alert(copy.errors.labelUploadFailed
            .replace('{label}', label)
            .replace('{message}', failures.join('\n')));
        }
        return results.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
      } catch (err) {
        console.error(`[VideoStudio] ${label} upload failed:`, err);
        alert(copy.errors.labelUploadFailed.replace('{label}', label).replace('{message}', err.message));
        return [];
      } finally {
        setUploading(false);
        setProgress(0);
      }
    },
    [apiKey, copy.errors.labelExceedsLimit, copy.errors.labelUploadFailed],
  );

  const uploadWorkflowSlotFiles = useCallback(
    async (draftKey, slot, files, context = null) => {
      if (!draftKey || !slot || workflowUploadSlotRef.current) return;
      const selectionAtStart = context?.selection || { ...selectionRef.current };
      const targetModel = videoModelCatalog.variantById.get(
        selectionAtStart.selectedModel,
      )?.model;
      const workflowIdAtStart = selectionAtStart.selectedWorkflowId;
      const draftSession = context?.session ?? workflowDraftSessionRef.current;
      const currentDraft = workflowMediaDraftsRef.current[draftKey] || {};
      const activeDraft = projectVideoWorkflowMedia(
        targetModel,
        workflowIdAtStart,
        currentDraft,
      );
      const remaining = getVideoWorkflowSlotRemaining(slot, activeDraft);
      if (remaining === 0) return;

      const selectedFiles = Array.from(files).slice(0, remaining);
      if (selectedFiles.length === 0) return;
      const uploadMediaType =
        slot.mediaType === "image" ? "image" : slot.mediaType === "video" ? "video" : "audio";
      const maxBytes = getVideoStudioUploadMaxBytes(targetModel, uploadMediaType, {
        v2vMode: selectionAtStart.v2vMode,
      });
      const options = {
        label: slot.label,
        maxBytes,
        setUploading:
          uploadMediaType === "image"
            ? setImageUploading
            : uploadMediaType === "video"
              ? setVideoUploading
              : setAudioUploading,
        setProgress:
          uploadMediaType === "image"
            ? setImageProgress
            : uploadMediaType === "video"
              ? setVideoProgress
              : setAudioProgress,
      };

      const uploadKey = `${draftKey}:${slot.id}`;
      workflowUploadSlotRef.current = uploadKey;
      setWorkflowUploadSlotId(uploadKey);
      try {
        const urls = await uploadFiles(selectedFiles, options);
        if (
          urls.length > 0 &&
          draftSession === workflowDraftSessionRef.current
        ) {
          const appendUploads = (drafts) => appendVideoWorkflowMedia(
            drafts, draftKey, slot, urls,
            projectVideoWorkflowMedia(targetModel, workflowIdAtStart, drafts[draftKey] || {}),
          );
          // Keep upload capacity current without overwriting queued draft edits.
          workflowMediaDraftsRef.current = appendUploads(workflowMediaDraftsRef.current);
          setWorkflowMediaDrafts(appendUploads);
        }
      } finally {
        workflowUploadSlotRef.current = null;
        setWorkflowUploadSlotId(null);
      }
    },
    [uploadFiles],
  );

  const uploadDroppedWorkflowFiles = useCallback(
    async (files) => {
      if (!workflowMediaDraftKey) return;
      const dropSession = workflowDraftSessionRef.current;
      const dropSelection = { ...selectionRef.current };
      const dropModel = videoModelCatalog.variantById.get(
        dropSelection.selectedModel,
      )?.model;
      const remainingFiles = Array.from(files);
      for (const slot of workflowMediaSlots) {
        if (dropSession !== workflowDraftSessionRef.current) break;
        if (slot.acceptDrop === false) continue;
        const matching = remainingFiles.filter((file) =>
          file.type.startsWith(`${slot.mediaType}/`),
        );
        if (matching.length === 0) continue;
        const currentDraft = workflowMediaDraftsRef.current[workflowMediaDraftKey] || {};
        const activeDraft = projectVideoWorkflowMedia(
          dropModel,
          dropSelection.selectedWorkflowId,
          currentDraft,
        );
        const capacity = getVideoWorkflowSlotRemaining(slot, activeDraft);
        if (capacity === 0) continue;
        const batch = matching.slice(0, capacity);
        await uploadWorkflowSlotFiles(workflowMediaDraftKey, slot, batch, {
          selection: dropSelection,
          session: dropSession,
        });
        if (dropSession !== workflowDraftSessionRef.current) break;
        for (const file of batch) {
          const index = remainingFiles.indexOf(file);
          if (index >= 0) remainingFiles.splice(index, 1);
        }
      }
    },
    [uploadWorkflowSlotFiles, workflowMediaDraftKey, workflowMediaSlots],
  );

  const removeWorkflowMedia = useCallback((slotId, index) => {
    if (!workflowMediaDraftKey) return;
    setWorkflowMediaDrafts((drafts) =>
      removeVideoWorkflowMedia(
        drafts,
        workflowMediaDraftKey,
        slotId,
        index,
      ),
    );
  }, [workflowMediaDraftKey]);

  const uploadReferences = useCallback(
    async (mediaType, files) => {
      const selectionAtStart = { ...selectionRef.current };
      const target = resolveMediaTarget(mediaType);
      if (!target) {
        const family = videoModelCatalog.familyById.get(selectionRef.current.selectedFamilyId);
        toast.error(`${family.name} does not support ${mediaType} references.`);
        return;
      }
      const capability = getModelMediaCapabilities(target.variant.model)[mediaType];
      const workflowConfig = selectionAtStart.selectedWorkflowId
        ? getVideoWorkflowMediaConfig(
            target.variant.model,
            selectionAtStart.selectedWorkflowId,
          )
        : null;
      const currentUrls = mediaType === "image"
        ? mediaRef.current.imageUrls
        : mediaType === "video"
          ? mediaRef.current.videoUrls
          : mediaRef.current.audioUrls;
      const configuredLimit = workflowConfig
        ? mediaType === "image"
          ? workflowConfig.imageLimit
          : mediaType === "video"
            ? workflowConfig.videoLimit
            : workflowConfig.audioLimit
        : capability.maxItems;
      const mainLimit =
        mediaType === "image" &&
        (capability.separateLastItem || workflowConfig?.separateEndImage)
          ? Math.min(configuredLimit, 1)
          : configuredLimit;
      const remaining = Math.max(mainLimit - currentUrls.length, 0);
      if (remaining === 0) return;

      const maxBytes = getVideoStudioUploadMaxBytes(target.variant.model, mediaType, {
        v2vMode: selectionAtStart.v2vMode,
      });
      const options =
        mediaType === "image"
          ? { label: copy.media.image, maxBytes, setUploading: setImageUploading, setProgress: setImageProgress }
          : mediaType === "video"
            ? { label: copy.media.video, maxBytes, setUploading: setVideoUploading, setProgress: setVideoProgress }
            : { label: copy.media.audio, maxBytes, setUploading: setAudioUploading, setProgress: setAudioProgress };
      const urls = await uploadFiles(Array.from(files).slice(0, remaining), options);
      applyReferenceUrls(mediaType, urls, target, selectionAtStart);
    },
    [applyReferenceUrls, resolveMediaTarget, uploadFiles],
  );

  // ── Handle Dropped Files ────────────────────────────────────────────────
  useEffect(() => {
    if (droppedFiles && droppedFiles.length > 0) {
      if (selectedWorkflowId) {
        if (workflowUploadSlotRef.current) {
          toast.error(copy.errors.waitForCurrentUpload);
          onFilesHandled?.();
          return;
        }
        void uploadDroppedWorkflowFiles(droppedFiles);
        onFilesHandled?.();
        return;
      }
      const imageFiles = droppedFiles.filter(f => f.type.startsWith('image/'));
      const videoFiles = droppedFiles.filter(f => f.type.startsWith('video/'));
      const audioFiles = droppedFiles.filter(f => f.type.startsWith('audio/'));
      
      if (videoFiles.length > 0) {
        uploadReferences("video", videoFiles);
      } else if (imageFiles.length > 0) {
        uploadReferences("image", imageFiles);
      } else if (audioFiles.length > 0) {
        uploadReferences("audio", audioFiles);
      }
      onFilesHandled?.();
    }
  }, [
    droppedFiles,
    onFilesHandled,
    selectedWorkflowId,
    uploadDroppedWorkflowFiles,
    uploadReferences,
  ]);

  // Initialise controls for default model on mount
  useEffect(() => {
    if (hasRestored.current) return;
    applyControlsForModel(defaultModel.id, routeMode === "i2v", false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── close dropdown on outside click ─────────────────────────────────────
  useEffect(() => {
    if (!openDropdown) return;
    const handler = (e) => {
      const target = e.target;
      if (target instanceof Node && dropdownRef.current?.contains(target)) {
        return;
      }
      setOpenDropdown(null);
    };
    const timeout = window.setTimeout(() => {
      document.addEventListener("mousedown", handler);
    }, 0);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("mousedown", handler);
    };
  }, [openDropdown]);

  const handlePromptInput = (e) => {
    setPrompt(e.target.value);
  };

  // ── image upload ─────────────────────────────────────────────────────────
  const handleImageFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    try {
      await uploadReferences("image", files);
    } finally {
      if (imageFileInputRef.current) imageFileInputRef.current.value = "";
    }
  };

  const removeImageAtIndex = (idx) => {
    const nextUrls = uploadedImageUrls.filter((_, i) => i !== idx);
    setUploadedImageUrls(nextUrls);
    if (nextUrls.length === 0) {
      if (workflowFamily) return;
      if (isMotionControlSelection(selectedModel, v2vMode)) return;
      if (currentFamilyMode === "t2v" && currentModelCapabilities.image.maxItems > 0) return;
      const family = videoModelCatalog.familyById.get(selectedFamilyId);
      const target = getFamilyVariant(videoModelCatalog, family, "t2v", selectedModel);
      if (target) applyUserSelectedVariant(target, "t2v", family);
    }
  };

  // ── end-frame upload (FLF i2v models) ──────────────────────────────────────
  const handleEndImageFileChange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      alert(copy.errors.imageExceeds10MB);
      return;
    }
    setEndImageUploading(true);
    setEndImageProgress(0);
    const selectionAtStart = { ...selectionRef.current };
    try {
      const url = await uploadFile(apiKey, file, (pct) => {
        setEndImageProgress(pct);
      });
      const latestModel = videoModelCatalog.variantById.get(
        selectionRef.current.selectedModel,
      )?.model;
      if (
        isSameSelection(selectionAtStart, selectionRef.current) &&
        (selectionRef.current.selectedWorkflowId === "keyframes" ||
          getModelMediaCapabilities(latestModel).image.separateLastItem)
      ) {
        setUploadedEndImageUrl(url);
      }
    } catch (err) {
      alert(`End frame upload failed: ${err.message}`);
    } finally {
      setEndImageUploading(false);
      setEndImageProgress(0);
      if (endImageFileInputRef.current) endImageFileInputRef.current.value = "";
    }
  };

  const clearEndImage = () => setUploadedEndImageUrl(null);

  // ── video upload ─────────────────────────────────────────────────────────
  const handleVideoFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    try {
      await uploadReferences("video", files);
    } finally {
      if (videoFileInputRef.current) videoFileInputRef.current.value = "";
    }
  };

  const removeVideoAtIndex = (index) => {
    const nextUrls = uploadedVideoUrls.filter((_, itemIndex) => itemIndex !== index);
    setUploadedVideoUrls(nextUrls);
    if (workflowFamily) return;
    if (nextUrls.length > 0 || currentFamilyMode !== "v2v") return;
    const family = videoModelCatalog.familyById.get(selectedFamilyId);
    const target = getFamilyVariant(videoModelCatalog, family, "t2v", selectedModel);
    if (target) applyUserSelectedVariant(target, "t2v", family);
  };

  const handleAudioFileChange = async (e) => {
    const files = Array.from(e.target.files);
    if (files.length === 0) return;
    try {
      await uploadReferences("audio", files);
    } finally {
      if (audioFileInputRef.current) audioFileInputRef.current.value = "";
    }
  };

  const removeAudioAtIndex = (index) => {
    setUploadedAudioUrls((urls) => urls.filter((_, itemIndex) => itemIndex !== index));
  };

  const handleGroupedSelection = useCallback((plan, family, workflowId) => {
    if (!plan) {
      toast.error(groupCopy.incompatible);
      return;
    }
    const { selection, adjustments } = plan;
    const target = videoModelCatalog.variantById.get(selection.modelId);
    if (selection.resolution !== undefined) {
      commonParameterValuesRef.current = { ...commonParameterValuesRef.current, resolution: selection.resolution };
    }
    applyUserSelectedVariant(target, target.mode, family, workflowId);
    if (selection.resolution !== undefined) setSelectedResolution(selection.resolution);
    if (adjustments.length) {
      toast(describeSelectionAdjustments(adjustments));
    }
  }, [applyUserSelectedVariant, describeSelectionAdjustments, groupCopy]);

  // ── model selection from dropdown ─────────────────────────────────────────
  const handleModelSelect = useCallback(
    (pickerEntry, category = "all") => {
      const { family, variantsByMode, defaultVariant } = pickerEntry;
      if (pickerEntry.groupedVideo) {
        // Reopening the model picker must not reset a configured version.
        if (family.id === selectedFamilyId &&
            (category === "all" || (category === currentFamilyMode &&
              (category !== "t2v" || !selectedWorkflowId))) &&
            pickerEntry.variantIds.has(selectedModel)) return;
        const candidate = category !== "all"
          ? variantsByMode[category]
          : variantsByMode[currentFamilyMode] || defaultVariant;
        if (!candidate) return;
        if (apiProviderId === "vercel-ai-gateway") {
          const gatewayVariant = resolveVideoVariantForApiProvider(
            videoModelCatalog,
            candidate.model.id,
            apiProviderId,
            candidate.mode,
          );
          if (gatewayVariant) {
            const gatewayFamily = videoModelCatalog.familyByVariantId.get(
              gatewayVariant.model.id,
            );
            if (gatewayFamily) {
              applyUserSelectedVariant(gatewayVariant, gatewayVariant.mode, gatewayFamily);
              return;
            }
          }
          toast.error(groupCopy.incompatible);
          return;
        }
        const targetFamily = getVideoWorkflowFamily(family.id);
        const workflowId = category === "all" && selectedWorkflowId &&
          targetFamily?.workflowById.has(selectedWorkflowId)
          ? selectedWorkflowId
          : inferVideoWorkflowId(family.id, candidate.model.id);
        const remembered = workflowVariantPreferencesRef.current.get(
          workflowContextKey(family.id, workflowId),
        );
        const plan = getSelectionPlan({
          familyId: family.id,
          workflowId,
          currentModelId: family.id === selectedFamilyId ? selectedModel : remembered,
          nativeResolution: family.id === selectedFamilyId ? selectedResolution : undefined,
        });
        handleGroupedSelection(plan, family, workflowId);
        return;
      }
      const target = category !== "all"
        ? category === "v2v" && getVeoToolConfiguration(defaultVariant.model.id)
          ? defaultVariant : variantsByMode[category]
        : variantsByMode[currentFamilyMode] || defaultVariant;
      if (!target) return;

      const targetWorkflowFamily = getVideoWorkflowFamily(family.id);
      if (targetWorkflowFamily) {
        const workflowId = targetWorkflowFamily.base.variantIds.has(target.model.id) ||
          targetWorkflowFamily.unmanagedVariantIds.has(target.model.id)
          ? null
          : inferVideoWorkflowId(family.id, target.model.id, {
              preferredWorkflowId: family.id === selectedFamilyId
                ? selectedWorkflowId
                : null,
            });
        applyUserSelectedVariant(target, target.mode, family, workflowId);
        return;
      }

      applyUserSelectedVariant(target, target.mode, family);
    },
    [
      applyUserSelectedVariant,
      handleGroupedSelection,
      getSelectionPlan,
      currentFamilyMode,
      selectedFamilyId,
      selectedWorkflowId,
      selectedModel,
      selectedResolution,
    ],
  );

  const handleWorkflowSelect = useCallback((workflowId) => {
    if (getGroupedVideoConfiguration(selectedModel)) {
      handleGroupedSelection(getSelectionPlan({ workflowId }), selectedFamily, workflowId);
      return;
    }
    const preferred = workflowVariantPreferencesRef.current.get(
      workflowContextKey(selectedFamilyId, workflowId),
    );
    const target = resolveVideoWorkflowVariant(
      selectedFamilyId,
      workflowId,
      selectedModel,
      preferred,
    );
    if (target) {
      applyUserSelectedVariant(target, target.mode, selectedFamily, workflowId);
    }
  }, [applyUserSelectedVariant, selectedFamily, selectedFamilyId, selectedModel, getSelectionPlan, handleGroupedSelection]);

  const clearWorkflow = useCallback(() => {
    if (getGroupedVideoConfiguration(selectedModel)) {
      handleGroupedSelection(getSelectionPlan({ workflowId: null }), selectedFamily, null);
      return;
    }
    const preferred = workflowVariantPreferencesRef.current.get(
      workflowContextKey(selectedFamilyId, null),
    );
    const target = resolveVideoBaseVariant(
      selectedFamilyId,
      selectedModel,
      preferred,
    );
    if (target) applyUserSelectedVariant(target, target.mode, selectedFamily, null);
  }, [applyUserSelectedVariant, selectedFamily, selectedFamilyId, selectedModel, getSelectionPlan, handleGroupedSelection]);

  const handleGroupedOptionChange = useCallback((key, value) => {
    handleGroupedSelection(getSelectionPlan({ changes: { [key]: value } }), selectedFamily, selectedWorkflowId);
  }, [selectedFamily, selectedWorkflowId, getSelectionPlan, handleGroupedSelection]);

  const handleGroupedResolutionChange = useCallback((option) => {
    if (option.disabled) return;
    const adjustments = getGroupedVideoSelectionAdjustments({
      currentModelId: selectedModel,
      currentWorkflowId: selectedWorkflowId,
      media: activeWorkflowMediaDraft,
      nativeResolution: selectedResolution,
      commonValues: commonParameterValuesRef.current,
      selection: option,
      changes: { resolution: option.value },
    });
    handleGroupedSelection({ selection: option, adjustments }, selectedFamily, selectedWorkflowId);
    setOpenDropdown(null);
  }, [handleGroupedSelection, selectedFamily, selectedWorkflowId, selectedModel, selectedResolution, activeWorkflowMediaDraft]);

  // ── add to local history ──────────────────────────────────────────────────
  const addToLocalHistory = useCallback((entry) => {
    setLocalHistory((prev) => [entry, ...prev].slice(0, 30));
    setActiveHistoryIdx(0);
  }, []);

  const enrichHistoryEntry = useCallback(
    (entry, res, estimate) => ({
      ...entry,
      meta: buildGenerationMetadata(res, {
        provider: apiProviderId,
        model: entry.model,
        gatewayModel: res.gatewayModel || res.metadata?.gatewayModel || null,
        estimatedCost: estimate?.cost ?? null,
        estimatedCurrency: estimate?.currency ?? null,
      }),
    }),
    [apiProviderId],
  );

  const tryEstimateCost = useCallback(
    async (params, modelKind) =>
      fetchVideoGenerationCostEstimate({
        apiProviderId,
        apiKey,
        modelKind,
        params,
      }),
    [apiKey, apiProviderId],
  );

  // ── show result in canvas ─────────────────────────────────────────────────
  const showVideoInCanvas = useCallback((url, model) => {
    setCanvasUrl(url);
    setCanvasModel(model);
    setShowCanvas(true);
  }, []);

  // ── generate ──────────────────────────────────────────────────────────────
  const handleGenerate = useCallback(async () => {
    if (mediaUploading || workflowUploadSlotRef.current) {
      toast.error(copy.errors.waitForCurrentUpload);
      return;
    }
    const currentModel = getCurrentModel();
    const grouped = getGroupedVideoConfiguration(selectedModel);
    const activeParameterValues = createModelParameterValues(currentModel, modelParameterValues);
    const generationParameterValues = grouped && currentModel.inputs?.omni_reference_task_type
      ? { ...activeParameterValues, omni_reference_task_type: "auto" }
      : activeParameterValues;
    const commonParams = grouped
      ? buildVideoCommonPayload(currentModel, {
          ...generationParameterValues,
          aspectRatio: selectedAr, duration: selectedDuration,
          resolution: selectedResolution, quality: selectedQuality,
        })
      : {};
    const groupedHistorySettings = grouped ? {
      ...currentModel.fixedParameters,
      ...commonParams,
      workflowId: selectedWorkflowId,
      modelParameterValues: { ...generationParameterValues },
    } : {};
    const isExtendMode = currentModel?.requiresRequestId;
    const useV2VPath = useV2VGeneration;
    const capabilities = getModelMediaCapabilities(currentModel);
    const requestSource = selectedVeoTool ? selectedVeoSource : generationSources[selectedFamily.id];
    const trimmedPrompt = promptDisabled ? "" : prompt.trim();
    const workflowMedia = selectedWorkflowId
      ? activeWorkflowMediaDraft || {}
      : {
          imageUrls: uploadedImageUrls,
          endImageUrl: uploadedEndImageUrl,
          videoUrls: uploadedVideoUrls,
          audioUrls: uploadedAudioUrls,
        };

    if (!selectedWorkflowId && uploadedVideoUrls.length > 0 && capabilities.video.maxItems === 0) {
      alert(`${selectedFamily.name} does not support video references.`);
      return;
    }
    if (!selectedWorkflowId && uploadedImageUrls.length > 0 && capabilities.image.maxItems === 0) {
      alert(`${selectedFamily.name} does not support image references.`);
      return;
    }
    if (!selectedWorkflowId && uploadedAudioUrls.length > 0 && capabilities.audio.maxItems === 0) {
      alert(`${selectedFamily.name} does not support audio references.`);
      return;
    }
    if ((currentModel?.promptRequired || veoContinuation?.promptRequired) && !trimmedPrompt) {
      alert(copy.errors.noPromptForModel);
      return;
    }

    if (selectedWorkflowId) {
      const validation = validateVideoWorkflowMedia(
        selectedWorkflowId,
        workflowMedia,
        currentModel,
      );
      if (!validation.valid) {
        alert(validation.message);
        return;
      }
    } else if (useV2VPath) {
      if (!uploadedVideoUrl) {
        alert(copy.errors.uploadVideoFirst);
        return;
      }
      if (currentModel?.imageField && !currentModel?.imageOptional && !uploadedImageUrl) {
        alert(copy.errors.uploadReferenceImageForMotion);
        return;
      }
    } else if (isExtendMode) {
      if (!requestSource?.requestId || (selectedFamily.id === "seedance-2" && !isContinuationSourceModel(currentModel, requestSource.modelId))) {
        alert(copy.errors.noContinuationSource.replace("{family}", selectedFamily.name));
        return;
      }
    } else if (imageMode) {
      const requiresImage =
        currentModel?.imageField && !currentModel?.imageOptional;
      if (requiresImage && uploadedImageUrls.length === 0) {
        alert(copy.errors.uploadAtLeastOneReferenceImage);
        return;
      }
    } else {
      if (!trimmedPrompt) {
        alert(copy.errors.enterPromptToGenerate);
        return;
      }
    }

    const jobId = `vj-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const pendingEntry = {
      id: jobId,
      url: null,
      status: VIDEO_JOB_STATUS.QUEUED,
      prompt: trimmedPrompt,
      model: selectedModel,
      ...groupedHistorySettings,
      ...(!grouped && !selectedVeoTool
        ? {
            aspect_ratio: selectedAr,
            duration: selectedDuration,
            resolution: selectedResolution,
          }
        : {}),
      timestamp: new Date().toISOString(),
    };
    setLocalHistory((prev) => [pendingEntry, ...prev].slice(0, 30));
    if (!promptDisabled) {
      setPrompt("");
    }
    setGenerateError(null);

    enqueueVideoGeneration(jobId, async () => {
      onGenerationStart?.();

      try {
      let res;
      const referenceParams = selectedWorkflowId
        ? buildVideoWorkflowMediaParams(
            currentModel,
            selectedWorkflowId,
            workflowMedia,
          )
        : buildReferenceParams(currentModel, workflowMedia);

      if (useV2VPath) {
        // V2V: dedicated processV2V handles single-input tools (e.g. watermark
        // remover) and motion-control models (which take video + image + prompt)
        const sourceVideoUrl =
          referenceParams.video_url ??
          uploadedVideoUrl ??
          workflowMedia.videoUrls?.[0] ??
          null;
        const v2vParams = {
          model: selectedModel,
          ...buildSupplementalInputPayload(currentModel, generationParameterValues),
          ...commonParams,
          ...referenceParams,
          ...(sourceVideoUrl ? { video_url: sourceVideoUrl } : {}),
        };
        if (currentModel?.hasPrompt && trimmedPrompt) {
          v2vParams.prompt = trimmedPrompt;
        }
        const estimate = await tryEstimateCost(v2vParams, "v2v");
        res = await processV2V(apiKey, v2vParams);
        if (!res?.url) throw new Error(copy.errors.noVideoUrlReturned);

        const genId = res.request_id || res.id || Date.now().toString();
        const entry = enrichHistoryEntry(
          {
            id: genId,
            url: res.url,
            prompt: currentModel?.hasPrompt ? trimmedPrompt : "",
            model: selectedModel,
            ...groupedHistorySettings,
            timestamp: new Date().toISOString(),
            status: VIDEO_JOB_STATUS.SUCCEEDED,
          },
          res,
          estimate,
        );
        patchLocalHistoryEntry(jobId, entry);
        showVideoInCanvas(res.url, selectedModel);
        if (onGenerationComplete)
          onGenerationComplete({
            url: res.url,
            model: selectedModel,
            prompt: currentModel?.hasPrompt ? trimmedPrompt : "",
            type: "video",
            meta: entry.meta,
          });
      } else if (imageMode) {
        const i2vParams = {
          model: selectedModel,
          ...buildSupplementalInputPayload(currentModel, generationParameterValues),
          ...commonParams,
          ...referenceParams,
        };
        if (trimmedPrompt) i2vParams.prompt = trimmedPrompt;
        const aspectRatios = getAspectRatiosForI2VModel(selectedModel);
        if (!grouped && aspectRatios.length > 0) i2vParams.aspect_ratio = selectedAr;
        const durations = getDurationsForI2VModel(selectedModel);
        if (!grouped && durations.length > 0) i2vParams.duration = selectedDuration;
        const resolutions = getResolutionsForI2VModel(selectedModel);
        if (!grouped && resolutions.length > 0) i2vParams.resolution = selectedResolution;
        if (!grouped && selectedQuality) i2vParams.quality = selectedQuality;
        if (showEffect && selectedEffect) i2vParams.name = selectedEffect;

        const estimate = await tryEstimateCost(i2vParams, "i2v");
        res = await generateI2V(apiKey, i2vParams);
        if (!res?.url) throw new Error(copy.errors.noVideoUrlReturned);

        const genId = res.request_id || res.id || Date.now().toString();
        setGenerationSources((sources) =>
          recordGenerationSource(sources, selectedFamily.id, genId, selectedModel),
        );
        const entry = enrichHistoryEntry(
          {
            id: genId,
            url: res.url,
            prompt: trimmedPrompt,
            model: selectedModel,
            ...(!grouped ? {
              ...(aspectRatios.length > 0 ? { aspect_ratio: selectedAr } : {}),
              duration: selectedDuration,
            } : {}),
            ...groupedHistorySettings,
            timestamp: new Date().toISOString(),
            status: VIDEO_JOB_STATUS.SUCCEEDED,
          },
          res,
          estimate,
        );
        patchLocalHistoryEntry(jobId, entry);
        showVideoInCanvas(res.url, selectedModel);
        if (onGenerationComplete)
          onGenerationComplete({
            url: res.url,
            model: selectedModel,
            prompt: trimmedPrompt,
            type: "video",
            meta: entry.meta,
          });
      } else {
        // T2V (including extend mode)
        const params = {
          model: selectedModel,
          ...buildSupplementalInputPayload(currentModel, generationParameterValues),
          ...commonParams,
          ...referenceParams,
        };
        if (trimmedPrompt) params.prompt = trimmedPrompt;

        if (isExtendMode) {
          params.request_id = requestSource.requestId;
        } else if (!grouped) {
          params.aspect_ratio = selectedAr;
        }

        const durations = getDurationsForModel(selectedModel);
        if (!grouped && durations.length > 0) params.duration = selectedDuration;
        const resolutions = getResolutionsForVideoModel(selectedModel);
        if (!grouped && resolutions.length > 0) params.resolution = selectedResolution;
        if (!grouped && !selectedVeoTool && selectedQuality) params.quality = selectedQuality;

        const estimate = await tryEstimateCost(params, "t2v");
        res = await generateVideo(apiKey, params);
        if (!res?.url) throw new Error(copy.errors.noVideoUrlReturned);

        const genId = res.request_id || res.id || Date.now().toString();
        setGenerationSources((sources) =>
          recordGenerationSource(sources, selectedFamily.id, genId, selectedModel),
        );
        const entry = enrichHistoryEntry(
          {
            id: genId,
            url: res.url,
            prompt: trimmedPrompt,
            model: selectedModel,
            ...(!grouped && !selectedVeoTool ? {
              aspect_ratio: selectedAr,
              duration: selectedDuration,
            } : {}),
            ...groupedHistorySettings,
            timestamp: new Date().toISOString(),
            status: VIDEO_JOB_STATUS.SUCCEEDED,
          },
          res,
          estimate,
        );
        patchLocalHistoryEntry(jobId, entry);
        showVideoInCanvas(res.url, selectedModel);
        if (onGenerationComplete)
          onGenerationComplete({
            url: res.url,
            model: selectedModel,
            prompt: trimmedPrompt,
            type: "video",
            meta: entry.meta,
          });
      }
      } catch (e) {
        console.error("[VideoStudio]", e);
        const errMsg = formatErrorMessage(e, copy.errors.videoGenerationFailed);
        patchLocalHistoryEntry(jobId, {
          status: VIDEO_JOB_STATUS.FAILED,
          error: errMsg,
        });
        if (onGenerationError) onGenerationError(errMsg);
        else toast.error(errMsg);
      } finally {
        onGenerationEnd?.();
      }
    });
  }, [
    apiKey,
    copy,
    prompt,
    promptDisabled,
    v2vMode,
    useV2VGeneration,
    imageMode,
    selectedWorkflowId,
    selectedModel,
    selectedFamily,
    selectedAr,
    selectedDuration,
    selectedResolution,
    selectedQuality,
    selectedEffect,
    modelParameterValues,
    showEffect,
    uploadedImageUrls,
    uploadedEndImageUrl,
    uploadedVideoUrls,
    uploadedAudioUrls,
    activeWorkflowMediaDraft,
    generationSources,
    selectedVeoTool,
    selectedVeoSource,
    veoContinuation,
    mediaUploading,
    getCurrentModel,
    enrichHistoryEntry,
    enqueueVideoGeneration,
    patchLocalHistoryEntry,
    tryEstimateCost,
    showVideoInCanvas,
    onGenerationComplete,
    onGenerationEnd,
    onGenerationError,
    onGenerationStart,
  ]);

  const firedAutoGenerateTokenRef = useRef(null);
  useEffect(() => {
    if (!autoGenerateToken) return;
    if (firedAutoGenerateTokenRef.current === autoGenerateToken) return;
    const trimmedInitial = typeof initialPrompt === "string" ? initialPrompt.trim() : "";
    if (!trimmedInitial || prompt.trim() !== trimmedInitial) return;
    // Same early returns as handleGenerate. A text handoff must not alert when the
    // current mode still needs media, a workflow, or a continuation source.
    if (mediaUploading || workflowUploadSlotRef.current) return;
    const currentModel = getCurrentModel();
    const trimmedPrompt = promptDisabled ? "" : prompt.trim();
    if (!trimmedPrompt) return;
    const capabilities = getModelMediaCapabilities(currentModel);
    if (!selectedWorkflowId && uploadedVideoUrls.length > 0 && capabilities.video.maxItems === 0) return;
    if (!selectedWorkflowId && uploadedImageUrls.length > 0 && capabilities.image.maxItems === 0) return;
    if (!selectedWorkflowId && uploadedAudioUrls.length > 0 && capabilities.audio.maxItems === 0) return;
    if ((currentModel?.promptRequired || veoContinuation?.promptRequired) && !trimmedPrompt) return;
    if (selectedWorkflowId) {
      const validation = validateVideoWorkflowMedia(
        selectedWorkflowId,
        activeWorkflowMediaDraft || {},
        currentModel,
      );
      if (!validation.valid) return;
    } else if (useV2VGeneration) {
      if (!uploadedVideoUrl) return;
      if (currentModel?.imageField && !currentModel?.imageOptional && !uploadedImageUrl) return;
    } else if (currentModel?.requiresRequestId) {
      const requestSource = selectedVeoTool ? selectedVeoSource : generationSources[selectedFamily.id];
      if (
        !requestSource?.requestId ||
        (selectedFamily.id === "seedance-2" &&
          !isContinuationSourceModel(currentModel, requestSource.modelId))
      ) {
        return;
      }
    } else if (imageMode) {
      const requiresImage = currentModel?.imageField && !currentModel?.imageOptional;
      if (requiresImage && uploadedImageUrls.length === 0) return;
    }
    firedAutoGenerateTokenRef.current = autoGenerateToken;
    void handleGenerate();
  }, [
    activeWorkflowMediaDraft,
    autoGenerateToken,
    generationSources,
    getCurrentModel,
    handleGenerate,
    imageMode,
    initialPrompt,
    mediaUploading,
    prompt,
    promptDisabled,
    selectedFamily,
    selectedVeoSource,
    selectedVeoTool,
    selectedWorkflowId,
    uploadedAudioUrls,
    uploadedImageUrl,
    uploadedImageUrls,
    uploadedVideoUrl,
    uploadedVideoUrls,
    useV2VGeneration,
    veoContinuation,
  ]);

  // ── reset to prompt bar ───────────────────────────────────────────────────
  const resetToPromptBar = useCallback(() => {
    setShowCanvas(false);
  }, []);

  const handleNewPrompt = useCallback(() => {
    resetToPromptBar();
    setPrompt("");
    setUploadedImageUrls([]);
    setUploadedEndImageUrl(null);
    setUploadedVideoUrls([]);
    setUploadedAudioUrls([]);
    workflowDraftSessionRef.current += 1;
    setWorkflowMediaDrafts({});
    const first = t2vModels[0];
    const family = videoModelCatalog.familyByVariantId.get(first.id);
    const variant = videoModelCatalog.variantById.get(first.id);
    applyUserSelectedVariant(variant, "t2v", family);
    setTimeout(() => textareaRef.current?.focus(), 50);
  }, [applyUserSelectedVariant, resetToPromptBar]);

  const handleExtend = useCallback((requestId, sourceModelId) => {
    if (!requestId) return;
    resetToPromptBar();
    setPrompt("");
    setUploadedImageUrls([]);
    setUploadedEndImageUrl(null);
    setUploadedVideoUrls([]);
    setUploadedAudioUrls([]);
    const family = videoModelCatalog.familyById.get("seedance-2");
    const target = videoModelCatalog.variantById.get("seedance-2-extend");
    setGenerationSources((sources) =>
      recordGenerationSource(sources, family.id, requestId, sourceModelId),
    );
    applyUserSelectedVariant(target, "t2v", family);
    setTimeout(() => textareaRef.current?.focus(), 50);
  }, [applyUserSelectedVariant, resetToPromptBar]);

  const resolveEditVideoWorkflowSelection = useCallback(() => {
    for (const workflowFamily of videoWorkflowCatalog.familyById.values()) {
      const workflow = workflowFamily.workflowById.get("edit_video");
      if (!workflow?.variants?.length) continue;
      const family = workflowFamily.family;
      const seedVariant = workflow.variants[0];
      const variant =
        resolveVideoWorkflowVariant(family.id, "edit_video", seedVariant.model.id) ||
        seedVariant;
      return { family, workflowId: "edit_video", variant };
    }
    return null;
  }, []);

  const beginEditVideoFromEntry = useCallback(
    (entry) => {
      if (!entry?.url) return;
      setOutputPreview(null);
      resetToPromptBar();
      setPrompt("");
      setUploadedImageUrls([]);
      setUploadedEndImageUrl(null);
      setUploadedVideoUrls([]);
      setUploadedAudioUrls([]);

      const editSelection = resolveEditVideoWorkflowSelection();
      if (!editSelection) {
        applyReferenceUrls("video", [entry.url]);
        setTimeout(() => textareaRef.current?.focus(), 50);
        return;
      }

      const { family, workflowId, variant } = editSelection;
      applyUserSelectedVariant(variant, variant.mode, family, workflowId);

      const draftKey = getVideoWorkflowDraftKey(family.id, workflowId);
      const slots = getVideoWorkflowMediaSlots(variant.model, workflowId);
      const videoSlot = slots.find((slot) => slot.mediaType === "video");
      if (videoSlot && draftKey) {
        setWorkflowMediaDrafts((drafts) => {
          const activeDraft = projectVideoWorkflowMedia(
            variant.model,
            workflowId,
            drafts[draftKey] || {},
          );
          return appendVideoWorkflowMedia(
            drafts,
            draftKey,
            videoSlot,
            [entry.url],
            activeDraft,
          );
        });
      } else {
        setUploadedVideoUrls([entry.url]);
      }

      setTimeout(() => textareaRef.current?.focus(), 50);
    },
    [
      applyReferenceUrls,
      applyUserSelectedVariant,
      resetToPromptBar,
      resolveEditVideoWorkflowSelection,
    ],
  );

  const openOutputPreview = useCallback((entry) => {
    if (!entry?.url) return;
    setOutputPreview({
      url: entry.url,
      prompt: entry.prompt || "",
      entry,
    });
  }, []);

  // ── derived UI values ────────────────────────────────────────────────────
  const currentModelObj = selectedVariant?.model;
  const isExtendMode = currentModelObj?.requiresRequestId;
  const continuationSource = generationSources[selectedFamily.id];
  const hasContinuationSource = continuationSource?.requestId &&
    (!selectedTool || isContinuationSourceModel(currentModelObj, continuationSource.modelId));
  const isMotionControlModel = isMotionControlSelection(selectedModel, v2vMode);
  const workflowMediaConfig = selectedWorkflowId
    ? getVideoWorkflowMediaConfig(currentModelObj, selectedWorkflowId)
    : null;
  const canUploadImageReference = workflowMediaConfig
    ? workflowMediaConfig.imageLimit > 0
    : workflowFamily
      ? currentModelCapabilities.image.maxItems > 0
    : currentModelCapabilities.image.maxItems > 0 ||
      (!v2vMode && selectedFamily.supports.i2v);
  const imageTargetVariant = workflowFamily
    ? selectedVariant
    : currentModelCapabilities.image.maxItems > 0
      ? selectedVariant
      : getFamilyVariant(videoModelCatalog, selectedFamily, "i2v", selectedModel);
  const imageUploadCapability = getModelMediaCapabilities(imageTargetVariant?.model).image;
  const imageUploadLimit = workflowMediaConfig
    ? workflowMediaConfig.imageLimit
    : imageUploadCapability.separateLastItem
      ? 1
      : imageUploadCapability.maxItems;
  const videoTargetVariant = workflowFamily
    ? selectedVariant
    : currentModelCapabilities.video.maxItems > 0
      ? selectedVariant
      : getFamilyVariant(videoModelCatalog, selectedFamily, "v2v", selectedModel);
  const videoUploadLimit = workflowMediaConfig
    ? workflowMediaConfig.videoLimit
    : getModelMediaCapabilities(videoTargetVariant?.model).video.maxItems;
  const audioUploadLimit = workflowMediaConfig
    ? workflowMediaConfig.audioLimit
    : currentModelCapabilities.audio.maxItems;
  const showEndImageUpload = workflowMediaConfig
    ? workflowMediaConfig.separateEndImage
    : imageUploadCapability.separateLastItem;

  const promptPlaceholder = selectedWorkflowId === "edit_video"
    ? copy.placeholders.editVideo
    : selectedWorkflowId === "extend_uploaded_video"
      ? copy.placeholders.continueVideo
      : selectedWorkflowId === "motion_transfer"
        ? currentModelObj?.promptRequired
          ? copy.placeholders.motion
          : copy.placeholders.motionOptional
        : useV2VGeneration
          ? currentModelObj?.imageField
            ? currentModelObj?.promptRequired
              ? copy.placeholders.motion
              : copy.placeholders.motionOptional
            : getVideoToolPresentation(currentModelObj).uploadTitle ||
              copy.placeholders.uploadSourceVideo
          : imageMode
            ? currentModelObj?.promptRequired
              ? copy.placeholders.motionOrEffect
              : copy.placeholders.motionOrEffectOptional
            : isExtendMode
              ? veoContinuation?.promptRequired
                ? copy.placeholders.continueVideo
                : copy.placeholders.optionalContinueVideo
              : copy.placeholders.describeVideo;

  const composerPlaceholder =
    activeVideoJobs > 0
      ? copy.jobStatus?.describeNext ?? "Describe your next video…"
      : promptPlaceholder;

  const v2vToolPresentation =
    useV2VGeneration && currentModelObj ? getVideoToolPresentation(currentModelObj) : null;
  const composerToolGuidance =
    promptDisabled && v2vToolPresentation?.summary ? v2vToolPresentation.summary : null;
  const inlineLanguageParameter = supplementalInputs.find(({ key }) => key === "language");
  const inlineAspectRatioParameter = supplementalInputs.find(({ key }) => key === "aspect_ratio");
  const inlineHeyGenParameterKeys = new Set(
    [inlineLanguageParameter?.key, inlineAspectRatioParameter?.key].filter(Boolean),
  );
  const footerParameterInputs = inlineHeyGenParameterKeys.size
    ? supplementalInputs.filter(({ key }) => !inlineHeyGenParameterKeys.has(key))
    : supplementalInputs;

  const renderInlineParameterSelect = (parameter) => (
    <div key={parameter.key} className="relative shrink-0 max-w-[min(100%,240px)]">
      <label className="sr-only">{parameter.schema.title || parameter.key}</label>
      <select
        className="h-[30px] w-full max-w-[240px] rounded-lg border border-[color:var(--ogi-border,rgba(255,255,255,0.08))] bg-[color:var(--ogi-control,rgba(22,22,26,0.6))] px-2.5 text-[11px] font-semibold text-[color:var(--ogi-fg,#fff)] outline-none focus-visible:border-[color:var(--ogi-accent-ring,rgba(34,211,238,0.45))]"
        value={
          modelParameterValues[parameter.key] ??
          parameter.schema.default ??
          parameter.schema.enum?.[0] ??
          ""
        }
        onChange={(event) => handleModelParameterChange(parameter.key, event.target.value)}
      >
        {(parameter.schema.enum || []).map((option) => (
          <option key={String(option)} value={String(option)}>
            {parameter.schema.optionLabels?.[option] || String(option)}
          </option>
        ))}
      </select>
    </div>
  );

  const v2vNeedsSourceVideo =
    useV2VGeneration &&
    !selectedWorkflowId &&
    videoUploadLimit > 0 &&
    uploadedVideoUrls.length === 0;

  const activeJobsLabel =
    activeVideoJobs === 1
      ? (copy.jobStatus?.rendersInProgress ?? "{count} render in progress").replace(
          "{count}",
          String(activeVideoJobs),
        )
      : (copy.jobStatus?.rendersInProgressPlural ?? "{count} renders in progress").replace(
          "{count}",
          String(activeVideoJobs),
        );

  const {
    triggerRef: workflowTriggerRef,
    menuRef: workflowMenuRef,
    focusTargetRef: workflowMenuFocusTargetRef,
    onTriggerKeyDown: handleWorkflowTriggerKeyDown,
    onMenuKeyDown: handleWorkflowMenuKeyDown,
    closeMenu: closeWorkflowMenu,
  } = usePromptMenu({
    open: openDropdown === "workflow",
    onOpen: () => setOpenDropdown("workflow"),
    onClose: () => setOpenDropdown(null),
    selectionKey: selectedWorkflowId,
  });

  const toggleDropdown = (type) => (e) => {
    e.stopPropagation();
    setOpenDropdown((prev) => (prev === type ? null : type));
  };

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <div
      ref={containerRef}
      className="w-full h-full flex flex-col items-center justify-center bg-app-bg relative overflow-x-hidden overflow-y-hidden"
    >
      {/* ── CENTRAL GALLERY AREA ── */}
      <div className="pointer-events-none flex-1 w-full max-w-7xl mx-auto overflow-y-auto custom-scrollbar pb-40 lg:pb-32 px-2">
        {history.length > 0 ? (
          <div className="pointer-events-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 w-full pt-4 animate-fade-in-up">
            {history.map((entry, idx) => {
              if (isPendingVideoJob(entry)) {
                return (
                  <VideoGenerationPendingCard
                    key={entry.id || idx}
                    entry={entry}
                    queuePosition={getVideoJobQueuePosition(history, entry.id)}
                    copy={copy}
                    onDelete={
                      entry.status === VIDEO_JOB_STATUS.FAILED
                        ? () => {
                            setLocalHistory((prev) =>
                              prev.filter((item) => item.id !== entry.id),
                            );
                          }
                        : undefined
                    }
                  />
                );
              }

              const isSeedance2 = isContinuationSourceModel("seedance-2-extend", entry.model);
              return (
                <div
                  key={entry.id || idx}
                  className="relative group rounded-lg overflow-hidden border border-white/10 bg-[#0a0a0a] shadow-xl hover:border-primary/50 transition-all duration-300 flex flex-col cursor-pointer"
                  onClick={() => entry.url && openOutputPreview(entry)}
                >
                  <video
                    src={entry.url}
                    className="w-full aspect-video object-cover bg-black/40 hover:opacity-80 transition-opacity"
                    controls={false}
                    loop
                    muted
                    playsInline
                    onMouseOver={(e) => e.target.play()}
                    onMouseOut={(e) => {
                      e.target.pause();
                      e.target.currentTime = 0;
                    }}
                  />
                  
                  {/* Overlay actions */}
                  <div className="absolute top-2 right-2 hidden md:flex flex-col gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    <GenerationCopyButtons
                      prompt={entry.prompt}
                      onCopyError={onGenerationError}
                    />
                    <button
                      type="button"
                      title={copy.gallery.editWithPrompt}
                      onClick={(e) => {
                        e.stopPropagation();
                        beginEditVideoFromEntry(entry);
                      }}
                      className="p-2 bg-black/60 backdrop-blur-md rounded-full text-white hover:bg-[#22d3ee] hover:text-black transition-all border border-white/10"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      title={copy.gallery.download}
                      onClick={(e) => {
                        e.stopPropagation();
                        downloadFile(entry.url, `video-${entry.id || idx}.mp4`);
                      }}
                      className="p-2 bg-black/60 backdrop-blur-md rounded-full text-white hover:bg-primary hover:text-black transition-all border border-white/10"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
                      </svg>
                    </button>
                    {isSeedance2 && (
                      <button
                        type="button"
                        title={copy.gallery.extendSeedance}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleExtend(entry.id, entry.model);
                        }}
                        className="p-2 bg-black/60 backdrop-blur-md rounded-full text-white hover:bg-primary hover:text-black transition-all border border-white/10"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M5 12h14M12 5l7 7-7 7" />
                        </svg>
                      </button>
                    )}
                    <button
                      type="button"
                      title={copy.gallery.delete}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirm(copy.gallery.confirmDelete)) {
                          handleDeleteEntry(entry, idx).catch((err) => {
                            onGenerationError?.(err.message || copy.errors.deleteItemFailed);
                          });
                        }
                      }}
                      className="p-2 bg-black/60 backdrop-blur-md rounded-full text-red-400 hover:bg-red-500 hover:text-white transition-all border border-white/10"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />
                        <line x1="10" y1="11" x2="10" y2="17" />
                        <line x1="14" y1="11" x2="14" y2="17" />
                      </svg>
                    </button>
                  </div>
                  <MobileGenerationActions
                    prompt={entry.prompt}
                    onCopyError={onGenerationError}
                    actions={[
                      {
                        kind: "edit",
                        label: copy.gallery.editWithPrompt,
                        onSelect: () => beginEditVideoFromEntry(entry),
                      },
                      {
                        kind: "download",
                        label: copy.gallery.download,
                        onSelect: () =>
                          downloadFile(entry.url, `video-${entry.id || idx}.mp4`),
                      },
                      isSeedance2 && {
                        kind: "extend",
                        label: copy.gallery.extend,
                        onSelect: () => handleExtend(entry.id, entry.model),
                      },
                      {
                        kind: "delete",
                        label: copy.gallery.delete,
                        danger: true,
                        onSelect: () => {
                          if (confirm(copy.gallery.confirmDelete)) {
                            handleDeleteEntry(entry, idx).catch((err) => {
                              onGenerationError?.(err.message || copy.errors.deleteItemFailed);
                            });
                          }
                        },
                      },
                    ]}
                  />

                  {/* Prompt & Details */}
                  <div className="p-3 bg-black/80 backdrop-blur-sm border-t border-white/5 flex-1 flex flex-col justify-between gap-2">
                    <p className="text-white/70 text-xs line-clamp-3 leading-relaxed" title={entry.prompt}>
                      {entry.prompt || copy.gallery.noPromptProvided}
                    </p>
                    <div className="flex items-center justify-between mt-1 flex-wrap gap-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-bold text-primary px-2 py-0.5 bg-primary/10 rounded border border-primary/20 whitespace-nowrap capitalize">
                          {entry.model?.replace(/-/g, " ") || copy.gallery.fallbackTitle}
                        </span>
                        {entry.meta?.gatewayModel && (
                          <span
                            className="text-[10px] text-white/35 font-mono truncate max-w-[140px]"
                            title={entry.meta.gatewayModel}
                          >
                            {entry.meta.gatewayModel}
                          </span>
                        )}
                        <div className="flex gap-2">
                          {entry.resolution && (
                            <span className="text-[10px] text-white/40">{entry.resolution}</span>
                          )}
                          {entry.duration && (
                            <span className="text-[10px] text-white/40">{entry.duration}s</span>
                          )}
                        </div>
                      </div>
                      {entry.meta && (
                        <span
                          className="text-[10px] text-white/45 font-mono"
                          title={copy.gallery.costMetaTitle}
                        >
                          {formatGenerationCostLabel(entry.meta, { freeLabel: copy.gallery.costUnknown })}
                          {entry.meta.provider ? ` · ${entry.meta.provider}` : ""}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full animate-fade-in-up transition-all duration-700 min-h-[50vh]">
            {/* Overlapping floating cards */}
            <div className="flex items-center justify-center gap-1.5 md:gap-3 mb-10 select-none scale-90 sm:scale-100">
              <div className="w-18 h-22 sm:w-24 sm:h-28 rounded-2xl border border-white/10 shadow-2xl -rotate-[12deg] transform hover:rotate-0 hover:scale-110 hover:z-20 transition-all duration-300 overflow-hidden bg-white/[0.01] flex-shrink-0">
                <img
                  src="https://d3adwkbyhxyrtq.cloudfront.net/webassets/videomodels/sdxl-image.avif"
                  alt={copy.creativeAssets.asset1}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="w-18 h-22 sm:w-24 sm:h-28 rounded-2xl border border-white/10 shadow-2xl -rotate-[4deg] transform hover:rotate-0 hover:scale-110 hover:z-20 transition-all duration-300 overflow-hidden bg-white/[0.01] -ml-3 sm:-ml-4 flex-shrink-0">
                <img
                  src="https://d3adwkbyhxyrtq.cloudfront.net/webassets/videomodels/chroma-image.avif"
                  alt={copy.creativeAssets.asset2}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="w-18 h-18 sm:w-24 sm:h-24 rounded-full border border-white/10 shadow-2xl rotate-[6deg] transform hover:rotate-0 hover:scale-110 hover:z-20 transition-all duration-300 overflow-hidden bg-white/[0.01] -ml-3 sm:-ml-4 flex-shrink-0">
                <img
                  src="https://d3adwkbyhxyrtq.cloudfront.net/webassets/videomodels/neta-lumina.avif"
                  alt={copy.creativeAssets.asset3}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="w-18 h-22 sm:w-24 sm:h-28 rounded-2xl border border-white/10 shadow-2xl rotate-[12deg] transform hover:rotate-0 hover:scale-110 hover:z-20 transition-all duration-300 overflow-hidden bg-white/[0.01] -ml-3 sm:-ml-4 flex-shrink-0">
                <img
                  src="https://d3adwkbyhxyrtq.cloudfront.net/webassets/videomodels/perfect-pony-xl.avif"
                  alt={copy.creativeAssets.asset4}
                  className="w-full h-full object-cover"
                />
              </div>
            </div>

            <h1 className="text-2xl sm:text-4xl md:text-5xl font-extrabold tracking-tight mb-4 text-center px-4 flex flex-col items-center">
              {!selectedTool && !selectedVeoTool && <span className="text-white font-black uppercase text-xl sm:text-3xl tracking-wide mb-1 opacity-90">{copy.empty.heading}</span>}
              <span className="text-[#22d3ee] font-black uppercase text-2xl sm:text-4xl sm:mt-1 tracking-tight">
                {selectedTool || selectedVeoTool || selectedPickerEntry?.groupedVideo ? selectedPickerLabel : selectedFamily.name}
              </span>
            </h1>
            {!selectedTool && !selectedVeoTool && (
              <p className="text-white/40 text-xs sm:text-sm font-medium tracking-wide text-center max-w-lg leading-relaxed px-4">
                {groupedConfiguration
                  ? getVideoModeDescription(selectedVariant.model, selectedWorkflowId, groupCopy)
                  : copy.empty.subtitle}
              </p>
            )}
          </div>
        )}
      </div>

      {/* ── BOTTOM PROMPT BAR ── */}
      {isCompactLayout ? (
        <MobileFlowPrompt
          mediaType="video"
          onMediaTypeChange={(type) => {
            if (type === "image") router.push("/studio/image");
          }}
          prompt={prompt}
          onPromptChange={handlePromptInput}
          placeholder="What do you want to make?"
          aspectRatio={selectedAr}
          aspectRatios={
            showAr
              ? groupedConfiguration
                ? commonOptions.aspectRatios
                : getCurrentAspectRatios(selectedModel)
              : []
          }
          onAspectRatioChange={setSelectedAr}
          quantity={videoBatchSize}
          onQuantityChange={setVideoBatchSize}
          showQuantity
          duration={selectedDuration}
          durations={
            groupedConfiguration
              ? commonOptions.durations
              : showDuration
                ? getCurrentDurations(selectedModel)
                : []
          }
          onDurationChange={setSelectedDuration}
          modelLabel={selectedPickerLabel}
          modelMenuOpen={openDropdown === "model"}
          onModelToggle={() =>
            setOpenDropdown((open) => (open === "model" ? null : "model"))
          }
          modelMenu={
            <>
              <PromptPopoverHeader>{copy.dropdowns.model}</PromptPopoverHeader>
              <ModelDropdown
                selectedModel={selectedModel}
                onSelect={handleModelSelect}
                onClose={() => setOpenDropdown(null)}
                copy={copy}
                apiProviderId={apiProviderId}
                gatewayPricingByGatewayModelId={gatewayPricingByGatewayModelId}
                dynamicGatewayPickerEntries={dynamicGatewayPickerEntries}
                estimateDurationSeconds={selectedDuration}
              />
            </>
          }
          creditText={
            liveCostEstimate.status === "ready" && liveCostEstimate.label
              ? liveCostEstimate.label
              : liveCostEstimate.status === "loading"
                ? "…"
                : "AI credits"
          }
          attachControl={
            useV2VGeneration &&
            videoUploadLimit > 0 &&
            uploadedVideoUrls.length < videoUploadLimit ? (
              <ReferenceUploadButton
                copy={copy}
                inputRef={videoFileInputRef}
                accept="video/*"
                multiple={videoUploadLimit - uploadedVideoUrls.length > 1}
                onChange={handleVideoFileChange}
                onClick={() => videoFileInputRef.current?.click()}
                title={
                  v2vToolPresentation?.uploadTitle ||
                  `Upload up to ${videoUploadLimit} reference videos`
                }
                uploading={videoUploading}
                progress={videoProgress}
                type="video"
              />
            ) : canUploadImageReference && uploadedImageUrls.length < imageUploadLimit ? (
              <ReferenceUploadButton
                copy={copy}
                inputRef={imageFileInputRef}
                accept="image/*"
                multiple={imageUploadLimit - uploadedImageUrls.length > 1}
                onChange={handleImageFileChange}
                onClick={() => imageFileInputRef.current?.click()}
                title={copy.upload.uploadUpToReferenceImages.replace(
                  "{count}",
                  imageUploadLimit,
                )}
                uploading={imageUploading}
                progress={imageProgress}
                type="image"
              />
            ) : videoUploadLimit > 0 && uploadedVideoUrls.length < videoUploadLimit ? (
              <ReferenceUploadButton
                copy={copy}
                inputRef={videoFileInputRef}
                accept="video/*"
                multiple={videoUploadLimit - uploadedVideoUrls.length > 1}
                onChange={handleVideoFileChange}
                onClick={() => videoFileInputRef.current?.click()}
                title={`Upload up to ${videoUploadLimit} reference videos`}
                uploading={videoUploading}
                progress={videoProgress}
                type="video"
              />
            ) : (
              <button
                type="button"
                disabled
                aria-label="Add reference"
                className="h-10 w-10 shrink-0 rounded-full flex items-center justify-center text-white/30 bg-white/[0.04] opacity-40"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            )
          }
          onGenerate={handleGenerate}
          generating={generating}
          generateDisabled={
            generating ||
            mediaUploading ||
            v2vNeedsSourceVideo ||
            (selectedTool?.group === "continueGenerated" && !hasContinuationSource) ||
            (selectedVeoTool && !selectedVeoSource)
          }
          optionsOpen={flowOptionsOpen}
          onOptionsOpenChange={(open) => {
            setFlowOptionsOpen(open);
            if (!open) setOpenDropdown(null);
          }}
        />
      ) : null}
      {!isCompactLayout ? (
      <PromptComposer>
        {activeVideoJobs > 0 ? (
          <div className="flex justify-center pb-0.5">
            <span data-ogi-video-jobs-chip>{activeJobsLabel}</span>
          </div>
        ) : null}
          <div className="flex flex-col gap-2">
            {/* Inline list of uploaded media files */}
            <div className="flex items-start gap-2.5 flex-wrap">
              {selectedWorkflowId ? (
                <>
                  {workflowMediaSlots.flatMap((slot) => {
                    const values = activeWorkflowMediaDraft?.[slot.id] || [];
                    return values.map((url, index) => (
                      <ReferencePreview
                        copy={copy}
                        key={`${slot.id}:${index}:${url}`}
                        type={slot.mediaType}
                        url={url}
                        index={index}
                        onRemove={(itemIndex) =>
                          removeWorkflowMedia(slot.id, itemIndex)
                        }
                        label={
                          values.length > 1
                            ? `${slot.label} · ${index + 1}`
                            : slot.label
                        }
                        description={
                          values.length > 1
                            ? `${slot.description} ${index + 1}`
                            : slot.description
                        }
                      />
                    ));
                  })}

                  {workflowMediaSlots.map((slot) => {
                    const values = activeWorkflowMediaDraft?.[slot.id] || [];
                    const remaining = getVideoWorkflowSlotRemaining(
                      slot,
                      activeWorkflowMediaDraft,
                    );
                    if (remaining <= 0) return null;
                    const uploadKey = `${workflowMediaDraftKey}:${slot.id}`;
                    const uploading = workflowUploadSlotId === uploadKey;
                    const progress = slot.mediaType === "image"
                      ? imageProgress
                      : slot.mediaType === "video"
                        ? videoProgress
                        : audioProgress;
                    return (
                      <ReferenceUploadButton
                  copy={copy}
                        key={slot.id}
                        accept={`${slot.mediaType}/*`}
                        multiple={remaining > 1}
                        onChange={async (event) => {
                          const files = Array.from(event.target.files || []);
                          event.target.value = "";
                          await uploadWorkflowSlotFiles(
                            workflowMediaDraftKey,
                            slot,
                            files,
                          );
                        }}
                        title={`${slot.description || slot.label}${slot.required ? " (required)" : " (optional)"}`}
                        uploading={uploading}
                        progress={progress}
                        type={slot.mediaType}
                        label={slot.label}
                        required={slot.required}
                        disabled={Boolean(workflowUploadSlotId)}
                      />
                    );
                  })}
                </>
              ) : (
                <>
              {uploadedImageUrls.map((url, index) => (
                <ReferencePreview
                        copy={copy}
                  key={url}
                  type="image"
                  url={url}
                  index={index}
                  onRemove={removeImageAtIndex}
                  label={
                    uploadedImageUrls.length > 1
                      ? `${copy.media.image} · ${index + 1}`
                      : copy.media.image
                  }
                />
              ))}

              {uploadedEndImageUrl && (
                <ReferencePreview
                        copy={copy}
                  type="image"
                  url={uploadedEndImageUrl}
                  index={0}
                  onRemove={clearEndImage}
                  label={copy.media.endFrame}
                />
              )}

              {uploadedVideoUrls.map((url, index) => (
                <ReferencePreview
                        copy={copy}
                  key={url}
                  type="video"
                  url={url}
                  index={index}
                  onRemove={removeVideoAtIndex}
                  label={
                    uploadedVideoUrls.length > 1
                      ? `${copy.media.video} · ${index + 1}`
                      : copy.media.video
                  }
                />
              ))}

              {uploadedAudioUrls.map((url, index) => (
                <ReferencePreview
                        copy={copy}
                  key={url}
                  type="audio"
                  url={url}
                  index={index}
                  onRemove={removeAudioAtIndex}
                  label={
                    uploadedAudioUrls.length > 1
                      ? `${copy.media.audio} · ${index + 1}`
                      : copy.media.audio
                  }
                />
              ))}

              {/* Upload trigger buttons */}
              {canUploadImageReference && uploadedImageUrls.length < imageUploadLimit && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={imageFileInputRef}
                  accept="image/*"
                  multiple={imageUploadLimit - uploadedImageUrls.length > 1}
                  onChange={handleImageFileChange}
                  onClick={() => imageFileInputRef.current?.click()}
                  title={
                    selectedWorkflowId === "keyframes"
                      ? copy.upload.uploadStartFrame
                      : copy.upload.uploadUpToReferenceImages.replace('{count}', imageUploadLimit)
                  }
                  uploading={imageUploading}
                  progress={imageProgress}
                  type="image"
                />
              )}

              {showEndImageUpload &&
                !uploadedEndImageUrl &&
                uploadedImageUrls.length > 0 && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={endImageFileInputRef}
                  accept="image/*"
                  multiple={false}
                  onChange={handleEndImageFileChange}
                  onClick={() => endImageFileInputRef.current?.click()}
                  title={copy.upload.uploadEndFrame}
                  uploading={endImageUploading}
                  progress={endImageProgress}
                  type="image"
                />
              )}

              {videoUploadLimit > 0 && uploadedVideoUrls.length < videoUploadLimit && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={videoFileInputRef}
                  accept="video/*"
                  multiple={videoUploadLimit - uploadedVideoUrls.length > 1}
                  onChange={handleVideoFileChange}
                  onClick={() => videoFileInputRef.current?.click()}
                  title={`Upload up to ${videoUploadLimit} reference videos`}
                  uploading={videoUploading}
                  progress={videoProgress}
                  type="video"
                />
              )}

              {audioUploadLimit > 0 && uploadedAudioUrls.length < audioUploadLimit && (
                <ReferenceUploadButton
                  copy={copy}
                  inputRef={audioFileInputRef}
                  accept="audio/*"
                  multiple={audioUploadLimit - uploadedAudioUrls.length > 1}
                  onChange={handleAudioFileChange}
                  onClick={() => audioFileInputRef.current?.click()}
                  title={`Upload up to ${audioUploadLimit} reference audio files`}
                  uploading={audioUploading}
                  progress={audioProgress}
                  type="audio"
                />
              )}
                </>
              )}
            </div>

            {/* Prompt textarea / V2V tool guidance */}
            <div className="flex-1 flex flex-col gap-2 min-w-0">
              {composerToolGuidance ? (
                <p className="text-sm leading-relaxed text-[color:var(--ogi-muted,var(--muted-foreground))]">
                  {composerToolGuidance}
                </p>
              ) : null}
              {useV2VGeneration &&
              videoUploadLimit > 0 &&
              uploadedVideoUrls.length === 0 &&
              !composerToolGuidance ? (
                <p className="text-xs text-[color:var(--ogi-muted,var(--muted-foreground))]">
                  {v2vToolPresentation?.uploadTitle || copy.placeholders.uploadSourceVideo}
                </p>
              ) : null}
              {!(selectedVeoTool && promptDisabled) && !composerToolGuidance && (
                <PromptTextarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={handlePromptInput}
                  placeholder={composerPlaceholder}
                  disabled={promptDisabled}
                />
              )}
            </div>
          </div>

          {/* Extend banner */}
          {selectedVeoTool ? (
            <div className="mx-3 rounded-lg border border-primary/10 bg-primary/5 px-3 py-2">
              {selectedVeoSource ? (
                <label className="flex min-w-0 items-center gap-3 text-xs text-white/70">
                  <span className="shrink-0">{copy.veo.sourceVideo}</span>
                  <select
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#17191c] px-2 py-2 text-xs text-white"
                    value={selectedVeoSource.requestId}
                    onChange={(event) => setSelectedVeoSourceId(event.target.value)}
                  >
                    {veoSources.map((entry, index) => (
                      <option key={entry.requestId} value={entry.requestId}>{index + 1}. {entry.prompt || "Veo 3.1"}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <p className="text-xs text-white/60">{copy.veo.sourceHelp[selectedVeoTool.key]}</p>
              )}
            </div>
          ) : isExtendMode && (
            <div className="flex items-center gap-2 px-3 py-1.5 mx-3 bg-primary/5 border border-primary/10 rounded-lg text-[10px] text-primary/80 font-medium tracking-tight">
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              >
                <path d="M5 12h14M12 5l7 7-7 7" />
              </svg>
              <span>{hasContinuationSource
                ? copy.extend.continuingGeneration.replace('{family}', selectedFamily.name)
                : copy.errors.noContinuationSource.replace("{family}", selectedFamily.name)}</span>
            </div>
          )}

          {groupedConfiguration && selectedVariant.model.aspectRatioMode === "inherited" && (
            <p className="px-2 text-[10px] text-white/40">{groupCopy.inheritedFormat}</p>
          )}
          {groupedConfiguration && selectedWorkflowId === "extend_uploaded_video" && groupedResolution.options.length === 0 && (
            <p className="px-2 text-[10px] text-white/40">{groupCopy.inheritedVideoResolution}</p>
          )}
          {groupedResolution?.label && (
            <p className="px-2 text-[10px] text-white/40">{groupCopy.resolutionUnknown}</p>
          )}

          {/* Bottom row: controls + generate */}
          <PromptFooter>
            <div
              ref={dropdownRef}
              data-ogi-prompt-footer-scroll=""
              className="flex min-w-0 flex-1 items-center gap-2 overflow-visible"
            >
            <PromptControls>
              {/* Model btn */}
              <div className="relative">
                <button
                  type="button"
                  onClick={toggleDropdown("model")}
                  className={promptControlClassName({
                    active: openDropdown === "model",
                  })}
                >
                  <div className="w-4 h-4 rounded overflow-hidden shrink-0 flex items-center justify-center bg-white/5">
                    {(() => {
                      const selectedModelProvider = selectedFamily.provider || 'muapi';
                      return PROVIDER_LOGOS[selectedModelProvider] ? (
                        <img 
                          src={PROVIDER_LOGOS[selectedModelProvider]} 
                          alt="" 
                          className={`w-full h-full object-contain ${invertLogos.includes(selectedModelProvider) ? "invert" : ""}`} 
                        />
                      ) : (
                        <span className="text-[9px] font-bold text-black uppercase">V</span>
                      );
                    })()}
                </div>
                <span className={PROMPT_CONTROL_LABEL_CLASS}>
                    {selectedPickerLabel}
                  </span>
                  <PromptChevronIcon />
                </button>
                {openDropdown === "model" && (
                  <PromptPopover
                    onClick={(e) => e.stopPropagation()}
                    className="w-[calc(100vw-2rem)] md:w-[480px] max-w-md md:max-w-none max-h-[70vh]"
                    fitViewport={Boolean(groupedConfiguration)}
                    solid={Boolean(groupedConfiguration)}
                  >
                    <PromptPopoverHeader>{copy.dropdowns.model}</PromptPopoverHeader>
                    <ModelDropdown
                      selectedModel={selectedModel}
                      onSelect={handleModelSelect}
                      onClose={() => setOpenDropdown(null)}
                      copy={copy}
                      apiProviderId={apiProviderId}
                      gatewayPricingByGatewayModelId={gatewayPricingByGatewayModelId}
                      dynamicGatewayPickerEntries={dynamicGatewayPickerEntries}
                      estimateDurationSeconds={selectedDuration}
                    />
                  </PromptPopover>
                )}
              </div>

              {workflowControlState.kind !== "hidden" && (
                <div className="relative flex items-center gap-1">
                  <button
                    type="button"
                    ref={workflowTriggerRef}
                    id={workflowControlId}
                    aria-haspopup={
                      workflowControlState.kind === "menu" ? "menu" : undefined
                    }
                    aria-controls={
                      workflowControlState.kind === "menu" ? workflowMenuId : undefined
                    }
                    aria-expanded={
                      workflowControlState.kind === "menu"
                        ? openDropdown === "workflow"
                        : undefined
                    }
                    aria-pressed={
                      workflowControlState.kind === "direct"
                        ? Boolean(selectedWorkflowId)
                        : undefined
                    }
                    onClick={(event) => {
                      if (workflowControlState.kind === "direct") {
                        event.stopPropagation();
                        if (selectedWorkflowId) {
                          clearWorkflow();
                        } else if (workflowControlState.workflow) {
                          handleWorkflowSelect(workflowControlState.workflow.id);
                        }
                        setOpenDropdown(null);
                        return;
                      }
                      event.stopPropagation();
                      if (openDropdown === "workflow") {
                        setOpenDropdown(null);
                        return;
                      }
                      workflowMenuFocusTargetRef.current = "selected";
                      setOpenDropdown("workflow");
                    }}
                    onKeyDown={
                      workflowControlState.kind === "menu"
                        ? handleWorkflowTriggerKeyDown
                        : undefined
                    }
                    className={promptControlClassName({
                      active: openDropdown === "workflow",
                    })}
                  >
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {groupedConfiguration
                        ? groupCopy.modes[selectedWorkflowId || "text"]
                        : getVideoWorkflowControlLabel(selectedWorkflow)}
                    </span>
                    {workflowControlState.kind === "menu" && <PromptChevronIcon />}
                  </button>
                  {workflowControlState.kind === "menu" && openDropdown === "workflow" && (
                    <PromptPopover
                      className={groupedConfiguration ? "w-[300px] max-w-[calc(100vw-32px)]" : "min-w-[210px]"}
                      fitViewport={Boolean(groupedConfiguration)}
                      solid={Boolean(groupedConfiguration)}
                      style={{ maxHeight: groupedConfiguration ? "65vh" : "55vh" }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <PromptPopoverHeader>{copy.dropdowns.source}</PromptPopoverHeader>
                      <div
                        ref={workflowMenuRef}
                        id={workflowMenuId}
                        role="menu"
                        aria-labelledby={workflowControlId}
                        onKeyDown={handleWorkflowMenuKeyDown}
                        className="flex flex-col gap-1"
                      >
                        {(groupedConfiguration ? groupedModes : workflowFamily.workflows).map((workflow) => (
                          <PromptMenuItem
                            key={workflow.id || "text"}
                            selected={selectedWorkflowId === workflow.id}
                            disabled={workflow.disabled}
                            wrapDescription={Boolean(groupedConfiguration)}
                            description={groupedConfiguration && (
                              <>
                                {workflow.description}
                                {workflow.adjustmentDescription && (
                                  <span className="mt-1 block text-amber-200/85">{workflow.adjustmentDescription}</span>
                                )}
                              </>
                            )}
                            className="disabled:opacity-40 disabled:cursor-not-allowed"
                            onClick={(event) => {
                              event.stopPropagation();
                              if (workflow.id === null) clearWorkflow();
                              else handleWorkflowSelect(workflow.id);
                              closeWorkflowMenu(true);
                            }}
                          >
                            {workflow.label}
                          </PromptMenuItem>
                        ))}
                        {!groupedConfiguration && selectedWorkflow && workflowFamily?.hasBase && (
                          <div className="mt-2 border-t border-white/[0.05] pt-2">
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={false}
                              onClick={(event) => {
                                event.stopPropagation();
                                clearWorkflow();
                                closeWorkflowMenu(true);
                              }}
                              className="flex min-h-9 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[11px] font-semibold text-white/40 transition-colors hover:bg-white/[0.04] hover:text-white/70 focus:outline-none focus-visible:bg-white/[0.04] focus-visible:text-white/70"
                            >
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                                <path d="M3 3v5h5" />
                              </svg>
                              <span>{copy.dropdowns.baseGeneration}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </PromptPopover>
                  )}
                </div>
              )}

              <VideoOptionControl
                label={groupCopy.speed}
                field={groupedSpeed}
                open={openDropdown === "generation-speed"}
                onToggle={toggleDropdown("generation-speed")}
                onSelect={(option) => {
                  handleGroupedOptionChange("speed", option.value);
                  setOpenDropdown(null);
                }}
                copy={groupCopy}
              />

              {groupedConfiguration ? (
                <VideoSettingsControl
                  profile={groupedProfile}
                  onDefaultResolution={groupedConfiguration.profile === "legacy" && groupedConfiguration.resolution !== "default"
                    ? () => handleGroupedOptionChange("resolution", "default") : undefined}
                  qualities={commonOptions.qualities}
                  quality={selectedQuality}
                  onProfileChange={(value) => handleGroupedOptionChange("profile", value)}
                  onQualityChange={setSelectedQuality}
                  inputs={supplementalInputs}
                  values={modelParameterValues}
                  onChange={handleModelParameterChange}
                  open={openDropdown === "parameters"}
                  onToggle={toggleDropdown("parameters")}
                  copy={groupCopy}
                />
              ) : (
                <>
                  {inlineHeyGenParameterKeys.size > 0 && useV2VGeneration ? (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      {inlineLanguageParameter
                        ? renderInlineParameterSelect(inlineLanguageParameter)
                        : null}
                      {inlineAspectRatioParameter
                        ? renderInlineParameterSelect(inlineAspectRatioParameter)
                        : null}
                    </div>
                  ) : null}
                  <ModelParameterControls
                    inputs={footerParameterInputs}
                    values={modelParameterValues}
                    onChange={handleModelParameterChange}
                    open={openDropdown === "parameters"}
                    onToggle={toggleDropdown("parameters")}
                  />
                </>
              )}

              {/* Aspect ratio btn */}
              {showAr && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("ar")}
                    className={promptControlClassName({
                      active: openDropdown === "ar",
                    })}
                  >
                    <PromptAspectRatioIcon />
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {getVideoAspectRatioLabel(selectedAr, groupCopy)}
                    </span>
                  </button>
                  {openDropdown === "ar" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.aspectRatio}
                      </PromptPopoverHeader>
                      {aspectRatioHelp && (
                        <p className="px-3 pb-2 text-[11px] text-white/45">{aspectRatioHelp}</p>
                      )}
                      <PromptMenuList>
                        {(groupedConfiguration ? commonOptions.aspectRatios : getCurrentAspectRatios(selectedModel)).map((r) => (
                          <PromptMenuItem
                            key={r}
                            selected={selectedAr === r}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedAr(r);
                              setOpenDropdown(null);
                            }}
                          >
                            {getVideoAspectRatioLabel(r, groupCopy)}
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {/* Effect btn */}
              {showEffect && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("effect")}
                    className={promptControlClassName({
                      active: openDropdown === "effect",
                    })}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      className="opacity-40 text-white"
                    >
                      <path d="M5 3l14 9-14 9V3z" />
                    </svg>
                    <span className={`${PROMPT_CONTROL_LABEL_CLASS} max-w-[140px] truncate`}>
                      {selectedEffect || copy.dropdowns.effect}
                    </span>
                  </button>
                  {openDropdown === "effect" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                      className="min-w-[200px]"
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.effectType}
                      </PromptPopoverHeader>
                      <PromptMenuList>
                        {getEffectsForI2VModel(selectedModel).map((eff) => (
                          <PromptMenuItem
                            key={eff}
                            selected={selectedEffect === eff}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedEffect(eff);
                              setOpenDropdown(null);
                            }}
                          >
                            {eff}
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {groupedConfiguration && (
                <VideoOptionControl
                  label={selectedWorkflowId === "extend_uploaded_video" ? groupCopy.extensionDuration : copy.dropdowns.duration}
                  field={{
                    key: "duration",
                    value: selectedDuration,
                    options: commonOptions.durations.map((value) => ({ value, label: getVideoDurationLabel(value, groupCopy) })),
                  }}
                  icon={<PromptDurationIcon />}
                  open={openDropdown === "duration"}
                  onToggle={toggleDropdown("duration")}
                  onSelect={(option) => {
                    setSelectedDuration(option.value);
                    setOpenDropdown(null);
                  }}
                  copy={groupCopy}
                />
              )}
              {!groupedConfiguration && showDuration && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("duration")}
                    className={promptControlClassName({
                      active: openDropdown === "duration",
                    })}
                  >
                    <PromptDurationIcon />
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {selectedDuration}s
                    </span>
                  </button>
                  {openDropdown === "duration" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.duration}
                      </PromptPopoverHeader>
                      <PromptMenuList>
                        {getCurrentDurations(selectedModel).map((d) => (
                          <PromptMenuItem
                            key={d}
                            selected={selectedDuration === d}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedDuration(d);
                              setOpenDropdown(null);
                            }}
                          >
                            {d}s
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {/* Resolution btn */}
              <VideoOptionControl
                label={copy.dropdowns.resolution}
                field={groupedResolution}
                icon={<PromptQualityIcon />}
                open={openDropdown === "resolution"}
                onToggle={toggleDropdown("resolution")}
                onSelect={handleGroupedResolutionChange}
                copy={groupCopy}
              />
              {!groupedConfiguration && showResolution && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={toggleDropdown("resolution")}
                    className={promptControlClassName({
                      active: openDropdown === "resolution",
                    })}
                  >
                    <PromptQualityIcon />
                    <span className={PROMPT_CONTROL_LABEL_CLASS}>
                      {selectedResolution || "720p"}
                    </span>
                  </button>
                  {openDropdown === "resolution" && (
                    <PromptPopover
                      onClick={(e) => e.stopPropagation()}
                    >
                      <PromptPopoverHeader>
                        {copy.dropdowns.resolution}
                      </PromptPopoverHeader>
                      <PromptMenuList>
                        {getCurrentResolutions(selectedModel).map((r) => (
                          <PromptMenuItem
                            key={r}
                            selected={selectedResolution === r}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedResolution(r);
                              setOpenDropdown(null);
                            }}
                          >
                            {r}
                          </PromptMenuItem>
                        ))}
                      </PromptMenuList>
                    </PromptPopover>
                  )}
                </div>
              )}

              {canUploadImageReference && (
                <button
                  type="button"
                  className={promptControlClassName()}
                  onClick={() => setIsDrawModalOpen(true)}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    className="opacity-40 text-white group-hover:text-[#22d3ee] transition-colors"
                  >
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
                  </svg>
                  <span className={PROMPT_CONTROL_LABEL_CLASS}>{copy.controls.draw}</span>
                </button>
              )}
            </PromptControls>

              <PromptAction
                onClick={handleGenerate}
                disabled={
                  mediaUploading ||
                  v2vNeedsSourceVideo ||
                  (selectedTool?.group === "continueGenerated" && !hasContinuationSource) ||
                  (selectedVeoTool && !selectedVeoSource)
                }
                className="flex-col gap-0 py-1 px-3.5 min-h-[30px]"
              >
                <span>{copy.controls.generate}</span>
                <VideoGenerationCostEstimate
                  variant="button"
                  status={liveCostEstimate.status}
                  label={liveCostEstimate.label}
                  apiProviderId={apiProviderId}
                  copy={copy}
                />
              </PromptAction>
            </div>
          </PromptFooter>
      </PromptComposer>
      ) : null}

      <StudioOutputPreviewModal
        open={Boolean(outputPreview?.url)}
        mediaType="video"
        url={outputPreview?.url}
        prompt={outputPreview?.prompt}
        copy={copy.fullscreen}
        onClose={() => setOutputPreview(null)}
        onEdit={() => beginEditVideoFromEntry(outputPreview?.entry)}
      />

      <DrawModal
        isOpen={isDrawModalOpen}
        onClose={() => setIsDrawModalOpen(false)}
        apiKey={apiKey}
        batchSize={1}
        onAddHistoryItem={handleDrawReference}
      />
      <Toaster position="top-right" containerStyle={{ zIndex: 99999 }} toastOptions={{ duration: 5000, style: { background: '#18181b', color: '#ffffff', border: '1px solid rgba(255,255,255,0.15)', fontSize: '13px', borderRadius: '12px', boxShadow: '0 10px 30px rgba(0,0,0,0.6)', maxWidth: '440px', wordBreak: 'break-word', whiteSpace: 'pre-wrap', padding: '12px 16px' } }} />
    </div>
  );
}
