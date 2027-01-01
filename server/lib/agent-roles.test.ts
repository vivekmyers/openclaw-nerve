import { describe, expect, it, vi } from 'vitest';
import { composeRole, keywordRoute, parseRouteAnswer, purposeSection, routeTask, type AgentRole } from './agent-roles.js';

const roles: Record<string, string> = {
  forge: 'AI implementation engineer. Tooling, build infrastructure, and environment maintenance',
  compass: 'Researcher and options analyst. evidence research and options',
  advocate: 'authored-paper rebuttals. Authored-paper rebuttals: reviewer responses, the experiments behind them',
  nexus: 'Room coordinator. Routes work between agents and triages the board',
};
const readRole = (id: string): AgentRole => ({ id, role: roles[id] ?? '' });
const ids = Object.keys(roles);

describe('agent roles', () => {
  it('reads identity fields and the Purpose section, skipping comment blocks', () => {
    const identity = '# Identity\n- Name: Advocate\n- Theme: authored-paper rebuttals\n- Role: OpenClaw specialist\n';
    const agents = '<!-- x -->\n# How we work\n## Act\nblah\n# Advocate\n## Purpose\nS1 · Paper rebuttals and cold audits.\n\n## Reference\nno';
    expect(purposeSection(agents)).toBe('S1 · Paper rebuttals and cold audits.');
    expect(composeRole(identity, agents)).toBe('authored-paper rebuttals. OpenClaw specialist. S1 · Paper rebuttals and cold audits');
  });

  it('falls back to role-word overlap', () => {
    expect(keywordRoute('draft reviewer responses for the rebuttal', ids.map(readRole)).agentId).toBe('advocate');
    expect(keywordRoute('fix the build tooling', ids.map(readRole)).agentId).toBe('forge');
    expect(keywordRoute('zzz', ids.map(readRole)).agentId).toBeNull();
  });

  it('parses only listed ids', () => {
    expect(parseRouteAnswer('AGENT: **Forge**\nWHY: code', ids)).toEqual({ agentId: 'forge', reason: 'code' });
    expect(parseRouteAnswer('AGENT: nobody', ids)).toBeNull();
  });

  it('uses the model when it answers, keywords when it fails', async () => {
    const ok = vi.fn().mockResolvedValue({ status: 'ok', result: { payloads: [{ text: 'AGENT: compass\nWHY: literature survey' }] } });
    const viaModel = await routeTask({ title: 'survey prior work', agentIds: ids, rpc: ok, readRole });
    expect(ok).toHaveBeenCalledWith('agent', expect.objectContaining({ message: expect.stringContaining('- forge: AI implementation engineer') }), expect.any(Number), expect.anything());
    expect(viaModel).toMatchObject({ agentId: 'compass', source: 'model' });
    const down = vi.fn().mockRejectedValue(new Error('gateway down'));
    expect(await routeTask({ title: 'reviewer rebuttal', agentIds: ids, rpc: down, readRole })).toMatchObject({ agentId: 'advocate', source: 'keywords' });
  });
});
