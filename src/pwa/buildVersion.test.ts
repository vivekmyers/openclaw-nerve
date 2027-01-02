import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractBuildFingerprint,
  startBuildVersionWatch,
} from './buildVersion';

const SHELL_V1 = [
  '<html><head>',
  '<script type="module" src="/assets/index-AbCdEf123.js"></script>',
  '<link rel="stylesheet" href="/assets/index-XyZ987.css">',
  '</head><body></body></html>',
].join('');

const SHELL_V2 = SHELL_V1.replaceAll('AbCdEf123', 'NeW456HaSh');

function fetchReturning(body: string, ok = true): typeof fetch {
  return vi.fn(async () => ({ ok, text: async () => body } as unknown as Response));
}

describe('extractBuildFingerprint', () => {
  it('joins the hashed asset references', () => {
    expect(extractBuildFingerprint(SHELL_V1)).toBe(
      '/assets/index-AbCdEf123.js|/assets/index-XyZ987.css',
    );
  });

  it('returns null without asset references', () => {
    expect(extractBuildFingerprint('<html><head></head></html>')).toBeNull();
  });
});

describe('startBuildVersionWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not fire while the served build is unchanged', async () => {
    const onChange = vi.fn();
    startBuildVersionWatch({
      intervalMs: 1000,
      fetchImpl: fetchReturning(SHELL_V1),
      onChange,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('fires once when the served build changes', async () => {
    const fetchImpl = vi.fn(
      async () => ({ ok: true, text: async () => SHELL_V1 } as unknown as Response),
    );
    const onChange = vi.fn();
    const stop = startBuildVersionWatch({ intervalMs: 1000, fetchImpl, onChange });
    await vi.advanceTimersByTimeAsync(1000); // baseline
    fetchImpl.mockImplementation(
      async () => ({ ok: true, text: async () => SHELL_V2 } as unknown as Response),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(onChange).toHaveBeenCalledTimes(1);
    // The poll stops after firing, so no repeat calls.
    await vi.advanceTimersByTimeAsync(5000);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });

  it('ignores fetch failures and keeps watching', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const onChange = vi.fn();
    const stop = startBuildVersionWatch({ intervalMs: 1000, fetchImpl, onChange });
    await vi.advanceTimersByTimeAsync(3000);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it('ignores non-ok responses', async () => {
    const onChange = vi.fn();
    const stop = startBuildVersionWatch({
      intervalMs: 1000,
      fetchImpl: fetchReturning('restarting', false),
      onChange,
    });
    await vi.advanceTimersByTimeAsync(3000);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it('stop() prevents further polling', async () => {
    const fetchImpl = fetchReturning(SHELL_V1) as unknown as ReturnType<typeof vi.fn>;
    const onChange = vi.fn();
    const stop = startBuildVersionWatch({ intervalMs: 1000, fetchImpl: fetchImpl as unknown as typeof fetch, onChange });
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    const calls = fetchImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchImpl.mock.calls.length).toBe(calls);
    expect(onChange).not.toHaveBeenCalled();
  });
});
