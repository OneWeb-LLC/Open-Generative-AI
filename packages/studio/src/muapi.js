import { getModelById, getVideoModelById, getI2IModelById, getI2VModelById, getV2VModelById, getRecastModelById, getLipSyncModelById, getAudioModelById, getMotionControlModelById } from './models.js';
import {
    buildVideoToolPayload,
    resolveHeyGenOutputAspectRatio,
    serializeVideoToolOptions,
} from './videoToolCapabilities.js';
import { buildImageSizePayload } from './imageSizing.js';
import { buildImageInputPayload, getImageInputValidationError, normalizePrimaryImageUrls } from './imageInputContracts.js';
import {
    extractGenerationOutputUrl,
    pollForGenerationResult,
} from './utils/generationLifecycle.js';
import { getModelMediaCapabilities, mapReferenceParams } from './modelCapabilities.js';
import { buildSupplementalInputPayload } from './modelParameters.js';
import { getGroupedVideoConfiguration } from './groupedVideoModels.js';
import { buildGenerationMetadata } from './utils/generationMetadata.js';
import {
    isOwebHostedClientKey,
    isPlatformManagedMuapiKey,
    muapiKeyHeaders,
} from './muapiAuth.js';

export { PLATFORM_MANAGED_MUAPI_KEY, isPlatformManagedMuapiKey } from './muapiAuth.js';
export { OWEB_HOSTED_CLIENT_KEY, isOwebHostedClientKey } from './muapiAuth.js';

/** @typedef {{ mode?: 'proxy' | 'direct' | 'vercel-video' | 'comfy-video' | 'elevenlabs-audio' | 'heygen-v2v' | 'oweb-studio', proxyPath?: string, muapiProxyPath?: string, elevenlabsProxyPath?: string, heygenProxyPath?: string, directUpstream?: string }} GenerativeClientConfig */

/** @type {GenerativeClientConfig} */
let clientConfig = {
    mode: 'proxy',
    proxyPath: '/api',
    directUpstream: 'https://api.muapi.ai',
};

/**
 * Configure how studio routes generative API calls (OWeb satellite / host shell).
 * @param {GenerativeClientConfig} config
 */
export function configureGenerativeClient(config) {
    clientConfig = { ...clientConfig, ...config };
}

function getBaseUrl() {
    if (typeof window === 'undefined') {
        return (clientConfig.directUpstream || 'https://api.muapi.ai').replace(/\/$/, '');
    }
    if (clientConfig.mode === 'direct') {
        return (clientConfig.directUpstream || 'https://api.muapi.ai').replace(/\/$/, '');
    }
    // vercel-video only overrides T2V/I2V; other studios still use the MuAPI proxy.
    const proxyPath =
        clientConfig.mode === 'vercel-video' ||
        clientConfig.mode === 'elevenlabs-audio' ||
        clientConfig.mode === 'heygen-v2v'
            ? (clientConfig.muapiProxyPath || clientConfig.proxyPath || '/api')
            : clientConfig.mode === 'oweb-studio'
              ? clientConfig.proxyPath || '/api/oweb-studio/generative'
              : clientConfig.proxyPath || '/api';
    try {
        if (import.meta.env?.DEV) {
            return proxyPath;
        }
    } catch {
        /* not a Vite bundle */
    }
    const protocol = window.location?.protocol ?? '';
    if (protocol === 'http:' || protocol === 'https:') {
        return proxyPath;
    }
    return (clientConfig.directUpstream || 'https://api.muapi.ai').replace(/\/$/, '');
}

export function getMuapiClientBaseUrl() {
    return getBaseUrl();
}

function getElevenlabsGatewayBaseUrl() {
    const path =
        clientConfig.elevenlabsProxyPath ||
        (clientConfig.mode === 'elevenlabs-audio' ? clientConfig.proxyPath : null) ||
        '/api/studio/elevenlabs';
    return path.replace(/\/$/, '');
}

function getHeygenGatewayBaseUrl() {
    const path =
        clientConfig.heygenProxyPath ||
        (clientConfig.mode === 'heygen-v2v' ? clientConfig.proxyPath : null) ||
        '/api/heygen-gateway';
    return path.replace(/\/$/, '');
}

const PROXY_WF_BASE = '/api/workflow';
const FILE_UPLOAD_TIMEOUT_MS = 300_000;
const FILE_UPLOAD_MAX_TIMEOUT_MS = 3_600_000;
const FILE_UPLOAD_PENDING_PROGRESS = 99;
const MUAPI_CDN_PREFIX = 'https://cdn.muapi.ai/';
/** MuAPI multipart `upload_file` is size-limited; larger files use presigned POST to CDN. */
const MUAPI_PRESIGNED_UPLOAD_MIN_BYTES = 32 * 1024 * 1024;
const OWEB_STUDIO_UPLOAD_BINARY_PATH = '/api/studio/ogi/upload-binary';
const OWEB_STUDIO_BLOB_UPLOAD_PATH = '/api/studio/ogi/blob-upload';

function usesOwebStudioProxy() {
    if (typeof window === 'undefined') return false;
    return getBaseUrl().includes('/api/studio/generative');
}

function getOwebStudioAuthHeaders() {
    if (typeof window === 'undefined') return null;
    return window.__owebStudioAuthHeaders ?? null;
}

async function uploadFileViaOwebBlob(apiKey, file, onProgress) {
    void apiKey;
    const authHeaders = getOwebStudioAuthHeaders();
    if (!authHeaders?.Authorization || !authHeaders['x-org-id']) {
        throw new Error('Studio auth is not ready. Refresh the page and try again.');
    }

    const { upload } = await import('@vercel/blob/client');
    const safeName = (file.name || 'upload.bin').replace(/[^\w.\-()+]/g, '_');
    const pathname = `studio-uploads/${Date.now()}-${safeName}`;

    const blob = await upload(pathname, file, {
        access: 'public',
        handleUploadUrl: OWEB_STUDIO_BLOB_UPLOAD_PATH,
        headers: {
            Authorization: authHeaders.Authorization,
            'x-org-id': authHeaders['x-org-id'],
        },
        onUploadProgress: ({ loaded, total }) => {
            if (!total || !onProgress) return;
            onProgress(
                Math.min(Math.round((loaded / total) * 100), FILE_UPLOAD_PENDING_PROGRESS),
            );
        },
    });

    onProgress?.(100);
    return blob.url;
}

function uploadTimeoutMs(fileSize) {
    const assumedBytesPerSecond = 512 * 1024;
    const estimatedMs = Math.ceil(fileSize / assumedBytesPerSecond) * 1000;
    return Math.min(Math.max(FILE_UPLOAD_TIMEOUT_MS, estimatedMs), FILE_UPLOAD_MAX_TIMEOUT_MS);
}

