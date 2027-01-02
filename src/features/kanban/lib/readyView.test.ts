import { describe, expect, it } from 'vitest';
import type { KanbanTask } from '../types';
import { readyView } from './readyView';

function task(overrides: Partial<KanbanTask> = {}): KanbanTask {
  return {
    id: 'task', title: 'A task', createdBy: 'operator', createdAt: 1, updatedAt: 2,
    version: 1, columnOrder: 0, priority: 'normal', status: 'todo', labels: [], feedback: [],
    ...overrides,
  } as KanbanTask;
}

describe('readyView', () => {
  it('calls a card with no unresolved links ready', () => {
    const view = readyView([task({ id: 'a' })]);
    expect(view.ready.map((one) => one.id)).toEqual(['a']);
    expect(view.waiting).toEqual([]);
  });

  it('readies the successor when its blocker closes, with no status edit', () => {
    const blocker = task({ id: 'blocker', title: 'First' });
    const successor = task({ id: 'next', title: 'Second', prerequisiteIds: ['blocker'] });
    expect(readyView([blocker, successor]).waiting[0]?.reason).toContain('First');
    const view = readyView([{ ...blocker, status: 'done' }, successor]);
    expect(view.ready.map((one) => one.id)).toEqual(['next']);
    expect(view.waiting).toEqual([]);
  });

  it('names unfinished blockers with their status and holds the card back', () => {
    const view = readyView([
      task({ id: 'one', title: 'One', status: 'in-progress' }),
      task({ id: 'three', prerequisiteIds: ['one'] }),
    ]);
    expect(view.ready).toEqual([]);
    expect(view.waiting[0]?.blockers).toEqual([{ id: 'one', title: 'One', status: 'in-progress' }]);
    expect(view.waiting[0]?.reason).toContain('(in-progress)');
  });

  it('holds a card back when its prerequisite is missing from the board', () => {
    const view = readyView([task({ id: 'orphan', prerequisiteIds: ['deleted'] })]);
    expect(view.ready).toEqual([]);
    expect(view.waiting[0]?.reason).toContain('not on the board');
  });

  it('keeps cyclic cards out of ready and explains the cycle', () => {
    const view = readyView([
      task({ id: 'a', title: 'Alpha', prerequisiteIds: ['b'] }),
      task({ id: 'b', title: 'Beta', prerequisiteIds: ['a'] }),
    ]);
    expect(view.ready).toEqual([]);
    expect(view.waiting.map((one) => one.id).sort()).toEqual(['a', 'b']);
    expect(view.waiting[0]?.reason).toContain('dependency cycle');
  });

  it('skips cards that are already under way or finished', () => {
    const view = readyView([
      task({ id: 'working', status: 'in-progress' }),
      task({ id: 'done', status: 'done' }),
      task({ id: 'mine', prerequisiteIds: ['done'] }),
    ]);
    expect(view.ready.map((one) => one.id)).toEqual(['mine']);
  });
});
