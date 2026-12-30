import { describe, expect, it } from 'vitest';
import { recommendedAgents } from './recommendedAgents';

const agents = ['main', 'nexus', 'ledger', 'designer', 'forge', 'iris'].map((id) => ({ id, name: id, letters: id[0] }));

describe('recommendedAgents', () => {
  it('starts with a compact shortlist and excludes the root', () => {
    expect(recommendedAgents(agents, '').map(({ id }) => id)).toEqual(['nexus', 'forge', 'ledger']);
  });
  it('ranks task specialties immediately', () => {
    expect(recommendedAgents(agents, 'fix react bug')[0].id).toBe('forge');
    expect(recommendedAgents(agents, 'invoice payment')[0].id).toBe('ledger');
    expect(recommendedAgents(agents, 'design dashboard')[0].id).toBe('designer');
  });
  it('prioritizes explicit names and ignores punctuation and case', () => {
    expect(recommendedAgents(agents, 'IRIS: fix this')[0].id).toBe('iris');
  });
  it('keeps the selected agent visible without changing it', () => {
    expect(recommendedAgents(agents, 'react bug', 'agent:ledger').map(({ id }) => id)).toEqual(['ledger', 'forge']);
  });
  it('handles empty rosters and unknown tasks deterministically', () => {
    expect(recommendedAgents([], 'anything')).toEqual([]);
    expect(recommendedAgents(agents, 'unrecognized')).toEqual(recommendedAgents(agents, ''));
  });
});

describe('recommendedAgents coordinator fallback', () => {
  it('leads with the coordinator, not alphabetical order, when nothing matches', () => {
    const agents = ['advocate', 'aegis', 'compass', 'forge', 'nexus'].map((id) => ({ id, name: id } as never));
    expect(recommendedAgents(agents, '').map((a: { id: string }) => a.id)).toEqual(['nexus', 'forge', 'compass']);
  });
});