function xhrGetJson(url, apiKey, timeoutMs = 60_000) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url);
        if (apiKey && !isPlatformManagedMuapiKey(apiKey) && !isOwebHostedClientKey(apiKey)) {
            xhr.setRequestHeader('x-api-key', apiKey);
        }
        xhr.timeout = timeoutMs;
        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    resolve(JSON.parse(xhr.responseText));
                } catch (e) {
                    reject(new Error('Failed to parse upload URL response'));
                }
                return;
            }
            let detail = xhr.statusText;
            try {
                const errObj = JSON.parse(xhr.responseText);
                detail = errObj.detail || errObj.error || detail;
            } catch (e) {
                // ignore
            }
            notifyAuthRequired(xhr.status, detail);
            reject(new Error(`Failed to prepare upload: ${xhr.status} - ${detail}`));
        };
        xhr.onerror = () => reject(new Error('Network error while preparing upload'));
        xhr.ontimeout = () => reject(new Error('Timed out while preparing upload'));
        xhr.send();
    });
}

function uploadFileViaPresignedPost(apiKey, file, onProgress) {
    const signUrl = `${getBaseUrl()}/app/get_file_upload_url?${new URLSearchParams({
        filename: file.name,
    })}`;
    return xhrGetJson(signUrl, apiKey).then((signData) => {
        const postUrl = signData.url;
        const fields = signData.fields || {};
        if (!postUrl || !fields.key) {
            throw new Error('Upload service returned an invalid presigned payload');
        }

        return new Promise((resolve, reject) => {
            const formData = new FormData();
            for (const [key, value] of Object.entries(fields)) {
                formData.append(key, value);
            }
            formData.append('file', file);

            const proxyUpload = usesOwebStudioProxy();
            if (proxyUpload) {
                formData.append('x-proxy-target-url', postUrl);
            }

            const xhr = new XMLHttpRequest();
            xhr.open('POST', proxyUpload ? OWEB_STUDIO_UPLOAD_BINARY_PATH : postUrl);
            xhr.timeout = uploadTimeoutMs(file.size);

            if (onProgress) {
                xhr.upload.onprogress = (event) => {
                    if (event.lengthComputable) {
                        const percentComplete = Math.min(
                            Math.round((event.loaded / event.total) * 100),
                            FILE_UPLOAD_PENDING_PROGRESS,
                        );
                        onProgress(percentComplete);
                    }
                };
            }

            xhr.onload = () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                    onProgress?.(100);
                    resolve(`${MUAPI_CDN_PREFIX}${fields.key}`);
                    return;
                }
                reject(new Error(`Large file upload failed: ${xhr.status} - ${xhr.statusText}`));
            };
            xhr.onerror = () => reject(new Error('Network error during large file upload'));
            xhr.ontimeout = () => reject(new Error('Large file upload timed out. Please try again.'));
            xhr.send(formData);
        });
    });
}

function notifyAuthRequired(status, detail) {
    if (typeof window === 'undefined') return;
    if (status !== 401 && status !== 403) return;
    window.dispatchEvent(new CustomEvent('muapi:auth-required', { detail: { status, message: detail } }));
}

function assertRequiredPrompt(model, params) {
    if (model?.promptRequired && !String(params.prompt || '').trim()) {
        throw new Error('Prompt is required for this model.');
    }
}

function includeRequiredArrayDefaults(model, payload) {
    const defaults = {};
    for (const field of model?.required || []) {
        if (payload[field] !== undefined || model?.inputs?.[field]?.type !== 'array') continue;
        defaults[field] = [];
    }
    return Object.keys(defaults).length > 0 ? { ...defaults, ...payload } : payload;
}

async function pollForResult(requestId, key, maxAttempts = 900, interval = 2000) {
    return pollForGenerationResult({
        baseUrl: getBaseUrl(),
        requestId,
        apiKey: key,
        maxAttempts,
        interval,
        onAuthRequired: notifyAuthRequired,
    });
}

function normalizePredictionResult(submitData, result, outputUrl) {
    const requestId = submitData?.request_id || submitData?.id || result?.request_id || result?.id;
    return {
        ...result,
        ...(requestId ? { request_id: requestId } : {}),
        url: outputUrl,
        cost: result?.cost ?? submitData?.cost,
    };
}

async function blobUrlFromDataUrl(dataUrl) {
    if (typeof window === 'undefined' || !dataUrl?.startsWith('data:')) return dataUrl;
    try {
        const blob = await fetch(dataUrl).then((r) => r.blob());
        return URL.createObjectURL(blob);
    } catch {
        return dataUrl;
    }
}

async function generateViaComfyRunpod(apiKey, params, { imageMode = false } = {}) {
    const base = (clientConfig.proxyPath || '/api/comfy-runpod').replace(/\/$/, '');
    const payload = {
        model: params.model,
        prompt: params.prompt,
        aspect_ratio: params.aspect_ratio,
        duration: params.duration,
        resolution: params.resolution,
        seed: params.seed,
    };
    if (imageMode) {
        payload.image_url =
            params.image_url ||
            params.images_list?.[0] ||
            (Array.isArray(params.image_urls) ? params.image_urls[0] : undefined);
    }

    const response = await fetch(`${base}/video`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });

    const readComfyError = async (res) => {
        const errText = await res.text();
        let detail = errText.slice(0, 240);
        try {
            const parsed = JSON.parse(errText);
            if (parsed.message) detail = parsed.message;
        } catch {
            if (res.status === 504) detail = 'The server timed out waiting for the video.';
        }
        return new Error(`Comfy RunPod video failed: ${res.status} - ${detail}`);
    };

    if (!response.ok) throw await readComfyError(response);

    let data = await response.json();
    // The server submits the job and returns a job id; poll until the clip is ready
    // (Wan 14B clips take several minutes, longer than one request may stay open).
    if (data.jobId && !data.url) {
        const deadline = Date.now() + 30 * 60 * 1000;
        while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 5000));
            const poll = await fetch(`${base}/video?jobId=${encodeURIComponent(data.jobId)}`);
            if (!poll.ok) throw await readComfyError(poll);
            const next = await poll.json();
            if (next.status === 'completed' && next.url) {
                data = { ...data, ...next };
                break;
            }
        }
        if (!data.url) throw new Error('Comfy RunPod video failed: timed out after 30 minutes');
    }
    // Keep the server-returned URL (often Vercel Blob) in history — blob: object URLs die on refresh.
    const playableUrl = data.url;
    return {
        url: playableUrl,
        request_id: data.metadata?.requestId || `comfy-${Date.now()}`,
        metadata: data.metadata,
        model: data.model,
        comfyWorkflow: data.comfyWorkflow,
        cost: data.cost ?? null,
    };
}

