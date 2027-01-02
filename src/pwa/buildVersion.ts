/**
 * Detects a new served build while this window stays open.
 *
 * The service worker update check only runs hourly and on visibilitychange,
 * so a window that sits open and visible (the desktop app, a pinned tab)
 * kept an old bundle for up to an hour after a rebuild. This watcher polls
 * the served shell for its hashed asset names and reports when they change,
 * so a running window either hot-reloads or shows the update notice within
 * about a minute.
 *
 * The baseline comes from a fetch, not from this document: lazy chunks can
 * inject extra /assets/ links into the live head, which would corrupt a
 * document-derived fingerprint.
 */

export interface BuildVersionWatchOptions {
  intervalMs?: number;
  fetchImpl?: typeof fetch;
  /** Called once when the served build differs from the one this page loaded. */
  onChange: () => void;
}

const DEFAULT_INTERVAL_MS = 60 * 1000;
const ASSET_REF_PATTERN = /\/assets\/[A-Za-z0-9._-]+\.(?:js|css)/g;

/** Hashed asset references are the build's fingerprint. */
export function extractBuildFingerprint(html: string): string | null {
  const refs = html.match(ASSET_REF_PATTERN);
  if (!refs || refs.length === 0) return null;
  return refs.join('|');
}

/**
 * Starts polling. The first successful fetch establishes the baseline without
 * firing; a later fetch that differs fires `onChange` once and stops the poll
 * (the page either reloads onto the new build or shows the notice, and the
 * reload resets the baseline).
 *
 * Returns a stop function. Fetch failures (offline, server restarting) are
 * ignored and retried on the next tick.
 */
export function startBuildVersionWatch(options: BuildVersionWatchOptions): () => void {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const doFetch = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let baseline: string | null = null;
  let stopped = false;

  const timer = window.setInterval(() => {
    void check();
  }, intervalMs);
  void check();

  async function check(): Promise<void> {
    if (stopped) return;
    let fingerprint: string | null = null;
    try {
      const response = await doFetch('/', { cache: 'no-store' });
      if (!response.ok) return;
      fingerprint = extractBuildFingerprint(await response.text());
    } catch {
      return; // Offline or restarting; the next tick retries.
    }
    if (fingerprint === null || stopped) return;
    if (baseline === null) {
      baseline = fingerprint;
      return;
    }
    if (fingerprint !== baseline) {
      stopped = true;
      window.clearInterval(timer);
      options.onChange();
    }
  }

  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}
