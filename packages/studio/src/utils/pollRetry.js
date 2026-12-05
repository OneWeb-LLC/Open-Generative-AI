/** How many auth-shaped poll responses to absorb before failing the job. */
export const STUDIO_POLL_AUTH_RETRY_LIMIT = 4;

/**
 * Image polls hit the studio proxy every couple of seconds. A single 401/403
 * from a busy auth check must not abort a job MuAPI is still rendering.
 * @param {{ status: number, detail?: string, authFailures: number, attempt: number, maxAttempts: number }} input
 * @returns {{ retry: boolean, authFailures: number }}
 */
export function generationPollRetry(input) {
  const detail = String(input.detail ?? "");
  const authLimited =
    input.status === 401 ||
    input.status === 403 ||
    (input.status === 503 && detail.includes("auth_unavailable"));

  if (authLimited) {
    const authFailures = input.authFailures + 1;
    return {
      retry: authFailures <= STUDIO_POLL_AUTH_RETRY_LIMIT && input.attempt < input.maxAttempts,
      authFailures,
    };
  }

  if (input.status >= 500 && input.attempt < input.maxAttempts) {
    return { retry: true, authFailures: input.authFailures };
  }

  return { retry: false, authFailures: input.authFailures };
}