async function generateViaVercelGateway(apiKey, params, { imageMode = false } = {}) {
    const base = (clientConfig.proxyPath || '/api/vercel-gateway').replace(/\/$/, '');
    const modelInfo = imageMode ? getI2VModelById(params.model) : getVideoModelById(params.model);
    const gatewayModel = modelInfo?.gatewayModel;
    if (!gatewayModel) {
        throw new Error(
            `Model "${params.model}" is not available on Vercel AI Gateway. Pick a gateway-listed model or switch the Model layer to MuAPI.`,
        );
    }
    const payload = {
        model: params.model,
        gatewayModel,
        prompt: params.prompt,
        aspect_ratio: params.aspect_ratio,
        duration: params.duration,
        resolution: params.resolution,
    };
    if (imageMode) {
        payload.image_url =
            params.image_url ||
            params.images_list?.[0] ||
            (Array.isArray(params.image_urls) ? params.image_urls[0] : undefined);
    }

    const response = await fetch(`${base}/video`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            // MuAPI workspace keys must not be sent as AI Gateway credentials; the server uses
            // AI_GATEWAY_API_KEY, Vercel OIDC, or an optional x-ai-gateway-key BYOK header.
            ...(clientConfig.gatewayApiKey
                ? { 'x-ai-gateway-key': clientConfig.gatewayApiKey }
                : {}),
        },
        body: JSON.stringify(payload),
    });

    if (!response.ok) {
        const errText = await response.text();
        const isGatewayAuth =
            errText.includes('gateway_auth_failed') || errText.includes('AI Gateway auth failed');
        if (!isGatewayAuth) {
            notifyAuthRequired(response.status, errText);
        }
        let detail = errText.slice(0, 200);
        try {
            const parsed = JSON.parse(errText);
            const parts = [
                parsed.message,
                parsed.gatewayModel ? `gateway model: ${parsed.gatewayModel}` : null,
                parsed.muapiModelId ? `studio model: ${parsed.muapiModelId}` : null,
            ].filter(Boolean);
            if (parts.length) detail = parts.join(' · ');
        } catch {
            /* keep raw slice */
        }
        throw new Error(`Vercel gateway video failed: ${response.status} - ${detail}`);
    }

    const data = await response.json();
    const playableUrl = await blobUrlFromDataUrl(data.url);
    return {
        url: playableUrl,
        request_id: data.metadata?.requestId || `vercel-${Date.now()}`,
        gatewayModel: data.gatewayModel,
        metadata: data.metadata,
        model: data.model,
        cost: data.cost ?? null,
    };
}

async function submitAndPoll(endpoint, payload, key, onRequestId, maxAttempts = 60) {
    const url = `${getBaseUrl()}/api/v1/${endpoint}`;
    const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...muapiKeyHeaders(key) },
        body: JSON.stringify(payload)
    };
    let response = await fetch(url, init);
    // A warm auth check can 401, or 503 with auth_unavailable, before MuAPI
    // accepts the job. Other 503s may already have started work, so don't resubmit.
    if (response.status === 401 || response.status === 503) {
        const preview = await response.clone().text();
        if (response.status === 401 || preview.includes('auth_unavailable')) {
            response = await fetch(url, init);
        }
    }
    if (!response.ok) {
        const errText = await response.text();
        notifyAuthRequired(response.status, errText);
        throw new Error(`API Request Failed: ${response.status} ${response.statusText} - ${errText.slice(0, 800)}`);
    }
    const submitData = await response.json();
    const requestId = submitData.request_id || submitData.id;
    if (!requestId) return submitData;
    if (onRequestId) onRequestId(requestId);
    const result = await pollForResult(requestId, key, maxAttempts);
    const outputUrl = extractGenerationOutputUrl(result);
    return normalizePredictionResult(submitData, result, outputUrl);
}

export async function generateImage(apiKey, params) {
    const modelInfo = getModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    const payload = {
        ...buildSupplementalInputPayload(modelInfo, params),
        prompt: params.prompt
    };
    if (modelInfo) Object.assign(payload, buildImageSizePayload(modelInfo, params.aspect_ratio));
    else if (params.aspect_ratio) payload.aspect_ratio = params.aspect_ratio;
    if (params.resolution) payload.resolution = params.resolution;
    if (params.quality) payload.quality = params.quality;
    if (params.image_url) { 
        payload.image_url = params.image_url; 
        payload.strength = params.strength || 0.6; 
    } else if (params.images_list) {
        payload.images_list = params.images_list;
    } else {
        payload.image_url = null;
    }
    if (params.seed && params.seed !== -1) payload.seed = params.seed;
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 60);
}

export async function generateI2I(apiKey, params) {
    const modelInfo = getI2IModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    const imageField = modelInfo?.imageField || 'image_url';
    const imagesList = normalizePrimaryImageUrls(params.images_list, params.image_url);
    const inputError = getImageInputValidationError(modelInfo, 'i2i', {
        prompt: params.prompt,
        primaryImageUrls: imagesList,
        auxiliaryImageUrls: params,
    });
    if (inputError) throw new Error(inputError);
    const payload = {
        ...mapReferenceParams(modelInfo, params),
        ...buildSupplementalInputPayload(modelInfo, params),
        ...buildImageInputPayload(modelInfo, 'i2i', params)
    };
    if (imagesList.length > 0) {
        if (imageField === 'images_list') payload.images_list = imagesList;
        else payload[imageField] = imagesList[0];
    }
    if (modelInfo) Object.assign(payload, buildImageSizePayload(modelInfo, params.aspect_ratio));
    else if (params.aspect_ratio) payload.aspect_ratio = params.aspect_ratio;
    if (params.resolution) payload.resolution = params.resolution;
    if (params.quality) payload.quality = params.quality;
    if (modelInfo?.inputs?.name) {
        payload.name = params.name || modelInfo.inputs.name.default;
    }
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 60);
}

export async function decomposeLayers(apiKey, params) {
    const endpoint = 'bytedance-seedream-5.0-pro-layer';
    const payload = {
        image_url: params.image_url,
        prompt: params.prompt || '',
        resolution: params.resolution || 'auto',
        output_format: params.output_format || 'png'
    };
    const result = await submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 300);
    const rawImages = result.images || result.output?.images || result.outputs || (result.url ? [result.url] : []);
    const images = Array.isArray(rawImages) ? rawImages : [rawImages];
    return { ...result, images };
}

export async function generateVideo(apiKey, params) {
    if (clientConfig.mode === 'comfy-video') {
        return generateViaComfyRunpod(apiKey, params, { imageMode: false });
    }
    if (clientConfig.mode === 'vercel-video') {
        return generateViaVercelGateway(apiKey, params, { imageMode: false });
    }
    if (getV2VModelById(params.model)) {
        return processV2V(apiKey, params);
    }
    const modelInfo = getVideoModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    const mediaCapabilities = getModelMediaCapabilities(modelInfo);
    assertRequiredPrompt(modelInfo, params);
    let payload = {
        ...mapReferenceParams(modelInfo, params),
        ...buildSupplementalInputPayload(modelInfo, params)
    };
    if (params.prompt) payload.prompt = params.prompt;
    if (params.request_id) payload.request_id = params.request_id;
    if (params.aspect_ratio) payload.aspect_ratio = params.aspect_ratio;
    if (params.duration) payload.duration = params.duration;
    if (params.resolution) payload.resolution = params.resolution;
    if (typeof params.generate_audio === 'boolean') payload.generate_audio = params.generate_audio;
    if (params.quality) payload.quality = params.quality;
    if (params.mode) payload.mode = params.mode;
    if (!mediaCapabilities.image.field && params.image_url) payload.image_url = params.image_url;
    if (!mediaCapabilities.image.field && params.images_list?.length > 0) payload.images_list = params.images_list;
    if (!mediaCapabilities.video.field && params.videos_list?.length > 0) payload.videos_list = params.videos_list;
    if (!mediaCapabilities.video.field && params.video_files?.length > 0) payload.video_files = params.video_files;
    Object.assign(payload, serializeVideoToolOptions(modelInfo, params.options));
    payload = includeRequiredArrayDefaults(modelInfo, payload);
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
}

