// Sites that block servers often let the odd request through, and a busy one may answer the
// second time. One more try after a short pause, never more. Only for a blocked or busy
// answer: a timeout or a failed connection is not tried again, as it would only fail slowly.

export const RETRY_DELAY_MS = 400;

export const blockedOrBusy = (status: number) => status === 403 || status === 429 || status >= 500;

export async function retryOnce(
  attempt: () => Promise<Response>,
  delayMs = RETRY_DELAY_MS,
  // Lets a caller share one retry across several requests, or skip it when time is short.
  canRetry: () => boolean = () => true,
): Promise<Response | null> {
  const first = await attempt().catch(() => null);
  if (!first || !blockedOrBusy(first.status) || !canRetry()) return first;
  await first.body?.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, delayMs));
  return attempt().catch(() => null);
}
