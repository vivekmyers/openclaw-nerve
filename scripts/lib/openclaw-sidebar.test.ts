import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSidebar } from './openclaw-sidebar.js';

describe('OpenClaw sidebar installation', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nerve-sidebar-'));
    vi.stubEnv('PATH', dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    writeFileSync(join(dir, 'openclaw'), `#!/bin/sh
case "$1 $2" in
  'plugins list') echo "$LISTING" ;;
  'config get') echo "$POLICY"; exit "\${POLICY_STATUS:-0}" ;;
  'plugins install')
    : > "$PATH/attempted"
    [ "$#" = 3 ] && [ -f "$3/openclaw.plugin.json" ] && [ -f "$3/dist/control-ui/index.js" ] || exit 2
    exit "\${INSTALL_STATUS:-0}" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    vi.stubEnv('LISTING', '{"plugins":[]}');
    vi.stubEnv('POLICY', '{}');
    vi.stubEnv('POLICY_STATUS', '0');
    vi.stubEnv('INSTALL_STATUS', '0');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('installs from the bundled package on a gateway without plugin settings', () => {
    vi.stubEnv('POLICY', '{"ok":false,"error":{"message":"Config path is valid but unset: plugins. The runtime default applies."}}');
    vi.stubEnv('POLICY_STATUS', '1');
    expect(installSidebar()).toBe(true);
    expect(existsSync(join(dir, 'attempted'))).toBe(true);
  });

  it.each([true, false])('preserves a discovered installation with enabled=%s', enabled => {
    vi.stubEnv('LISTING', JSON.stringify({ plugins: [{ id: 'nerve', enabled }] }));
    expect(installSidebar()).toBe(enabled);
    expect(existsSync(join(dir, 'attempted'))).toBe(false);
  });

  it.each([
    { enabled: false }, { entries: { nerve: { enabled: false } } }, { deny: ['nerve'] }, { allow: ['workboard'] },
  ])('does not undo an explicit policy: %j', policy => {
    vi.stubEnv('POLICY', JSON.stringify(policy));
    expect(installSidebar()).toBe(false);
    expect(existsSync(join(dir, 'attempted'))).toBe(false);
  });

  it.each(['unexpected output', '{"plugins":[null]}'])('does not guess when discovery failed: %s', listing => {
    vi.stubEnv('LISTING', listing);
    expect(installSidebar()).toBe(false);
    expect(existsSync(join(dir, 'attempted'))).toBe(false);
  });

  it('does not treat config read failures as an unset plugin policy', () => {
    vi.stubEnv('POLICY_STATUS', '1');
    vi.stubEnv('POLICY', '{"ok":false,"error":{"message":"Permission denied"}}');
    expect(installSidebar()).toBe(false);
    expect(existsSync(join(dir, 'attempted'))).toBe(false);
  });

  it('leaves a missing CLI to the operator', () => {
    rmSync(join(dir, 'openclaw'));
    expect(installSidebar()).toBe(false);
  });

  it('reports a failed or declined OpenClaw prompt instead of enabling framing', () => {
    vi.stubEnv('INSTALL_STATUS', '1');
    expect(installSidebar()).toBe(false);
    expect(existsSync(join(dir, 'attempted'))).toBe(true);
  });
});