export async function generateI2V(apiKey, params) {
    if (clientConfig.mode === 'comfy-video') {
        return generateViaComfyRunpod(apiKey, params, { imageMode: true });
    }
    if (clientConfig.mode === 'vercel-video') {
        return generateViaVercelGateway(apiKey, params, { imageMode: true });
    }
    const modelInfo = getI2VModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    assertRequiredPrompt(modelInfo, params);
    let payload = {
        ...mapReferenceParams(modelInfo, params),
        ...buildSupplementalInputPayload(modelInfo, params)
    };
    if (params.prompt) payload.prompt = params.prompt;
    if (params.aspect_ratio) payload.aspect_ratio = params.aspect_ratio;
    if (params.duration) payload.duration = params.duration;
    if (params.resolution) payload.resolution = params.resolution;
    if (typeof params.generate_audio === 'boolean') payload.generate_audio = params.generate_audio;
    if (params.quality) payload.quality = params.quality;
    if (params.mode) payload.mode = params.mode;
    if (modelInfo?.inputs?.name) {
        payload.name = params.name || modelInfo.inputs.name.default;
    }
    payload = includeRequiredArrayDefaults(modelInfo, payload);
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
}

export async function generateMarketingStudioAd(apiKey, params) {
    const endpoint = params.resolution === '1080p' ? 'sd-2-vip-omni-reference-1080p' : 'seedance-2-vip-omni-reference';
    const payload = {
        prompt: params.prompt,
        aspect_ratio: params.aspect_ratio || '16:9',
        duration: params.duration || 5,
        images_list: params.images_list || [],
        video_files: params.video_files || []
    };
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
}

const HEYGEN_TRANSLATE_MODEL_ID = 'heygen-video-translate';
const AUTOCROP_MAX_SEGMENT_SECONDS = 86400;

function stripHeyGenClientOnlyFields(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    delete payload.aspect_ratio;
    return payload;
}

async function reframeVideoWithAutocrop(apiKey, videoUrl, aspectRatio, onRequestId) {
    const payload = {
        video_url: videoUrl,
        aspect_ratio: aspectRatio,
        start_time: 0,
        end_time: AUTOCROP_MAX_SEGMENT_SECONDS,
    };
    return submitAndPoll('autocrop', payload, apiKey, onRequestId, 900);
}

async function finalizeHeyGenTranslateResult(apiKey, params, translateResult) {
    const reframeAspect = resolveHeyGenOutputAspectRatio(params);
    if (!reframeAspect || !translateResult?.url) {
        return translateResult;
    }
    const reframed = await reframeVideoWithAutocrop(
        apiKey,
        translateResult.url,
        reframeAspect,
        params.onRequestId,
    );
    const outputUrl = reframed?.url || extractGenerationOutputUrl(reframed);
    if (!outputUrl) {
        throw new Error('Autocrop reframe completed but returned no video URL.');
    }
    return {
        ...translateResult,
        url: outputUrl,
        request_id: reframed?.request_id || reframed?.id || translateResult.request_id,
        metadata: {
            ...(translateResult.metadata || {}),
            reframe: {
                tool: 'autocrop',
                aspect_ratio: reframeAspect,
            },
        },
    };
}

async function processV2VViaHeygenGateway(apiKey, params) {
    const modelId = params.model;
    if (modelId !== 'heygen-video-translate') {
        throw new Error(
            'HeyGen gateway only supports Video Translate. Switch to MuAPI for other video tools.',
        );
    }
    const modelInfo = getV2VModelById(modelId);
    const payload = stripHeyGenClientOnlyFields({
        ...buildSupplementalInputPayload(modelInfo, params),
        ...buildVideoToolPayload(modelInfo, params),
        ...mapReferenceParams(modelInfo, params),
    });
    const response = await fetch(`${getHeygenGatewayBaseUrl()}/v2v`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey),
        },
        body: JSON.stringify({ modelId, params: payload }),
    });
    if (!response.ok) {
        const errText = await response.text();
        notifyAuthRequired(response.status, errText);
        let detail = errText.slice(0, 240);
        try {
            const parsed = JSON.parse(errText);
            if (parsed.message) detail = parsed.message;
        } catch {
            /* keep slice */
        }
        throw new Error(`HeyGen video translate failed: ${response.status} - ${detail}`);
    }
    const data = await response.json();
    if (!data?.url) {
        throw new Error('HeyGen gateway returned no video URL');
    }
    const requestId = data.request_id || data.id;
    if (params.onRequestId && requestId) params.onRequestId(requestId);
    const translateResult = {
        url: data.url,
        request_id: requestId,
        metadata: data.metadata,
        cost: data.cost ?? null,
    };
    return finalizeHeyGenTranslateResult(apiKey, params, translateResult);
}

export async function processV2V(apiKey, params) {
    if (clientConfig.mode === 'comfy-video') {
        throw new Error('Video tools (V2V) are not available with ComfyUI on RunPod. Switch to MuAPI.');
    }
    if (clientConfig.mode === 'vercel-video') {
        throw new Error('Video tools (V2V) are not available with the Vercel AI Gateway provider. Switch to MuAPI.');
    }
    if (clientConfig.mode === 'heygen-v2v') {
        return processV2VViaHeygenGateway(apiKey, params);
    }
    const modelInfo = getV2VModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    const toolPayload = buildVideoToolPayload(modelInfo, params);
    let payload = {
        ...buildSupplementalInputPayload(modelInfo, params),
        ...toolPayload,
        ...mapReferenceParams(modelInfo, params),
    };
    if (modelInfo?.hasPrompt && params.prompt) {
        payload.prompt = params.prompt;
    }
    if (getGroupedVideoConfiguration(modelInfo?.id)) {
        for (const field of ['duration', 'aspect_ratio', 'resolution', 'quality']) {
            if (modelInfo.inputs?.[field] && params[field] !== undefined) {
                payload[field] = params[field];
            }
        }
    }
    payload = includeRequiredArrayDefaults(modelInfo, payload);
    const videoField = modelInfo?.videoField || 'video_url';
    if (!payload[videoField] && !payload.video_url) {
        throw new Error('Upload a source video before generating.');
    }
    if (modelInfo?.id === HEYGEN_TRANSLATE_MODEL_ID) {
        stripHeyGenClientOnlyFields(payload);
    }
    const translateResult = await submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
    if (modelInfo?.id === HEYGEN_TRANSLATE_MODEL_ID) {
        return finalizeHeyGenTranslateResult(apiKey, params, translateResult);
    }
    return translateResult;
}

