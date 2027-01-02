import { describe, expect, it } from 'vitest';
import { readyView } from './kanban-ready.js';
import type { KanbanTask } from './kanban-store.js';

function task(overrides: Partial<KanbanTask> = {}): KanbanTask {
  return {
    id: 'task', title: 'A task', createdBy: 'operator', createdAt: 1, updatedAt: 2,
    version: 1, columnOrder: 0, priority: 'normal', status: 'todo', labels: [], feedback: [],
    ...overrides,
  };
}

describe('readyView', () => {
  it('calls a card with no unresolved links ready', () => {
    const view = readyView([task({ id: 'a' })]);
    expect(view.ready.map((one) => one.id)).toEqual(['a']);
    expect(view.waiting).toEqual([]);
  });

  it('readies the successor as soon as its blocker closes, with no status edit', () => {
    const blocker = task({ id: 'blocker', title: 'First' });
    const successor = task({ id: 'next', title: 'Second', prerequisiteIds: ['blocker'] });
    expect(readyView([blocker, successor]).waiting[0]?.reason).toContain('First');
    const closed = readyView([{ ...blocker, status: 'done' }, successor]);
    expect(closed.ready.map((one) => one.id)).toEqual(['next']);
    expect(closed.waiting).toEqual([]);
  });

  it('keeps a card waiting and names each unfinished blocker with its status', () => {
    const view = readyView([
      task({ id: 'one', title: 'One', status: 'in-progress' }),
      task({ id: 'two', title: 'Two', status: 'review' }),
      task({ id: 'three', prerequisiteIds: ['one', 'two'] }),
    ]);
    expect(view.ready).toEqual([]);
    expect(view.waiting[0]?.blockers).toEqual([
      { id: 'one', title: 'One', status: 'in-progress' },
      { id: 'two', title: 'Two', status: 'review' },
    ]);
    expect(view.waiting[0]?.reason).toContain('(in-progress)');
  });

  it('treats cancelled links as resolved and skips finished and running cards', () => {
    const view = readyView([
      task({ id: 'gone', status: 'cancelled' }),
      task({ id: 'mine', prerequisiteIds: ['gone'] }),
      task({ id: 'working', status: 'in-progress' }),
      task({ id: 'approving', status: 'review', prerequisiteIds: ['mine'] }),
    ]);
    expect(view.ready.map((one) => one.id)).toEqual(['mine']);
    expect(view.waiting).toEqual([]);
  });

  it('holds a card back when its prerequisite is missing from the board', () => {
    const view = readyView([task({ id: 'orphan', prerequisiteIds: ['deleted'] })]);
    expect(view.ready).toEqual([]);
    expect(view.waiting[0]?.reason).toContain('deleted');
    expect(view.waiting[0]?.reason).toContain('not on the board');
  });

  it('keeps cyclic cards non-dispatchable and explains the cycle', () => {
    const view = readyView([
      task({ id: 'a', title: 'Alpha', prerequisiteIds: ['b'] }),
      task({ id: 'b', title: 'Beta', prerequisiteIds: ['a'] }),
    ]);
    expect(view.ready).toEqual([]);
    expect(view.waiting.map((one) => one.id).sort()).toEqual(['a', 'b']);
    expect(view.waiting[0]?.reason).toContain('dependency cycle');
  });

  it('does not blame a card for a cycle it is not part of, but it still waits on the cycle', () => {
    const view = readyView([
      task({ id: 'a', prerequisiteIds: ['b'] }),
      task({ id: 'b', prerequisiteIds: ['a'] }),
      task({ id: 'c', prerequisiteIds: ['a'] }),
    ]);
    const c = view.waiting.find((one) => one.id === 'c');
    expect(c?.reason).not.toContain('cycle');
    expect(c?.blockers.map((one) => one.id)).toEqual(['a']);
  });
});
