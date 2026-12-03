export const PROVIDER_SEARCH_DURATION_MS = 60_000;
export const PROVIDER_SEARCH_INTERVAL_MS = 5_000;

// Empty responses trigger another real availability request, never an invented match.
export function waitForAvailableProviders(search, signal) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const deadline = Date.now() + PROVIDER_SEARCH_DURATION_MS;
    let finished = false;
    let deadlineTimer, retryTimer, lastEmptyResult;

    function finish(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(deadlineTimer);
      clearTimeout(retryTimer);
      signal?.removeEventListener('abort', cancel);
      controller.abort();
      if (error) reject(error);
      else resolve(result);
    }

    function expire() {
      if (lastEmptyResult) finish(null, lastEmptyResult);
      else finish(Object.assign(new Error('Provider search timed out. Please try again.'), { code: 'timeout' }));
    }

    function cancel() {
      finish(signal.reason || new DOMException('Search cancelled.', 'AbortError'));
    }

    async function check() {
      if (finished) return;
      if (Date.now() >= deadline) { expire(); return; }
      try {
        const result = await search(controller.signal);
        if (finished) return;
        if (Date.now() >= deadline) { expire(); return; }
        if (result.providers.length) { finish(null, result); return; }
        lastEmptyResult = result;
        // Schedule only after completion so slow requests can never overlap.
        retryTimer = setTimeout(check, Math.min(PROVIDER_SEARCH_INTERVAL_MS, deadline - Date.now()));
      } catch (error) {
        if (!finished) finish(error);
      }
    }

    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    deadlineTimer = setTimeout(expire, PROVIDER_SEARCH_DURATION_MS);
    void check();
  });
}