export async function estimateVideoCost(apiKey, params, options = {}, signal) {
    const modelKind = options.modelKind || 't2v';
    let modelInfo;
    if (modelKind === 'i2v') modelInfo = getI2VModelById(params?.model);
    else if (modelKind === 'v2v') modelInfo = getV2VModelById(params?.model);
    else modelInfo = getVideoModelById(params?.model);

    const endpoint = modelInfo?.endpoint || params?.model;
    if (!endpoint) {
        throw new Error('A video model is required to estimate cost.');
    }

    let payload;
    if (modelKind === 'v2v') {
        payload = {
            ...buildSupplementalInputPayload(modelInfo, params),
            ...buildVideoToolPayload(modelInfo, params),
            ...mapReferenceParams(modelInfo, params),
        };
        if (modelInfo?.hasPrompt && params.prompt) payload.prompt = params.prompt;
    } else {
        payload = {
            ...mapReferenceParams(modelInfo, params),
            ...buildSupplementalInputPayload(modelInfo, params),
        };
        if (params.prompt) payload.prompt = params.prompt;
        if (params.aspect_ratio) payload.aspect_ratio = params.aspect_ratio;
        if (params.duration) payload.duration = params.duration;
        if (params.resolution) payload.resolution = params.resolution;
        if (params.quality) payload.quality = params.quality;
    }

    if (getGroupedVideoConfiguration(modelInfo?.id)) {
        for (const field of ['duration', 'aspect_ratio', 'resolution', 'quality']) {
            if (modelInfo.inputs?.[field] && params[field] !== undefined) {
                payload[field] = params[field];
            }
        }
    }
    payload = includeRequiredArrayDefaults(modelInfo, payload);

    const response = await fetch(`${getBaseUrl()}/api/v1/models/${endpoint}/estimate-cost`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey),
        },
        body: JSON.stringify(payload),
        signal,
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Cost estimate failed: ${response.status} ${response.statusText} - ${errText.slice(0, 100)}`);
    }

    const data = await response.json();
    if (typeof data?.cost !== 'number' || !Number.isFinite(data.cost) || data.cost < 0) {
        throw new Error('Cost estimate returned an invalid cost.');
    }
    if (typeof data.currency !== 'string' || !/^[A-Za-z]{3}$/.test(data.currency.trim())) {
        throw new Error('Cost estimate returned an invalid currency.');
    }

    return {
        cost: data.cost,
        currency: data.currency.trim().toUpperCase(),
    };
}

export { buildGenerationMetadata, formatGenerationCostLabel } from './utils/generationMetadata.js';

export async function estimateV2VCost(apiKey, params, signal) {
    if (clientConfig.mode === 'heygen-v2v') {
        const modelId = params?.model;
        if (modelId !== 'heygen-video-translate') {
            throw new Error('Select HeyGen Video Translate to estimate cost.');
        }
        const payload = buildVideoToolPayload(getV2VModelById(modelId), params);
        const response = await fetch(`${getHeygenGatewayBaseUrl()}/estimate-cost`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...muapiKeyHeaders(apiKey),
            },
            body: JSON.stringify({ modelId, params: payload }),
            signal,
        });
        if (!response.ok) {
            const errText = await response.text();
            throw new Error(`Cost estimate failed: ${response.status} ${errText.slice(0, 120)}`);
        }
        const data = await response.json();
        if (typeof data?.cost !== 'number' || !Number.isFinite(data.cost)) {
            throw new Error('Cost estimate returned an invalid cost.');
        }
        return {
            cost: data.cost,
            currency: String(data.currency || 'USD').toUpperCase(),
        };
    }

    const modelInfo = getV2VModelById(params?.model);
    const endpoint = modelInfo?.endpoint || params?.model;
    if (!endpoint) {
        throw new Error('A V2V model is required to estimate cost.');
    }

    const payload = buildVideoToolPayload(modelInfo, params);
    const response = await fetch(`${getBaseUrl()}/api/v1/models/${endpoint}/estimate-cost`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey),
        },
        body: JSON.stringify(payload),
        signal,
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Cost estimate failed: ${response.status} ${response.statusText} - ${errText.slice(0, 100)}`);
    }

    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error('Cost estimate returned invalid JSON.');
    }

    if (typeof data?.cost !== 'number' || !Number.isFinite(data.cost) || data.cost < 0) {
        throw new Error('Cost estimate returned an invalid cost.');
    }
    if (typeof data.currency !== 'string' || !/^[A-Za-z]{3}$/.test(data.currency.trim())) {
        throw new Error('Cost estimate returned an invalid currency.');
    }

    return {
        cost: data.cost,
        currency: data.currency.trim().toUpperCase(),
    };
}

export async function processRecast(apiKey, params) {
    const modelInfo = getRecastModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    const videoField = modelInfo?.videoField || 'video_url';
    const payload = { [videoField]: params.video_url };
    if (modelInfo?.imageField && params.image_url) {
        payload[modelInfo.imageField] = params.image_url;
    }
    if (modelInfo?.hasPrompt && params.prompt) {
        payload.prompt = params.prompt;
    }
    if (params.aspect_ratio) {
        payload.aspect_ratio = params.aspect_ratio;
    }
    if (params.character_orientation) {
        payload.character_orientation = params.character_orientation;
    }
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
}

export async function processMotionControl(apiKey, params) {
    const model = params.model || 'seedance-2.5-motion-control';
    const mode = params.mode || 'motion_transfer';
    const internalPrompt = mode === 'objects_swap'
        ? "Keep the rest of the scene as filmed, swap the characters, products, or clothes with the reference images."
        : "Extract motion from the reference video and rebuild the scene with the new characters and assets, preserving the original motion, choreography, and camera movements.";

    const userPrompt = String(params.prompt || '').trim();
    const finalPrompt = userPrompt ? `${internalPrompt} ${userPrompt}` : internalPrompt;

    let imagesList = [];
    if (Array.isArray(params.images_list)) {
        imagesList = params.images_list;
    } else if (params.images) {
        imagesList = Array.isArray(params.images) ? params.images : [params.images];
    } else if (params.image_url) {
        imagesList = [params.image_url];
    }

    let duration = Number(params.duration) || 5;

    const payload = {
        video_url: params.video_url,
        images_list: imagesList,
        aspect_ratio: params.aspect_ratio || '16:9',
        duration: duration,
        generate_audio: !!params.generate_audio,
        prompt: finalPrompt
    };

    if (model === 'seedance-2-motion-control') {
        if (payload.duration > 15) payload.duration = 15;
        if (payload.duration < 4) payload.duration = 4;
        if (payload.images_list.length > 9) payload.images_list = payload.images_list.slice(0, 9);
        payload.quality = params.quality === 'basic' ? 'basic' : 'high';
        if (params.seed !== undefined && params.seed !== -1) payload.seed = Number(params.seed);
    } else {
        if (payload.duration > 30) payload.duration = 30;
        if (payload.duration < 4) payload.duration = 4;
        if (payload.images_list.length > 30) payload.images_list = payload.images_list.slice(0, 30);
        payload.high_bitrate = !!params.high_bitrate;
        if (params.seed !== undefined && params.seed !== -1) payload.seed = Number(params.seed);
    }

    return submitAndPoll(model, payload, apiKey, params.onRequestId, 900);
}

