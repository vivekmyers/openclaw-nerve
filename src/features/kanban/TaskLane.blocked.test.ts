import { describe, expect, it } from 'vitest';
import { blockedLast } from './TaskLane';

describe('blockedLast', () => {
  it('puts cards that wait on another task after the ready ones, keeping order', () => {
    const cards = [{ id: 'a', w: 'x' }, { id: 'b' }, { id: 'c', w: 'y' }, { id: 'd' }];
    expect(blockedLast(cards, (t: { w?: string }) => t.w).map((t) => t.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});
