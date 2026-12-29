import { it, expect, vi } from 'vitest';
import { candidates, makeDispatchTick } from './kanban-dispatch.js';
import type { KanbanTask } from './kanban-store.js';

const task: KanbanTask = { id: 'ok', creationId: 'one', status: 'todo', createdAt: 10, updatedAt: 10, createdBy: 'operator', assignee: 'agent:forge', title: 'Example', priority: 'normal', version: 1, labels: [], feedback: [], columnOrder: 0 };
const failed = { sessionKey: 'k', startedAt: 10, status: 'error' as const, error: 'Spawn failed: sessions.create unavailable during gateway startup' };

it('keeps excluded work out and starts once across readiness, overlap and a new tick owner', async () => {
  const excluded: KanbanTask[] = [
    { ...task, status: 'backlog' }, { ...task, labels: ['on-hold'] }, { ...task, description: 'Do not start' },
    { ...task, run: { ...failed, status: 'aborted' } }, { ...task, run: { ...failed, error: 'Agent run was stopped' } },
    { ...task, run: { ...failed, runId: 'ambiguous' } }, { ...task, run: { ...failed, error: 'timeout' } },
    { ...task, prerequisiteIds: ['missing'] }, { ...task, createdAt: 1 },
  ];
  expect(candidates(excluded, 5)).toEqual([]);
  let board = [...excluded, task];
  let ready = false;
  const start = vi.fn(async (t: KanbanTask) => { board = [...excluded, { ...t, status: 'in-progress' }]; });
  const owner = () => makeDispatchTick(async () => candidates(board, 5), async () => ready, start);
  await owner()();
  expect(start).not.toHaveBeenCalled();
  ready = true;
  const tick = owner();
  await Promise.all([tick(), tick()]);
  await owner()();
  expect(start).toHaveBeenCalledExactlyOnceWith(task);
});

it('requeues only a definite create rejection after cooldown', () => {
  const retry = { ...task, run: failed };
  expect(candidates([retry], 5, 30000)).toEqual([]);
  expect(candidates([retry], 5, 61000)).toEqual([retry]);
});

it('never replays Agent run was stopped, including restart cancellation', () => {
  expect(candidates([{ ...task, run: { ...failed, error: 'Agent run was stopped' } }], 5)).toEqual([]);
});

it('requires not-started proof for a gateway connection close and excludes disk moves', () => {
  const run = { ...failed, error: 'Gateway connection closed before connect completed', endedAt: 10, sessionKey: 'kanban-not-started:ok:10' };
  expect(candidates([{ ...task, run }], 5)).toHaveLength(1);
  expect(candidates([{ ...task, run: { ...run, sessionKey: 'unknown' } }, { ...task, run, title: 'Free disk space' }], 5)).toEqual([]);
});

it('accepts sessions.create startup refusal only without child or run identifiers', () => {
  expect(candidates([{ ...task, run: failed }], 5)).toHaveLength(1);
  expect(candidates([{ ...task, run: { ...failed, childSessionKey: 'child' } }], 5)).toEqual([]);
});
