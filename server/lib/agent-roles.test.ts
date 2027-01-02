import { describe, expect, it, vi } from 'vitest';
import { KEYWORD_CONFIDENCE, buildRoutePrompt, composeRole, keywordRoute, parentheticalHints, parseRouteAnswer, purposeSection, routeTask, type AgentRole } from './agent-roles.js';

const roles: Record<string, string> = {
  forge: 'AI implementation engineer. Tooling, build infrastructure, and environment maintenance',
  compass: 'Researcher and options analyst. evidence research and options',
  advocate: 'authored-paper rebuttals. Authored-paper rebuttals: reviewer responses, the experiments behind them',
  nexus: 'Room coordinator. Routes work between agents and triages the board',
};
const readRole = (id: string): AgentRole => ({ id, role: roles[id] ?? '' });
const ids = Object.keys(roles);

// Forge as its workspace reads it for Nerve work: its role names the system it owns.
const systemRoles: Record<string, string> = {
  ...roles,
  forge: 'Nerve implementation engineer. Nerve UI bugs, the kanban board and its frontend',
};
const readSystemRole = (id: string): AgentRole => ({ id, role: systemRoles[id] ?? '' });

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

  it('parses the runner-up and confidence the model wrote', () => {
    expect(parseRouteAnswer('AGENT: forge\nALT: compass\nCONFIDENCE: 30\nWHY: maybe', ids))
      .toMatchObject({ agentId: 'forge', alternative: 'compass', confidence: 0.3, reason: 'maybe' });
    // An unlisted ALT is dropped, and a confidence over 100 clamps to certainty.
    expect(parseRouteAnswer('AGENT: **Nexus**\nALT: nobody\nCONFIDENCE: 150', ids))
      .toMatchObject({ agentId: 'nexus', alternative: undefined, confidence: 1 });
  });

  it('carries the model’s pick, its confidence and its runner-up', async () => {
    const rpc = vi.fn().mockResolvedValue({ status: 'ok', result: { payloads: [{ text: 'AGENT: compass\nALT: advocate\nCONFIDENCE: 70\nWHY: survey' }] } });
    const routed = await routeTask({ title: 'survey prior work', agentIds: ids, rpc, readRole });
    expect(routed).toMatchObject({ agentId: 'compass', source: 'model', confidence: 0.7, alternatives: [{ agentId: 'advocate' }] });
  });

  it('adds a role-word runner-up when the model names no ALT', async () => {
    const rpc = vi.fn().mockResolvedValue({ status: 'ok', result: { payloads: [{ text: 'AGENT: forge\nCONFIDENCE: 90\nWHY: build' }] } });
    const routed = await routeTask({ title: 'fix the build tooling paper', agentIds: ids, rpc, readRole });
    expect(routed).toMatchObject({ agentId: 'forge', source: 'model', confidence: 0.9 });
    expect(routed.alternatives[0]?.agentId).toBeTruthy();
    expect(routed.alternatives[0].agentId).not.toBe('forge');
  });

  it('marks the role-word fallback as a mid-confidence pick with at most one runner-up', () => {
    const kw = keywordRoute('fix the build tooling', ids.map(readRole));
    expect(kw).toMatchObject({ agentId: 'forge', source: 'keywords', confidence: KEYWORD_CONFIDENCE });
    expect(kw.alternatives.length).toBeLessThanOrEqual(1);
  });

  it('uses the model when it answers, keywords when it fails', async () => {
    const ok = vi.fn().mockResolvedValue({ status: 'ok', result: { payloads: [{ text: 'AGENT: compass\nWHY: literature survey' }] } });
    const viaModel = await routeTask({ title: 'survey prior work', agentIds: ids, rpc: ok, readRole });
    expect(ok).toHaveBeenCalledWith('agent', expect.objectContaining({ message: expect.stringContaining('- forge: AI implementation engineer') }), expect.any(Number), expect.anything());
    expect(viaModel).toMatchObject({ agentId: 'compass', source: 'model' });
    const down = vi.fn().mockRejectedValue(new Error('gateway down'));
    expect(await routeTask({ title: 'reviewer rebuttal', agentIds: ids, rpc: down, readRole })).toMatchObject({ agentId: 'advocate', source: 'keywords' });
  });

  it('reads parenthetical hints from the title and description', () => {
    expect(parentheticalHints('fix the picker (Nerve UI bug)', 'see (the server) and (Nerve UI bug)')).toEqual(['Nerve UI bug', 'the server']);
  });

  it('demotes the coordinator to a specialist that names the task’s system', () => {
    const roster = ids.map(readSystemRole);
    const demoted = keywordRoute('nexus should route the nerve ui bug card', roster, ['nexus']);
    expect(demoted.agentId).toBe('forge');
    expect(keywordRoute('the coordinator routes work between teams', roster, ['nexus']).agentId).toBe('nexus');
  });

  it('weights a system word a single role uses above a word every role shares', () => {
    const roster = ids.map(readSystemRole);
    expect(keywordRoute('the kanban board frontend', roster).agentId).toBe('forge');
  });

  it('tells the model to prefer the specialist and keeps the coordinator for no fit', () => {
    const prompt = buildRoutePrompt('fix the picker (Nerve UI bug)', 'see server/lib/agent-roles.ts', ids.map(readSystemRole), {
      attachments: [{ name: 'shot.png', mime: 'image/png' }], coordinatorIds: ['nexus'],
    });
    expect(prompt).toContain('see server/lib/agent-roles.ts');
    expect(prompt).toContain('Task hints: Nerve UI bug');
    expect(prompt).toContain('shot.png');
    expect(prompt).toContain('only when no specialist fits');
  });

  it('acceptance: a Nerve UI bug routes to Forge, a reviewer rebuttal to Advocate', async () => {
    const modelPicks = (agent: string) => vi.fn().mockResolvedValue({ status: 'ok', result: { payloads: [{ text: `AGENT: ${agent}\nWHY: fits` }] } });
    // The bug card names the system; the model leaning on the coordinator is corrected to Forge.
    const bug = await routeTask({
      title: 'auto assignment picks the wrong agent (Nerve UI bug)', description: 'see ~/nerve server/lib/agent-roles.ts',
      agentIds: ids, rpc: modelPicks('nexus'), readRole: readSystemRole,
    });
    expect(bug).toMatchObject({ agentId: 'forge' });
    const rebuttal = await routeTask({ title: 'draft reviewer rebuttal responses', agentIds: ids, rpc: modelPicks('advocate'), readRole: readSystemRole });
    expect(rebuttal).toMatchObject({ agentId: 'advocate' });
  });
});
