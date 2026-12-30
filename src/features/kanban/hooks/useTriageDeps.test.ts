import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkboardCard } from '../lib/workboard';
import { boardAutoLinkOn, inferPerBoard } from './useTriageDeps';

let t = 0;
function card(id: string, title: string, boardId: string): WorkboardCard {
  return { id, boardId, title, status: 'triage', priority: 'normal', labels: [], createdAt: ++t, updatedAt: t };
}

describe('per-board Auto-link', () => {
  beforeEach(() => localStorage.clear());

  it('is on for every board by default and switches per board', () => {
    expect(boardAutoLinkOn('default')).toBe(true);
    expect(boardAutoLinkOn('research')).toBe(true);
    localStorage.setItem('nerve.workboard.triageDeps.enabled:research', 'off');
    expect(boardAutoLinkOn('research')).toBe(false);
    expect(boardAutoLinkOn('default')).toBe(true);
  });

  it('keeps the old all-boards off switch as the default', () => {
    localStorage.setItem('nerve.workboard.triageDeps.enabled', 'off');
    expect(boardAutoLinkOn('ops')).toBe(false);
    localStorage.setItem('nerve.workboard.triageDeps.enabled:ops', 'on');
    expect(boardAutoLinkOn('ops')).toBe(true);
  });

  it('never links cards across boards', () => {
    const cards = [
      card('a0', 'Graph view: step 1 read links', 'default'),
      card('a1', 'Graph view: step 2 layout', 'default'),
      card('b2', 'Graph view: step 3 PR', 'research'),
    ];
    expect(inferPerBoard(cards).map(({ from, to }) => from + '>' + to)).toEqual(['a0>a1']);
  });
});
