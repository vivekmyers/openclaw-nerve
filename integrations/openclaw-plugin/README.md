# Nerve in the OpenClaw sidebar

The `nerve` plugin adds **Pages → Nerve** to OpenClaw's Control UI. It opens your running Nerve server in a frame. It doesn't start Nerve, proxy traffic or sign you in. You can still use Nerve in a separate tab.

## Install on the gateway host

Use the account and OpenClaw profile that own the gateway. The plugin declares OpenClaw **2026.11.10 or later**; use a current CLI and Control UI with plugin pages and navigation support.

- **New setup:** in `npm run setup`, choose a local OpenClaw gateway. In Advanced Settings, answer **Yes** to the sidebar question (default **No**). Review OpenClaw's local source and capability prompts. If setup offers to allow framing, agree only if the displayed origin is exactly where you open the Control UI. Otherwise configure it below.
- **Existing setup:** from the Nerve checkout after `npm ci`, run `npm run sidebar:install` in a terminal. This runs only the plugin step, not the wizard. It does not edit Nerve's `.env` or restart either service.
- **Remote gateway or no Nerve checkout on that host:** copy this whole plugin directory, including `dist/control-ui/` and `assets/`, to the gateway host. After checking `openclaw plugins inspect nerve` and your plugin policy, use `openclaw plugins install ./openclaw-plugin` there if the plugin is absent and permitted. No build or dependency install is needed for this directory.

Both Nerve commands delegate installation to `openclaw plugins install` using the local package. OpenClaw may activate it immediately on a running gateway, or save it for the next start. Follow the CLI's message, then reload the Control UI. Nerve never passes `--force` or accepts capabilities for you. A repeat run keeps the installed copy and its settings, even if this checkout is newer. Disabled or excluded plugins stay that way. A missing CLI, failed inspection, declined prompt or failed install leaves the sidebar step incomplete; the wizard can still configure standalone Nerve. The standalone install command exits nonzero in those cases.

Neither dependency installation, `npm run update`, nor unattended setup (`--defaults`, `--access-mode`, `--check`) installs or upgrades the plugin. `install.sh` only offers it when it runs the interactive wizard for a local OpenClaw gateway. Remote and Hermes setup skip it. The bundled agent skills are separate.

## Configure the two addresses

**1. Which site may frame Nerve?** On the **Nerve host**, allow only the trusted **Control UI origin** in Nerve's `.env`. For example, if you browse to `http://127.0.0.1:18789/chat`:

```dotenv
NERVE_FRAME_ANCESTORS=http://127.0.0.1:18789
```

Use the browser's scheme, hostname and non-default port, without a path or trailing slash. `localhost` and `127.0.0.1` are different. Separate multiple trusted origins with spaces. Never use `*`. Restart Nerve after editing `.env`. By default, Nerve allows only its own origin to frame it. This is separate from `ALLOWED_ORIGINS`, `CSP_CONNECT_EXTRA` and `gateway.controlUi.allowedOrigins`.

**2. Where can the browser reach Nerve?** On the **gateway host**, optionally set a trusted Nerve base URL for all viewers. For example, with Control UI at `https://gateway.example.ts.net` and Nerve on port 3443 of the same host:

```sh
openclaw config set plugins.entries.nerve.config.url https://gateway.example.ts.net:3443/
```

Use `NERVE_FRAME_ANCESTORS=https://gateway.example.ts.net` in this example. Don't include credentials, query parameters, fragments or tokens in the URL. Use HTTPS for remote access and keep both services on the same site when using Nerve authentication. Review any reload instructions from OpenClaw.

The configured URL wins. If it's empty or the gateway method is unavailable, the plugin checks the browser's saved `nerve-plugin:url`, then uses the Control UI's scheme and hostname on port `3443` for `*.ts.net`, otherwise `http://127.0.0.1:3080/`. **Loopback is the viewer's computer**, not necessarily the gateway. A nonstandard port, Tailscale Serve on port 443 or a different host may require an explicit URL.

## Pinning and appearance

The plugin registers a page and navigation item. On first activation it waits briefly for saved shortcuts, then tries to pin Nerve once using OpenClaw's sidebar API. It records the attempt in this browser for this Control UI origin. Unpinning won't trigger another attempt there. Another browser, a different origin or cleared site data can cause a new attempt. With storage blocked or no pin API, pin manually: open **Pages** and drag **Nerve** onto the icon rail. Right-click or long-press a shortcut to unpin it. Pinning isn't part of CLI installation.

By default, the frame follows Control UI light/dark mode with `?theme=palette-openclaw-light` or `?theme=palette-openclaw`. Switching mode reloads the frame. This choice lasts for the tab and doesn't replace Nerve's saved theme. To use Nerve's own theme:

```sh
openclaw config set plugins.entries.nerve.config.matchTheme false --strict-json
```

Open a fresh Control UI tab after the change to avoid the old tab's session theme.

## Troubleshooting

- **No page:** run `openclaw plugins inspect nerve` on the gateway host. Check the active profile, version, enablement and plugin policy. If you intend to undo a disable, review `openclaw plugins enable nerve` and its prompts. Check the gateway has loaded the plugin and refresh the Control UI. If only the shortcut is missing, use **Pages**.
- **Nerve is not reachable:** open the Nerve URL and its `/health` endpoint from the same browser. Check the host, port, certificate and any mixed-content or proxy warnings. After correcting the address reload the Control UI; after starting Nerve choose **Retry**.
- **Blank frame:** check the browser console. For `frame-ancestors` or `X-Frame-Options`, verify the exact Control UI origin, restart Nerve and check for stricter proxy headers. For `frame-src` or `connect-src`, check the embedding site's policy for the Nerve origin. Don't disable framing protection globally.
- **Login repeats:** Nerve's session cookie uses `SameSite=Strict`. Use the same scheme and hostname on different ports, or open Nerve directly instead of weakening authentication.

To remove the page, use `openclaw plugins disable nerve` or review `openclaw plugins uninstall nerve`. Remove any no-longer-needed origin from `NERVE_FRAME_ANCESTORS` and restart Nerve.
