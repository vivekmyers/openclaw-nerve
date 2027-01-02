// Nerve sidebar page for the OpenClaw Control UI: the full Nerve app in a frame,
// opened in the OpenClaw palette that matches the Control UI's light or dark mode.
const URL_KEY = 'nerve-plugin:url';

function defaultUrl() {
  const { protocol, hostname } = location;
  if (hostname.endsWith('.ts.net')) return `${protocol}//${hostname}:3443/`;
  return 'http://127.0.0.1:3080/';
}

function hostIsDark() {
  const root = document.documentElement;
  const mode = root.dataset.themeMode || root.dataset.theme || '';
  if (/light/.test(mode)) return false;
  if (/dark/.test(mode)) return true;
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim() || getComputedStyle(document.body).backgroundColor;
  const hex = bg.match(/^#([0-9a-f]{6})$/i);
  const rgb = hex ? [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) : (bg.match(/\d+/g) || [0, 0, 0]).map(Number);
  return (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 < 128;
}

async function readConfig(host) {
  try {
    if (host.connection?.connected) return (await host.request('nerve.config', {})) || {};
  } catch {
    // Older gateway or plugin backend not loaded: fall back to local defaults
  }
  return {};
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function mount(container, context) {
  const { host } = context;
  const root = el('section', 'nerve-plugin');
  const frame = el('iframe', 'nerve-plugin__frame');
  frame.title = 'Nerve';
  frame.allow = 'microphone; camera; clipboard-read; clipboard-write; fullscreen; autoplay; display-capture';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  const notice = el('div', 'nerve-plugin__notice');
  notice.hidden = true;
  root.append(frame, notice);
  container.replaceChildren(root);

  let disposed = false;
  let base = '';
  let matchTheme = true;
  let scheme = null;

  function target() {
    const url = new URL(base);
    if (matchTheme) url.searchParams.set('theme', scheme === 'dark' ? 'palette-openclaw' : 'palette-openclaw-light');
    return url.toString();
  }

  function showNotice() {
    const open = el('a', 'nerve-plugin__button', 'Open Nerve in a tab');
    open.href = base;
    open.target = '_blank';
    open.rel = 'noopener';
    const retry = el('button', 'nerve-plugin__button nerve-plugin__button--quiet', 'Retry');
    retry.type = 'button';
    retry.onclick = () => load();
    notice.replaceChildren(
      el('h2', '', 'Nerve is not reachable'),
      el('p', '', `Nothing answered at ${base}. Start Nerve, or set plugins.entries.nerve.config.url to its address.`),
      el('div', 'nerve-plugin__actions'),
    );
    notice.lastChild.append(open, retry);
    notice.hidden = false;
    frame.hidden = true;
  }

  async function load() {
    notice.hidden = true;
    try {
      await fetch(new URL('/health', base), { mode: 'no-cors', cache: 'no-store', credentials: 'include' });
    } catch {
      if (!disposed) showNotice();
      return;
    }
    if (disposed) return;
    frame.hidden = false;
    const next = target();
    if (frame.src !== next) frame.src = next;
  }

  const watcher = new MutationObserver(() => {
    const now = hostIsDark() ? 'dark' : 'light';
    if (now === scheme || !matchTheme) return;
    scheme = now;
    if (base && !frame.hidden) frame.src = target();
  });

  // Fill the whole content area: drop the host's page padding while Nerve is
  // mounted and size the frame to the visible area of <main>.
  const main = container.closest?.('main') || document.querySelector('main.content');
  const saved = main ? { padding: main.style.padding, overflow: main.style.overflow } : null;
  const fit = () => {
    if (!main) return;
    const top = root.getBoundingClientRect().top - main.getBoundingClientRect().top;
    root.style.height = `${Math.max(0, main.clientHeight - Math.max(0, top))}px`;
  };
  let resize = null;
  if (main) {
    main.style.padding = '0';
    main.style.overflow = 'hidden';
    root.classList.add('nerve-plugin--fill');
    resize = new ResizeObserver(fit);
    resize.observe(main);
    requestAnimationFrame(fit);
  }

  (async () => {
    const config = await readConfig(host);
    if (disposed) return;
    let stored = '';
    try { stored = localStorage.getItem(URL_KEY) || ''; } catch {}
    const url = URL.parse(config.url || stored || defaultUrl());
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      frame.hidden = true;
      notice.replaceChildren(
        el('h2', '', 'Invalid Nerve address'),
        el('p', '', 'Set plugins.entries.nerve.config.url to a trusted HTTP or HTTPS base URL without credentials, query or fragment.'),
      );
      notice.hidden = false;
      return;
    }
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    base = url.href;
    matchTheme = config.matchTheme !== false;
    scheme = hostIsDark() ? 'dark' : 'light';
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-theme-mode'] });
    load();
  })();

  return {
    dispose() {
      disposed = true;
      watcher.disconnect();
      resize?.disconnect();
      if (main && saved) { main.style.padding = saved.padding; main.style.overflow = saved.overflow; }
      frame.src = 'about:blank';
      root.remove();
    },
  };
}

export default {
  id: 'nerve',
  activate(host) {
    const page = { id: 'nerve', label: 'Nerve' };
    const removePage = host.ui.registerPage({ ...page, mount });
    const removeNavigation = host.ui.registerNavigation({ ...page, page: { id: page.id } });
    // Give the Control UI time to restore personal pins. Only try once: polling
    // and re-pinning would undo an unpin during startup or on a later activation.
    const key = 'nerve.plugin.pinned.v2';
    let timer;
    function pinOnce() {
      try {
        if (localStorage.getItem(key) === '1') return;
        // Without a durable marker, leave pinning to the user instead.
        localStorage.setItem(key, '1');
        if (!host.ui.isNavigationPinned(page.id)) host.ui.pinNavigation(page.id);
      } catch {
        // Storage or personal pins unavailable. Nerve remains in Pages.
      }
    }
    try {
      if (host.ui.pinNavigation && host.ui.isNavigationPinned && localStorage.getItem(key) !== '1') {
        if (host.ui.isNavigationPinned(page.id)) localStorage.setItem(key, '1');
        else timer = setTimeout(pinOnce, 4000);
      }
    } catch {
      // Keep the page usable even when browser storage is blocked.
    }
    return () => {
      clearTimeout(timer);
      removeNavigation();
      removePage();
    };
  },
};
