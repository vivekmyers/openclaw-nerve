import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { info, success, warn } from './banner.js';

const pluginDir = fileURLToPath(new URL('../../integrations/openclaw-plugin/', import.meta.url));

/** Read the CLI's effective profile, including plugins installed outside extensions/. */
function inspect(args: string[]) {
  const result = spawnSync('openclaw', [...args, '--json'], {
    cwd: pluginDir, encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    warn('Cannot find the OpenClaw CLI or the bundled sidebar plugin. Run npm run sidebar:install on the gateway host.');
    return null;
  }
  // Do not print config or diagnostics: they may contain private settings.
  if (!result.error && result.stdout) {
    try {
      const value = JSON.parse(result.stdout);
      if (result.status === 0 && value && typeof value === 'object' && !Array.isArray(value) && value.ok !== false) return value;
      // An unconfigured plugins section is normal on a new gateway.
      if (result.status === 1 && value?.error?.message?.startsWith('Config path is valid but unset: plugins.')) return {};
    } catch {
      // Non-JSON output is not evidence that the plugin is absent.
    }
  }
  warn(`Cannot check OpenClaw plugin state. Run openclaw ${args.join(' ')} on the gateway host before installing.`);
  return null;
}

/** True only when the sidebar is available or installed with OpenClaw's own consent prompts. */
export function installSidebar(): boolean {
  const listing = inspect(['plugins', 'list']);
  if (!listing) return false;
  if (!Array.isArray(listing.plugins) || listing.plugins.some((plugin: { id?: unknown }) => typeof plugin?.id !== 'string')) {
    warn('Unexpected OpenClaw plugin list. Skipping the sidebar install.');
    return false;
  }
  const existing = listing.plugins.find((plugin: { id: string }) => plugin.id === 'nerve');
  if (existing) {
    if (existing.enabled !== true || existing.status === 'disabled' || existing.status === 'error') {
      warn('The Nerve plugin is disabled or unavailable. Left unchanged. Check openclaw plugins inspect nerve.');
      return false;
    }
    info('The Nerve sidebar plugin is already installed. Kept its version and settings.');
    return true;
  }

  // A disabled entry or deny rule can outlive the plugin files. A normal install
  // can re-enable that entry or change an allowlist, so check before delegating.
  const policy = inspect(['config', 'get', 'plugins']);
  if (!policy) return false;
  if ((policy.deny !== undefined && !Array.isArray(policy.deny)) ||
      (policy.allow !== undefined && !Array.isArray(policy.allow))) {
    warn('Unexpected OpenClaw plugin policy. Skipping the sidebar install.');
    return false;
  }
  if (policy.enabled === false || policy.entries?.nerve?.enabled === false || policy.deny?.includes('nerve') ||
      (policy.allow?.length && !policy.allow.includes('nerve'))) {
    warn('OpenClaw plugin settings exclude Nerve. Left them unchanged.');
    return false;
  }
  // Inherit the terminal for source and capability review. Never pass --force:
  // in addition to skipping the prompt it can replace an existing installation.
  const result = spawnSync('openclaw', ['plugins', 'install', pluginDir], { cwd: pluginDir, stdio: 'inherit' });
  if (result.status !== 0) {
    warn('Sidebar installation declined or failed. Check openclaw plugins inspect nerve before retrying.');
    return false;
  }
  success('Installed the Nerve sidebar plugin. Reload the Control UI after the gateway loads it.');
  return true;
}
