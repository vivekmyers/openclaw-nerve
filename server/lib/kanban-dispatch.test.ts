import { it, expect, vi } from 'vitest';
import { candidates, makeDispatchTick, operatorApprovedIds } from './kanban-dispatch.js';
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

it('fills the board up to its concurrency limit, oldest first', () => {
  const a = { ...task, id: 'a', creationId: 'a', createdAt: 6 };
  const b = { ...task, id: 'b', creationId: 'b', createdAt: 7 };
  const c = { ...task, id: 'c', creationId: 'c', createdAt: 8 };
  const d = { ...task, id: 'd', creationId: 'd', createdAt: 9 };
  expect(candidates([a, b, c, d], 5, Date.now(), 2).map(t => t.id)).toEqual(['a', 'b']);
});

it('counts cards already in progress against the concurrency limit', () => {
  const a = { ...task, id: 'a', creationId: 'a', createdAt: 6 };
  const b = { ...task, id: 'b', creationId: 'b', createdAt: 7 };
  const c = { ...task, id: 'c', creationId: 'c', createdAt: 8 };
  const running = { ...a, status: 'in-progress' as const };
  expect(candidates([running, b, c], 5, Date.now(), 2).map(t => t.id)).toEqual(['b']);
  expect(candidates([running, { ...b, status: 'in-progress' as const }, c], 5, Date.now(), 2)).toEqual([]);
});

it('keeps single-run dispatch when the caller passes no concurrency limit', () => {
  const a = { ...task, id: 'a', creationId: 'a', createdAt: 6 };
  const b = { ...task, id: 'b', creationId: 'b', createdAt: 7 };
  expect(candidates([a, b], 5).map(t => t.id)).toEqual(['a']);
});

it('starts every queued card in one dispatch pass', async () => {
  const a = { ...task, id: 'a', creationId: 'a', createdAt: 6 };
  const b = { ...task, id: 'b', creationId: 'b', createdAt: 7 };
  const start = vi.fn(async (_t: KanbanTask) => {});
  const tick = makeDispatchTick(async () => candidates([a, b], 5, Date.now(), 3), async () => true, start);
  await tick();
  expect(start.mock.calls.map(([t]) => (t as KanbanTask).id)).toEqual(['a', 'b']);
});

 it('does not mistake automatic assignment metadata for review feedback', () => {
  const feedback = { at: 10, by: 'agent:nerve-triage', note: 'Nerve triage: auto-assigned via rule /./ — routing' };
  const routed = { ...task, feedback: [feedback] };
  expect(candidates([routed], 5)).toEqual([routed]);
  expect(candidates([{ ...routed, feedback: [feedback, { ...feedback, by: 'operator' }] }], 5)).toEqual([]);
  expect(candidates([{ ...routed, prerequisiteIds: ['unfinished'] }], 5)).toEqual([]);
});

it('starts agent-proposed cards only after the operator approved the proposal', () => {
  const proposed = { ...task, id: 'prop', createdBy: 'agent:advocate' as const };
  expect(candidates([proposed], 5, 30000)).toEqual([]);
  const approved = operatorApprovedIds([{ type: 'create', status: 'approved', resolvedBy: 'operator', resultTaskId: 'prop' }]);
  expect(candidates([proposed], 5, 30000, 1, approved)).toEqual([proposed]);
  const autoPolicy = operatorApprovedIds([{ type: 'create', status: 'approved', resolvedBy: 'agent:advocate', resultTaskId: 'prop' }]);
  expect(candidates([proposed], 5, 30000, 1, autoPolicy)).toEqual([]);
});

it('a planner split note does not block a card, but operator feedback still does', () => {
  const split = { ...task, feedback: [{ at: 1, by: 'agent:nerve-planner' as const, note: 'Split into 2 subtasks in series: #a -> #b' }] };
  expect(candidates([split], 5, 30000)).toEqual([split]);
  const rejected = { ...task, feedback: [{ at: 1, by: 'operator' as const, note: 'Rejected: re-run later' }] };
  expect(candidates([rejected], 5, 30000)).toEqual([]);
});

import { describe as d2, it as i2, expect as e2 } from 'vitest';
d2('perAgentFreeRun', () => {
  const now = 1_000_000_000;
  const mk = (id: string, agent: string, status = 'todo', createdAt = now - 100000) => ({
    id, status, assignee: agent, creationId: 'c' + id, createdBy: 'operator', createdAt, updatedAt: now - 100000,
    labels: [], feedback: [], title: id, description: '',
  }) as never;
  i2('lets an idle agent start one card past the shared limit', () => {
    const tasks = [mk('r1', 'agent:a', 'in-progress'), mk('t1', 'agent:a'), mk('t2', 'agent:b'), mk('t3', 'agent:b')];
    e2(candidates(tasks, 1, now, 1, new Set(), false).map((t: { id: string }) => t.id)).toEqual([]);
    e2(candidates(tasks, 1, now, 1, new Set(), true).map((t: { id: string }) => t.id)).toEqual(['t1', 't2']);
  });
});