export async function processLipSync(apiKey, params) {
    const modelInfo = getLipSyncModelById(params.model);
    const endpoint = modelInfo?.endpoint || params.model;
    const payload = {};
    if (params.audio_url) payload.audio_url = params.audio_url;
    if (params.image_url) payload.image_url = params.image_url;
    if (params.video_url) payload.video_url = params.video_url;
    if (modelInfo?.hasPrompt) payload.prompt = params.prompt || '';
    if (params.resolution) payload.resolution = params.resolution;
    if (params.seed !== undefined && params.seed !== -1) payload.seed = params.seed;
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
}

export async function estimateAudioCost(apiKey, params, signal) {
    if (clientConfig.mode === 'elevenlabs-audio') {
        const modelId = params?._modelId || params?.model;
        if (!modelId || !String(modelId).startsWith('elevenlabs-')) {
            throw new Error('Select an ElevenLabs audio model to estimate cost.');
        }
        const payload = {};
        const skipKeys = ['_modelId', 'onRequestId', 'model'];
        for (const key in params || {}) {
            if (!skipKeys.includes(key) && params[key] !== undefined && params[key] !== null) {
                payload[key] = params[key];
            }
        }
        const response = await fetch(`${getElevenlabsGatewayBaseUrl()}/estimate-cost`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...muapiKeyHeaders(apiKey),
            },
            body: JSON.stringify({ modelId, params: payload }),
            signal,
        });
        if (!response.ok) {
            const errText = await response.text();
            throw new Error(`Cost estimate failed: ${response.status} ${errText.slice(0, 120)}`);
        }
        const data = await response.json();
        if (typeof data?.cost !== 'number' || !Number.isFinite(data.cost)) {
            throw new Error('Cost estimate returned an invalid cost.');
        }
        return {
            cost: data.cost,
            currency: String(data.currency || 'USD').toUpperCase(),
        };
    }

    const modelId = params?._modelId || params?.model;
    const modelInfo = getAudioModelById(modelId);
    const endpoint = modelInfo?.endpoint || modelId;
    if (!endpoint) {
        throw new Error('An audio model is required to estimate cost.');
    }

    const payload = {};
    const skipKeys = ['_modelId', 'onRequestId', 'model'];
    for (const key in params || {}) {
        if (!skipKeys.includes(key) && params[key] !== undefined && params[key] !== null) {
            payload[key] = params[key];
        }
    }

    const response = await fetch(`${getBaseUrl()}/api/v1/models/${endpoint}/estimate-cost`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey),
        },
        body: JSON.stringify(payload),
        signal,
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Cost estimate failed: ${response.status} ${errText.slice(0, 120)}`);
    }

    const data = await response.json();
    if (typeof data?.cost !== 'number' || !Number.isFinite(data.cost) || data.cost < 0) {
        throw new Error('Cost estimate returned an invalid cost.');
    }
    if (typeof data.currency !== 'string' || !/^[A-Za-z]{3}$/.test(data.currency.trim())) {
        throw new Error('Cost estimate returned an invalid currency.');
    }

    return {
        cost: data.cost,
        currency: data.currency.trim().toUpperCase(),
    };
}

async function generateAudioViaElevenlabsGateway(apiKey, params) {
    const modelId = params._modelId || params.model;
    const payload = {};
    const skipKeys = ['_modelId', 'onRequestId'];
    for (const key in params) {
        if (!skipKeys.includes(key) && params[key] !== undefined && params[key] !== null) {
            payload[key] = params[key];
        }
    }
    const response = await fetch(`${getElevenlabsGatewayBaseUrl()}/generate`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey),
        },
        body: JSON.stringify({ modelId, params: payload }),
    });
    if (!response.ok) {
        const errText = await response.text();
        notifyAuthRequired(response.status, errText);
        throw new Error(`ElevenLabs audio generation failed: ${response.status} ${errText.slice(0, 160)}`);
    }
    const data = await response.json();
    if (!data?.url) {
        throw new Error('ElevenLabs gateway returned no audio URL');
    }
    return {
        url: data.url,
        id: data.id || data.request_id,
        cost: data.cost,
    };
}

export async function generateAudio(apiKey, params) {
    const modelId = params._modelId || params.model;
    if (clientConfig.mode === 'elevenlabs-audio') {
        return generateAudioViaElevenlabsGateway(apiKey, params);
    }

    const modelInfo = getAudioModelById(modelId);
    const endpoint = modelInfo?.endpoint || modelId;
    const payload = {};
    const skipKeys = ['_modelId', 'onRequestId'];
    for (const key in params) {
        if (!skipKeys.includes(key) && params[key] !== undefined && params[key] !== null) {
            payload[key] = params[key];
        }
    }
    return submitAndPoll(endpoint, payload, apiKey, params.onRequestId, 900);
}

export function uploadFile(apiKey, file, onProgress) {
    if (file.size > MUAPI_PRESIGNED_UPLOAD_MIN_BYTES) {
        if (usesOwebStudioProxy()) {
            return uploadFileViaOwebBlob(apiKey, file, onProgress).catch((blobErr) => {
                console.warn('[muapi] Vercel Blob upload failed, trying MuAPI presigned POST', blobErr);
                return uploadFileViaPresignedPost(apiKey, file, onProgress);
            });
        }
        return uploadFileViaPresignedPost(apiKey, file, onProgress);
    }
    return new Promise((resolve, reject) => {
        const url = `${getBaseUrl()}/api/v1/upload_file`;
        const formData = new FormData();
        formData.append('file', file);

        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        if (apiKey && !isPlatformManagedMuapiKey(apiKey) && !isOwebHostedClientKey(apiKey)) {
            xhr.setRequestHeader('x-api-key', apiKey);
        }
        xhr.timeout = uploadTimeoutMs(file.size);

        if (onProgress) {
            xhr.upload.onprogress = (event) => {
                if (event.lengthComputable) {
                    const percentComplete = Math.min(
                        Math.round((event.loaded / event.total) * 100),
                        FILE_UPLOAD_PENDING_PROGRESS
                    );
                    onProgress(percentComplete);
                }
            };
        }

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    const data = JSON.parse(xhr.responseText);
                    const fileUrl = data.url || data.file_url || data.data?.url;
                    if (!fileUrl) {
                        reject(new Error('No URL returned from file upload'));
                    } else {
                        onProgress?.(100);
                        resolve(fileUrl);
                    }
                } catch (e) {
                    reject(new Error('Failed to parse upload response'));
                }
            } else {
                let detail = xhr.statusText;
                try {
                    const errObj = JSON.parse(xhr.responseText);
                    detail = errObj.detail || detail;
                } catch (e) {
                    // fallback to statusText
                }
                notifyAuthRequired(xhr.status, detail);
                reject(new Error(`File upload failed: ${xhr.status} - ${detail}`));
            }
        };

        xhr.onerror = () => reject(new Error('Network error during file upload'));
        xhr.ontimeout = () => reject(new Error('File upload timed out. Please try again.'));
        xhr.send(formData);
    });
}

export async function getUserBalance(apiKey) {
    const response = await fetch(`${getBaseUrl()}/api/v1/account/balance`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        notifyAuthRequired(response.status, errText);
        throw new Error(`Failed to fetch balance: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function getTemplateWorkflows(apiKey) {
    const response = await fetch(`${getBaseUrl()}/workflow/get-template-workflows`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch template workflows: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function getUserWorkflows(apiKey) {
    const response = await fetch(`${getBaseUrl()}/workflow/get-workflow-defs`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch user workflows: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function getPublishedWorkflows(apiKey) {
    const response = await fetch(`${getBaseUrl()}/workflow/get-published-workflows`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch published workflows: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

// Agents — uses direct URL → https://api.muapi.ai/agents/...
export async function getTemplateAgents(apiKey) {
    const response = await fetch(`${getBaseUrl()}/agents/templates/agents`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch template agents: ${response.status} - ${errText.slice(0, 100)}`);
    }
    const data = await response.json();
    return Array.isArray(data) ? data : (data.agents || data.items || []);
};

export async function getUserAgents(apiKey) {
    const response = await fetch(`${getBaseUrl()}/agents/user/agents`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch user agents: ${response.status} - ${errText.slice(0, 100)}`);
    }
    const data = await response.json();
    return Array.isArray(data) ? data : (data.agents || data.items || []);
};

export async function getPublishedAgents(apiKey) {
    // MuAPI: GET /agents/featured/agents
    const response = await fetch(`${getBaseUrl()}/agents/featured/agents`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch featured agents: ${response.status} - ${errText.slice(0, 100)}`);
    }
    const data = await response.json();
    return Array.isArray(data) ? data : (data.agents || data.items || []);
};

// GET /agents/user/conversations — returns the user's chat history across all agents
export async function getUserConversations(apiKey) {
    const response = await fetch(`${getBaseUrl()}/agents/user/conversations`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch conversations: ${response.status} - ${errText.slice(0, 100)}`);
    }
    const data = await response.json();
    return Array.isArray(data) ? data : [];
};

// GET /agents/by-slug/{slug} — public agent details (works unauthenticated for
// published/template agents; x-api-key is sent for consistency but not required).
export async function getAgentBySlug(apiKey, slug) {
    const response = await fetch(`${getBaseUrl()}/agents/by-slug/${slug}`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch agent: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

// GET /agents/by-slug/{slug}/{conversationId} — chat history for one conversation.
export async function getAgentConversation(apiKey, agentSlug, conversationId) {
    const response = await fetch(`${getBaseUrl()}/agents/by-slug/${agentSlug}/${conversationId}`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch conversation: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

// POST /agents/by-slug/{slug}/chat — send a message, returns {request_id, status}
// to poll via pollAgentChatResult.
export async function sendAgentChatMessage(apiKey, agentSlug, { message, conversationId, attachments } = {}) {
    const response = await fetch(`${getBaseUrl()}/agents/by-slug/${agentSlug}/chat`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify({
            message,
            conversation_id: conversationId || null,
            attachments: attachments || null,
            stream: false
        })
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to send message: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

// Polls /api/v1/predictions/{requestId}/result until the agent turn completes.
// Unlike submitAndPoll's generic media polling, a completed agent-chat result is
// the full {conversation_id, messages, is_complete, suggestions} envelope, not a
// media URL — while processing, the endpoint doesn't surface intermediate status
// text (get_result_url_from_output only returns output_data once COMPLETED), so
// this just waits until is_complete rather than showing incremental progress.
export async function pollAgentChatResult(apiKey, requestId, { maxAttempts = 150, interval = 2000 } = {}) {
    const url = `${getBaseUrl()}/api/v1/predictions/${requestId}/result`;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        await new Promise(resolve => setTimeout(resolve, interval));
        const response = await fetch(url, {
            headers: {
                'Content-Type': 'application/json',
                ...muapiKeyHeaders(apiKey)
            }
        });
        if (response.status === 400) {
            const errBody = await response.json().catch(() => ({}));
            throw new Error(errBody?.detail?.error || 'Agent failed to respond');
        }
        if (!response.ok) {
            if (attempt === maxAttempts) throw new Error(`Poll failed: ${response.status}`);
            continue;
        }
        const data = await response.json();
        if (data.is_complete) return data;
    }
    throw new Error('Agent response timed out.');
}

// POST /agents — create a new persona agent (no skill picker in this minimal
// embedded form; skill_ids defaults to [] server-side, so the agent is created
// as a plain system-prompt-driven assistant with no extra tool skills attached).
export async function createAgent(apiKey, payload) {
    const response = await fetch(`${getBaseUrl()}/agents`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify(payload)
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to create agent: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function createWorkflow(apiKey, payload) {
    const response = await fetch(`${getBaseUrl()}/workflow/create`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify(payload)
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to create workflow: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function updateWorkflowName(apiKey, workflowId, name) {
    const response = await fetch(`${getBaseUrl()}/workflow/update-name/${workflowId}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify({ name })
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to rename workflow: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function deleteWorkflow(apiKey, workflowId) {
    const response = await fetch(`${getBaseUrl()}/workflow/delete-workflow-def/${workflowId}`, {
        method: 'DELETE',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to delete workflow: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function getWorkflowInputs(apiKey, workflowId) {
    const response = await fetch(`${getBaseUrl()}/workflow/${workflowId}/api-inputs`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch workflow inputs: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function executeWorkflow(apiKey, workflowId, inputs) {
    const response = await fetch(`${getBaseUrl()}/workflow/${workflowId}/api-execute`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify({ inputs })
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to execute workflow: ${response.status} - ${errText.slice(0, 100)}`);
    }
    const submitData = await response.json();
    const runId = submitData.run_id || submitData.id;
    if (!runId) return submitData;
    
    // Poll for results
    return await pollWorkflowResult(runId, apiKey);
};

async function pollWorkflowResult(runId, apiKey, maxAttempts = 900, interval = 2000) {
    const pollUrl = `${getBaseUrl()}/workflow/run/${runId}/api-outputs`;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        await new Promise(resolve => setTimeout(resolve, interval));
        try {
            const response = await fetch(pollUrl, {
                headers: { 'Content-Type': 'application/json', ...muapiKeyHeaders(apiKey) }
            });
            if (!response.ok) {
                if (response.status >= 500) continue;
                throw new Error(`Poll Failed: ${response.status}`);
            }
            const data = await response.json();
            const status = data.status?.toLowerCase();
            if (status === 'completed' || status === 'succeeded' || status === 'success') return data;
            if (status === 'failed' || status === 'error') throw new Error(`Workflow failed: ${data.error || 'Unknown error'}`);
        } catch (error) {
            if (attempt === maxAttempts) throw error;
        }
    }
    throw new Error('Workflow timed out after polling.');
};

export async function getAllNodeSchemas(apiKey, workflowId) {
    const response = await fetch(`${getBaseUrl()}/workflow/${workflowId}/node-schemas`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch node schemas: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function getWorkflowData(apiKey, workflowId) {
    const response = await fetch(`${getBaseUrl()}/workflow/get-workflow-def/${workflowId}`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch workflow data: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
};

export async function getNodeSchemas(apiKey, workflowId) {
    const response = await fetch(`${getBaseUrl()}/workflow/${workflowId}/api-node-schemas`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch node schemas: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function runSingleNode(apiKey, workflowId, nodeId, payload) {
    const response = await fetch(`${getBaseUrl()}/workflow/${workflowId}/node/${nodeId}/run`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify(payload)
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to run single node: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function deleteNodeRun(apiKey, nodeRunId) {
    const response = await fetch(`${getBaseUrl()}/workflow/node-run/${nodeRunId}`, {
        method: 'DELETE',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to delete node run: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function getNodeStatus(apiKey, runId) {
    const response = await fetch(`${getBaseUrl()}/workflow/run/${runId}/status`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to get node status: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

/**
 * Handle proxy requests centralizing communication logic with MuAPI.
 * This is used by the server-side entry points.
 */
export async function handleProxyRequest(prefix, path, method, headers, body, apiKey) {
    const url = `${getBaseUrl()}/${prefix}/${path}`;
    
    const finalHeaders = new Headers(headers);
    finalHeaders.delete('host');
    finalHeaders.delete('connection');
    finalHeaders.delete('content-length'); // Let fetch recalculate this for safety

    if (apiKey && !isPlatformManagedMuapiKey(apiKey) && !isOwebHostedClientKey(apiKey)) {
        finalHeaders.set('x-api-key', apiKey);
    }

    try {
        const response = await fetch(url, {
            method,
            headers: finalHeaders,
            body: (method !== 'GET' && method !== 'HEAD') ? body : undefined,
            redirect: 'follow',
        });

        const contentType = response.headers.get('Content-Type') || 'application/json';
        const buffer = await response.arrayBuffer();
        
        return {
            status: response.status,
            contentType,
            data: buffer
        };
    } catch (error) {
        console.error(`MuAPI Proxy error for ${url}:`, error);
        throw error;
    }
}

/**
 * A centralized handler for Next.js API routes or middleware.
 */
export async function handleServerSideProxy(prefix, request, params, apiKey) {
    try {
        const slug = await params;
        const pathSegments = slug.path || [];
        const path = pathSegments.join('/');
        
        const method = request.method;
        let body = null;
        if (method !== 'GET' && method !== 'HEAD') {
            body = await request.arrayBuffer();
        }

        const { search } = new URL(request.url);
        const pathWithSearch = search ? `${path}${search}` : path;

        return await handleProxyRequest(
            prefix, 
            pathWithSearch, 
            method, 
            request.headers, 
            body, 
            apiKey
        );
    } catch (error) {
        console.error(`Server proxy failed:`, error);
        throw error;
    }
}

export async function calculateDynamicCost(apiKey, taskName, payload) {
    const response = await fetch(`${getBaseUrl()}/api/v1/app/calculate_dynamic_cost`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify({ task_name: taskName, payload })
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to calculate dynamic cost: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function registerAppInterest(apiKey, appName) {
    const response = await fetch(`${getBaseUrl()}/app/interest`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        },
        body: JSON.stringify({ app_name: appName })
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to register interest: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function getAppInterests(apiKey) {
    const response = await fetch(`${getBaseUrl()}/app/interests`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch interests: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

// Paginated past-generations list, scoped server-side to the calling identity
// (BYOK key or white-label session token) — see GET /api/v1/history.
export async function getHistory(apiKey, { cursor, limit = 50 } = {}) {
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    if (limit) params.set('limit', String(limit));
    const response = await fetch(`${getBaseUrl()}/api/v1/history?${params.toString()}`, {
        headers: {
            'Content-Type': 'application/json',
            ...muapiKeyHeaders(apiKey)
        }
    });
    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Failed to fetch history: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

// DELETE /api/v1/predictions/{requestId}/media — strips input/output media
// URLs from the request (S3 objects removed) and clears them from the row;
// used to back the "delete generated item" action against server-backed
// (backfilled) history lists, since removing an item from local component
// state alone doesn't touch the server record or its stored media.
export async function deleteMedia(apiKey, requestId) {
    const response = await fetch(`${getBaseUrl()}/api/v1/predictions/${requestId}/media`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...muapiKeyHeaders(apiKey) }
    });
    if (!response.ok) {
        const errText = await response.text();
        notifyAuthRequired(response.status, errText);
        throw new Error(`Failed to delete: ${response.status} - ${errText.slice(0, 100)}`);
    }
    return await response.json();
}

export async function runClipping(apiKey, params) {
    const payload = {
        video_url: params.video_url,
        num_highlights: params.num_highlights || 3,
        aspect_ratio: params.aspect_ratio || "9:16",
        return_coordinates_only: !!params.return_coordinates_only
    };
    return submitAndPoll("ai-clipping", payload, apiKey, params.onRequestId, 900);
}

export async function runMotionGraphics(apiKey, params) {
    const payload = {
        prompt: params.prompt,
        aspect_ratio: params.aspect_ratio || "16:9",
        duration_seconds: params.duration_seconds || 6,
    };
    return submitAndPoll("motion-graphics", payload, apiKey, params.onRequestId, 900);
}

export async function runMotionGraphicsEdit(apiKey, params) {
    const payload = {
        request_id: params.request_id,
        edit_prompt: params.edit_prompt,
        aspect_ratio: params.aspect_ratio || "16:9",
        duration_seconds: params.duration_seconds || 6,
    };
    return submitAndPoll("motion-graphics-edit", payload, apiKey, params.onRequestId, 900);
}

export async function upscaleImage(apiKey, { model, image_url, resolution, upscale_factor, onRequestId }) {
    let endpoint = model;
    let payload = { image_url };
    if (model === "seedvr2-image-upscale") {
        payload.resolution = resolution || "4k";
    } else if (model === "topaz-image-upscale") {
        payload.upscale_factor = Number(upscale_factor) || 2;
    } else if (model === "ai-image-upscaler") {
        endpoint = "ai-image-upscale";
    }
    return submitAndPoll(endpoint, payload, apiKey, onRequestId, 90);
}

export async function removeBackground(apiKey, { image_url, onRequestId }) {
    const endpoint = "ai-background-remover";
    const payload = { image_url };
    return submitAndPoll(endpoint, payload, apiKey, onRequestId, 90);
}

export async function expandImage(apiKey, { image_url, onRequestId }) {
    const endpoint = "ai-image-extension";
    const payload = { image_url };
    return submitAndPoll(endpoint, payload, apiKey, onRequestId, 90);
}
