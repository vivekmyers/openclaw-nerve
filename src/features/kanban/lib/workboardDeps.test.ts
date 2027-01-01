import { describe, expect, it } from 'vitest';
import type { WorkboardCard } from './workboard';
import { inferDeps, seriesKey, triagePatches } from './workboardDeps';

let t = 0;
function card(id: string, title: string, extra: Partial<WorkboardCard> = {}): WorkboardCard {
  return { id, boardId: 'default', title, status: 'triage', priority: 'normal', labels: [], createdAt: ++t, updatedAt: t, ...extra };
}

describe('inferred Workboard dependencies', () => {
  it('chains numbered steps of one series', () => {
    const cards = [card('c1', 'Graph view: step 2 energy layout'), card('c0', 'Graph view: step 1 read links'), card('c2', 'Graph view: step 3 PR'), card('x', 'Other: step 1')];
    expect(inferDeps(cards).map(({ from, to }) => [from, to])).toEqual([['c0', 'c1'], ['c1', 'c2']]);
  });

  it('reads card ids and titles after dependency words, in the right direction', () => {
    const cards = [
      card('aaaaaaaa-1111', 'Ship the dependency graph'),
      card('bbbbbbbb-2222', 'Write the release note', { notes: 'Do this after Ship the dependency graph lands.' }),
      card('cccccccc-3333', 'Migrate links', { notes: 'This blocks bbbbbbbb.' }),
    ];
    const pairs = inferDeps(cards).map(({ from, to }) => from + '>' + to).sort();
    expect(pairs).toEqual(['aaaaaaaa-1111>bbbbbbbb-2222', 'cccccccc-3333>bbbbbbbb-2222']);
  });

  it('matches short full titles in either field and keeps dependency direction', () => {
    const cards = [
      card('a', 'Fix API'),
      card('b', 'Ship after the Fix API lands', { notes: 'This unblocks “QA”.' }),
      card('c', 'QA'),
      card('d', 'Docs', { notes: 'Waiting for: Fix API to finish.' }),
    ];
    expect(inferDeps(cards)).toEqual([
      { from: 'a', to: 'b', reason: 'title' },
      { from: 'b', to: 'c', reason: 'title' },
      { from: 'a', to: 'd', reason: 'title' },
    ]);
  });

  it('uses the longest whole title and never falls back when it is ambiguous', () => {
    const cards = [
      card('a', 'Fix API'), card('b', 'Fix API routes'),
      card('c', 'Ship', { notes: 'Depends on Fix API routes.' }),
    ];
    expect(inferDeps(cards)).toEqual([{ from: 'b', to: 'c', reason: 'title' }]);
    expect(inferDeps([...cards, card('d', 'The fix api routes')])).toEqual([]);
    expect(inferDeps([cards[0], card('e', 'Ship after Fix APIs')])).toEqual([]);
  });

  it('ignores incidental mentions, negation, unrelated steps and references across fields', () => {
    expect(inferDeps([
      card('1234abcd', 'Review'),
      card('a', 'API: step 1', { notes: 'After lunch, see #1234abcd. Not blocked by Review.' }),
      card('b', 'Docs: step 2', { notes: 'After review of the release notes. See Review.' }),
      card('c', 'Things to do after', { notes: '1234abcd' }),
    ])).toEqual([]);
  });

  it('does not close an indirect cycle through existing and suggested links', () => {
    const cards = [
      card('a', 'Build app', { notes: 'Blocks Test app' }),
      card('b', 'Test app', { notes: 'Blocks Ship app' }),
      card('c', 'Ship app', { parents: [] }),
    ];
    cards[0].parents = ['c'];
    expect(inferDeps(cards)).toEqual([{ from: 'a', to: 'b', reason: 'title' }]);
  });

  it('skips links already on the board and ones that would close a loop', () => {
    const cards = [
      card('aaaaaaaa', 'One', { parents: ['bbbbbbbb'] }),
      card('bbbbbbbb', 'Two', { notes: 'depends on aaaaaaaa' }),
    ];
    expect(inferDeps(cards)).toEqual([]);
  });

  it('groups by repo key, bracket tag or colon prefix', () => {
    expect(seriesKey('openclaw/openclaw#12: fix')).toBe('openclaw/openclaw#12');
    expect(seriesKey('[Nerve] Part 2 thing')).toBe('nerve');
    expect(seriesKey('no prefix here')).toBeUndefined();
  });

  it('writes parents only for triage cards, not on done parents, and once per pair', () => {
    const cards = [card('p', 'Plan: step 1'), card('q', 'Plan: step 2'), card('r', 'Plan: step 3', { status: 'todo' }), card('d', 'Quux: step 1', { status: 'done' }), card('e', 'Quux: step 2')];
    const deps = inferDeps(cards);
    expect(triagePatches(cards, deps).map((p) => [p.card.id, p.parents])).toEqual([['q', ['p']]]);
    expect(triagePatches(cards, deps, new Set(['p>q']))).toEqual([]);
  });

  it('never links cards owned by two different agents, but links an unowned card to any owner', () => {
    const cards = [
      card('a', 'Fix API', { agentId: 'forge' }),
      card('b', 'Ship after Fix API', { agentId: 'mint' }),
      card('c', 'Docs after Fix API', { agentId: 'forge' }),
      card('d', 'Notes after Fix API'),
    ];
    expect(inferDeps(cards).map(({ from, to }) => from + '>' + to).sort()).toEqual(['a>c', 'a>d']);
  });

  it('leaves an already-owned triage card alone and caps inferred parents', () => {
    const parents = Array.from({ length: 12 }, (_, i) => card('p' + i, 'Root ' + i));
    const notes = parents.map((p) => `needs ${p.title}`).join('. ');
    const child = card('child', 'Totals', { notes });
    const owned = card('owned', 'Picked up', { notes, agentId: 'forge' });
    const all = [...parents, child, owned];
    const patches = triagePatches(all, inferDeps(all));
    const byCard = new Map(patches.map((p) => [p.card.id, p]));
    expect(byCard.has('owned')).toBe(false);
    expect(byCard.get('child')!.added.length).toBe(8);
  });
});
