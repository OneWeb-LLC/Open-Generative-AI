/**
 * Format API and studio error messages into clean, user-friendly strings.
 */
export function formatErrorMessage(err, fallback = "Generation failed") {
  if (!err) return fallback;
  let message = typeof err === 'string' ? err : (err.message || fallback);

  // If message contains JSON payload (e.g. `API Request Failed: 402 Payment Required - {...}`)
  if (message.includes('{')) {
    const jsonStart = message.indexOf('{');
    const jsonStr = message.slice(jsonStart);
    let extracted = null;
    if (jsonStr.includes('}')) {
      try {
        const data = JSON.parse(jsonStr);
        if (data.detail && typeof data.detail === 'string') {
          extracted = data.detail;
        } else if (data.error?.message && typeof data.error.message === 'string') {
          extracted = data.error.message;
        } else if (data.message && typeof data.message === 'string') {
          extracted = data.message;
        }
      } catch {
        // Truncated bodies fall through to the detail regex.
      }
    }
    // Submit errors used to keep only 100 characters, which cuts the JSON
    // before it can be parsed. The detail string is still in that fragment.
    if (!extracted) {
      const embeddedDetail = message.match(/"detail"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (embeddedDetail?.[1]) {
        extracted = embeddedDetail[1].replace(/\\"/g, '"').replace(/\\n/g, " ");
      }
    }
    // Keep the extracted text so the credit and auth heuristics below still run.
    if (extracted) message = extracted;
  }

  // Handle common HTTP error codes
  if (message.includes('402') || message.includes('INSUFFICIENT_CREDITS') || message.toLowerCase().includes('insufficient credits')) {
    return "Insufficient credits. Please top up your wallet.";
  }
  if (
    message.includes('gateway_auth_failed') ||
    message.includes('AI Gateway auth failed') ||
    message.includes('AI_GATEWAY_API_KEY')
  ) {
    return "Vercel AI Gateway auth failed. Set a valid AI_GATEWAY_API_KEY on this Vercel project (not the MuAPI key in Settings).";
  }
  if (message.includes("Comfy RunPod") || message.includes("runpod_not_configured")) {
    // Show the server's actual reason instead of always blaming the API key.
    const detail = message.replace(/^.*?Comfy RunPod video failed:\s*\d*\s*-?\s*/, "").trim();
    if (message.includes("runpod_not_configured") || /RUNPOD_API_KEY/.test(detail)) {
      return detail || "RUNPOD_API_KEY is not set on the server.";
    }
    return detail ? `Comfy on RunPod failed: ${detail}` : "Comfy on RunPod failed. Retry in a moment.";
  }
  if (message.includes('Cannot find module \'undici\'') || message.includes('Failed to download')) {
    return "Video was generated but could not be retrieved from the provider. Retry in a moment or switch to MuAPI (satellite proxy) in Settings.";
  }
  if (message.includes('401') || message.includes('403')) {
    return "Authentication failed. Please check your account session or API key.";
  }
  if (message.includes('429')) {
    return "Too many requests. Please wait a moment and try again.";
  }

  // Strip technical prefix like "API Request Failed: 500 Internal Server Error -"
  message = message.replace(/^API Request Failed: \d+ [^-]+ - /, '');

  return message.length > 150 ? message.slice(0, 147) + '...' : message;
}
