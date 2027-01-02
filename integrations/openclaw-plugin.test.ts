// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import plugin from './openclaw-plugin/dist/control-ui/index.js';

function activate(config: { url?: string; matchTheme?: boolean } = {}, pinned = false) {
  let page!: { mount: (container: HTMLElement, context: { host: object }) => { dispose: () => void } };
  const host = {
    connection: { connected: true },
    request: async () => config,
    ui: {
      registerPage: (entry: typeof page) => { page = entry; return () => {}; },
      registerNavigation: () => () => {},
      isNavigationPinned: () => pinned,
      pinNavigation: () => { pinned = true; },
    },
  };
  const dispose = plugin.activate(host);
  return {
    dispose,
    pinned: () => pinned,
    unpin: () => { pinned = false; },
    mount: () => page.mount(document.body, { host }),
  };
}

describe('Nerve Control UI page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({}));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    delete document.documentElement.dataset.themeMode;
  });

  it('pins once, then respects removal across activations', () => {
    const first = activate();
    vi.runAllTimers();
    expect(first.pinned()).toBe(true);
    first.unpin();
    vi.advanceTimersByTime(30_000);
    expect(first.pinned()).toBe(false);
    first.dispose();
    const next = activate();
    vi.runAllTimers();
    expect(next.pinned()).toBe(false);
    next.dispose();
  });

  it('respects an existing shortcut removed while the Control UI starts', () => {
    const entry = activate({}, true);
    entry.unpin();
    vi.runAllTimers();
    expect(entry.pinned()).toBe(false);
    entry.dispose();
  });

  it('does not pin after unload or without storage for the user choice', () => {
    const first = activate();
    first.dispose();
    vi.runAllTimers();
    expect(first.pinned()).toBe(false);
    vi.stubGlobal('localStorage', undefined);
    const next = activate();
    vi.runAllTimers();
    expect(next.pinned()).toBe(false);
    next.dispose();
  });

  it.each([
    [{}, 'dark', 'http://127.0.0.1:3080/?theme=palette-openclaw'],
    [{ url: 'https://nerve.example.org' }, 'light', 'https://nerve.example.org/?theme=palette-openclaw-light'],
    [{ url: 'https://nerve.example.org', matchTheme: false }, 'dark', 'https://nerve.example.org/'],
  ] as const)('opens %j in %s mode', async (config, mode, expected) => {
    document.documentElement.dataset.themeMode = mode;
    const entry = activate(config);
    const view = entry.mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('iframe')?.src).toBe(expected);
    view.dispose();
    entry.dispose();
  });

  it.each(['not a URL', 'javascript:alert(1)', 'https://user:pass@example.org/'])('rejects unsafe or malformed addresses', async url => {
    const entry = activate({ url });
    const view = entry.mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.body.textContent).toContain('Invalid Nerve address');
    expect(document.querySelector('iframe')?.hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    view.dispose();
    entry.dispose();
  });
});
