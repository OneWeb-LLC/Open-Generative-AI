import { resolveGatewayVideoModelStrict } from '../../../lib/ogi/gateway-video-capability.js';
import { OWEB_SOL_MODEL_IDS } from './owebSolModels.js';

const HEYGEN_TRANSLATE_MODEL_ID = 'heygen-video-translate';

/**
 * Whether a catalog model should appear in the video picker for the active Settings provider.
 * @param {{ id?: string, generativeProviders?: string[] }} model
 * @param {string} apiProviderId
 */
export function isVideoModelVisibleForApiProvider(model, apiProviderId) {
  const modelId = model?.id;
  const allowed = model?.generativeProviders;

  if (apiProviderId === 'heygen-gateway') {
    return modelId === HEYGEN_TRANSLATE_MODEL_ID;
  }

  if (apiProviderId === 'vercel-ai-gateway') {
    if (OWEB_SOL_MODEL_IDS.has(modelId)) return false;
    // Gateway mode uses explicit catalog stubs (and live gateway API extras), not the
    // full MuAPI matrix — avoids showing Seedance 1.x / extend routes that would
    // silently map to the wrong upstream model.
    return Boolean(allowed?.includes('vercel-ai-gateway'));
  }

  if (allowed?.length) {
    return allowed.includes(apiProviderId);
  }

  if (apiProviderId === 'comfy-runpod') {
    return false;
  }

  if (OWEB_SOL_MODEL_IDS.has(modelId)) {
    return false;
  }

  return true;
}

/**
 * @param {import('./modelFamilies.js').ModelPickerEntry} entry
 * @param {string} apiProviderId
 */
export function isVideoPickerEntryVisibleForApiProvider(entry, apiProviderId) {
  for (const variant of Object.values(entry.variantsByMode || {})) {
    if (variant?.model && isVideoModelVisibleForApiProvider(variant.model, apiProviderId)) {
      return true;
    }
  }
  return false;
}

/**
 * When the Model layer is Vercel AI Gateway, map a MuAPI catalog id (or grouped
 * Seedance selection) to the matching gateway stub variant instead of falling back
 * to an unrelated default like FLUX.
 *
 * @param {import('./modelFamilies.js').VideoModelCatalog} catalog
 * @param {string | null | undefined} modelId
 * @param {string} apiProviderId
 * @param {'t2v' | 'i2v' | 'v2v'} [preferredMode='t2v']
 * @returns {import('./modelFamilies.js').CatalogVariant | null}
 */
export function resolveVideoVariantForApiProvider(
  catalog,
  modelId,
  apiProviderId,
  preferredMode = 't2v',
) {
  if (!modelId || !catalog?.variantById) return null;
  const current = catalog.variantById.get(modelId);
  if (current?.model && isVideoModelVisibleForApiProvider(current.model, apiProviderId)) {
    return current;
  }

  if (apiProviderId === 'heygen-gateway') {
    return catalog.variantById.get(HEYGEN_TRANSLATE_MODEL_ID) ?? null;
  }

  if (apiProviderId !== 'vercel-ai-gateway') return null;

  const slug = resolveGatewayVideoModelStrict(modelId);
  if (!slug) return null;

  const modeOrder =
    preferredMode === 'i2v'
      ? ['i2v', 't2v']
      : preferredMode === 'v2v'
        ? ['v2v', 't2v', 'i2v']
        : ['t2v', 'i2v'];

  for (const mode of modeOrder) {
    for (const variant of catalog.variantById.values()) {
      if (variant.mode !== mode) continue;
      const model = variant.model;
      if (
        model?.gatewayModel === slug &&
        model.generativeProviders?.includes('vercel-ai-gateway')
      ) {
        return variant;
      }
    }
  }
  return null;
}
