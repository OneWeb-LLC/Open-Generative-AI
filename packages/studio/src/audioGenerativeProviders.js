/**
 * OWeb: filter Audio Studio models by selected model layer (MuAPI vs ElevenLabs gateway).
 */

export function filterAudioModelsForProvider(models, providerId) {
  const list = Array.isArray(models) ? models : [];
  if (providerId === "elevenlabs-gateway") {
    return list.filter((model) => String(model?.id ?? "").startsWith("elevenlabs-"));
  }
  return list;
}

export function formatAudioPickerCostLabel(estimate, { freeLabel = "—" } = {}) {
  if (!estimate || typeof estimate.cost !== "number" || !Number.isFinite(estimate.cost)) {
    return freeLabel;
  }
  const currency = String(estimate.currency ?? "USD").toUpperCase();
  if (currency === "CREDITS" || currency === "CR") {
    const credits = Math.round(estimate.cost * 100) / 100;
    return `${credits} cr`;
  }
  if (currency === "USD") {
    return `~$${estimate.cost.toFixed(estimate.cost < 0.01 ? 4 : 2)}`;
  }
  return `${estimate.cost} ${currency}`;
}
