import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { admissionBlock, candidates, isDispatchHeld, makeDispatchTick, operatorApprovedIds } from './kanban-dispatch.js';
import type { KanbanTask } from './kanban-store.js';
import * as openclawConfig from './openclaw-config.js';

beforeEach(() => {
  vi.spyOn(openclawConfig, 'getOpenClawMaxConcurrent').mockReturnValue(3);
  vi.stubEnv('NERVE_KANBAN_APPROVED', undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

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
  const proposal = { type: 'create', status: 'approved', proposedBy: proposed.createdBy, resolvedBy: 'operator', resultTaskId: proposed.id } as const;
  const approved = operatorApprovedIds([{ ...proposal, resultCreationId: proposed.creationId }], [proposed]);
  expect(candidates([proposed], 5, 30000, 1, approved)).toEqual([proposed]);
  const autoPolicy = operatorApprovedIds([{ ...proposal, resultCreationId: proposed.creationId, resolvedBy: proposed.createdBy }], [proposed]);
  expect(candidates([proposed], 5, 30000, 1, autoPolicy)).toEqual([]);
  const replacement = { ...proposed, creationId: 'replacement', createdAt: proposed.createdAt + 1 };
  const stale = operatorApprovedIds([{ ...proposal, resultCreationId: proposed.creationId }], [replacement]);
  expect(candidates([replacement], 5, 30000, 1, stale)).toEqual([]);
  const legacy = [{ ...proposal, resolvedAt: proposed.createdAt }];
  expect(candidates([proposed], 5, 30000, 1, operatorApprovedIds(legacy, [proposed]))).toEqual([proposed]);
  expect(candidates([replacement], 5, 30000, 1, operatorApprovedIds(legacy, [replacement]))).toEqual([]);
});

it('a planner split note does not block a card, but operator feedback still does', () => {
  const split = { ...task, feedback: [{ at: 1, by: 'agent:nerve-planner' as const, note: 'Split into 2 subtasks in series: #a -> #b' }] };
  expect(candidates([split], 5, 30000)).toEqual([split]);
  const rejected = { ...task, feedback: [{ at: 1, by: 'operator' as const, note: 'Rejected: re-run later' }] };
  expect(candidates([rejected], 5, 30000)).toEqual([]);
});

const card = (id: string, assignee: KanbanTask['assignee'], createdAt = 10): KanbanTask => ({
  ...task, id, creationId: id, assignee, createdAt,
});

it('prioritizes idle agents once each without granting a free slot', () => {
  const running = { ...card('busy', 'agent:a'), status: 'in-progress' };
  const a = card('a', 'agent:a', 6);
  const b = card('b', 'agent:b', 7);
  const b2 = card('b2', 'agent:b', 8);
  const c = card('c', 'agent:c', 9);
  const board = [running, c, b2, b, a];
  expect(candidates(board, 5, 30000, 1, new Set(), true)).toEqual([]);
  expect(candidates(board, 5, 30000, 2, new Set(), true)).toEqual([b]);
  expect(candidates(board, 5, 30000, 10, new Set(), true)).toEqual([b, c]);
  expect(candidates(board, 5, 30000, 10)).toEqual([a, b]);
  expect(candidates([running, a, b, b2], 5, 30000, 3, new Set(), true)).toEqual([b, a]);
});

it('counts queued and running work once, even outside In Progress or without an agent', () => {
  const run = { sessionKey: 'run', startedAt: 10, status: 'running', phase: 'queued' } as const;
  const queued = { ...card('queued', 'agent:forge'), status: 'in-progress', run };
  const other = { ...card('other', 'operator'), status: 'review', run: { ...run, sessionKey: 'other', phase: 'executing' as const } };
  const unassigned = { ...card('unassigned', undefined), status: 'in-progress' };
  const board = [task, queued, other];
  expect(admissionBlock(board, task, 2)).toMatch(/limit/);
  expect(admissionBlock(board, task, 10)).toBeUndefined();
  expect(candidates(board, 5, 30000, 10)).toEqual([task]);
  expect(admissionBlock([...board, unassigned], task, 10)).toMatch(/limit/);
  expect(candidates([...board, unassigned], 5, 30000, 10, new Set(), true)).toEqual([]);
});

it('honors an updated gateway limit on final admission even after queuing', () => {
  const busy = { ...card('busy', 'agent:b'), status: 'in-progress' };
  const board = [task, busy];
  expect(candidates(board, 5, 30000, 8)).toEqual([task]);
  vi.mocked(openclawConfig.getOpenClawMaxConcurrent).mockReturnValue(1);
  expect(admissionBlock(board, task, 8)).toMatch(/limit/);
  expect(candidates(board, 5, 30000, 8, new Set(), true)).toEqual([]);
});

it('recognizes sweep and linked planner metadata only after prerequisites finish', () => {
  const sweep = { by: 'agent:nerve-triage', at: 11, note: 'Nerve triage: auto-assigned via sweep — routing. Clear the assignee to undo.' } as const;
  const plan = { by: 'agent:nerve-planner', at: 12, note: 'Linked prerequisites: #prep. Split into 2 subtasks in series: #a → #b; this card runs last.' } as const;
  const pending = { ...task, feedback: [sweep, plan], prerequisiteIds: ['prep', 'b'] };
  const prep = { ...card('prep', 'agent:a'), status: 'done' };
  const b = { ...card('b', 'agent:b'), status: 'review' };
  for (const board of [[pending, prep], [pending, prep, b]]) {
    expect(candidates(board, 5, 30000)).toEqual([]);
    expect(admissionBlock(board, pending, 2)).toMatch(/prerequisites/);
  }
  const ready = [pending, prep, { ...b, status: 'done' }];
  expect(admissionBlock(ready, pending, 2)).toBeUndefined();
  expect(candidates(ready, 5, 30000)).toEqual([pending]);
  expect(candidates([{ ...pending, createdBy: 'agent:a' }, prep, { ...b, status: 'done' }], 5, 30000)).toEqual([]);
  expect(candidates([{ ...task, feedback: [{ ...plan, note: 'Rejected: missing evidence' }] }], 5, 30000)).toEqual([]);
  expect(candidates([{ ...task, feedback: [{ ...sweep, by: 'operator' }] }], 5, 30000)).toEqual([]);
});

it.each<Partial<KanbanTask>>([
  { labels: ['on_hold'] }, { labels: ['no-auto-run'] }, { labels: ['manual'] }, { labels: ['blocked'] },
  { title: '[STOP] Integration' }, { title: 'Hold until tomorrow' }, { description: 'Needs approval' },
  { description: 'Do not dispatch this task' }, { feedback: [{ by: 'operator', at: 10, note: 'Please stop.' }] },
])('respects explicit holds on every launch: %o', (patch) => {
  const held = { ...task, ...patch };
  expect(admissionBlock([held], held, 3)).toMatch(/hold/);
  expect(candidates([held], 5, 30000, 3, new Set(), true)).toEqual([]);
});

it.each(['blocked tasks showing start button', 'stop showing wrong icons', 'Fix waiting labels', 'Update manual dispatch'])('does not mistake a task topic for a hold: %s', title => {
  const runnable = { ...task, title };
  expect(admissionBlock([runnable], runnable, 3)).toBeUndefined();
  expect(candidates([runnable], 5, 30000)).toEqual([runnable]);
});

it.each<Partial<KanbanTask>>([
  { outcome: { kind: 'failure', reason: 'interrupted', at: 10 } },
  { outcome: { kind: 'partial', reason: 'legacy retry', at: 10, action: 'reassigned', attempt: 1 } },
  { outcomeHistory: [{ kind: 'success', at: 10 }] },
  { delivery: { method: 'operator', verifiedAt: 10, withoutCorrection: true } },
  { completedAt: 10 }, { reviewAt: 10 }, { result: '' },
  { feedback: [{ at: 10, by: 'agent:nerve-outcome', note: 'Outcome check: the previous run finished without a result summary.' }] },
])('never treats an old attempt missing its run link as fresh work: %o', patch => {
  const old = { ...task, ...patch, labels: ['auto-run'] };
  expect(candidates([old], 5, 30000, 3, new Set(), true)).toEqual([]);
});

it('reserves a clean aborted run for an explicit manual restart', () => {
  const aborted = { ...task, run: { sessionKey: 'old', status: 'aborted' as const, startedAt: 1, endedAt: 2 } };
  expect(isDispatchHeld(aborted)).toBe(true);
  expect(candidates([aborted], 5, 30000)).toEqual([]);
  expect(admissionBlock([aborted], aborted, 1)).toBeUndefined();
});

it('continues a tick past a refused start without retrying it in the same pass', async () => {
  const other = card('other', 'agent:b');
  const start = vi.fn<(task: KanbanTask) => Promise<unknown>>().mockRejectedValueOnce(new Error('start refused')).mockResolvedValueOnce(other);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const tick = makeDispatchTick(async () => [task, other], async () => true, start);
  await tick();
  expect(start.mock.calls).toEqual([[task], [other]]);
});

it('holds a likely duplicate of an open or same-tick card instead of starting both', async () => {
  const { duplicateOf } = await import('./kanban-dispatch.js');
  const a = { ...task, id: 'no-result-text-on-completed-ca', creationId: 'a', title: 'no result text on completed cards', createdAt: 10 };
  const b = { ...task, id: 'needs-result-text', creationId: 'b', title: 'needs result text..', createdAt: 11 };
  const other = { ...task, id: 'other', creationId: 'c', title: 'Rotate gateway logs nightly', createdAt: 12 };
  expect(candidates([a, b, other], 5, Date.now(), 3).map(t => t.id)).toEqual([a.id, other.id]);
  expect(candidates([{ ...a, status: 'in-progress' }, b], 5, Date.now(), 3)).toEqual([]);
  expect(candidates([{ ...a, status: 'review' }, b], 5, Date.now(), 3)).toEqual([]);
  expect(duplicateOf(b, [{ ...a, status: 'done', completedAt: 0, updatedAt: 0 }], 10 ** 9)).toBeUndefined();
  expect(candidates([a, { ...b, labels: ['not-duplicate'] }], 5, Date.now(), 3)).toHaveLength(2);
  const parent = { ...task, id: 'p', creationId: 'p', status: 'review' as const, title: 'Hindsight memory storage and recall', feedback: [{ by: 'agent:nerve-planner', at: 1, note: 'Split into 2 subtasks in series: #s1 → #s2' }] };
  const s1 = { ...task, id: 's1', creationId: 's1', status: 'review' as const, title: 'Verify Hindsight memory storage' };
  const s2 = { ...task, id: 's2', creationId: 's2', title: 'Verify Hindsight memory recall' };
  expect(candidates([parent, s1, s2], 5, Date.now(), 3)).toEqual([s2]);
  expect(candidates([{ ...task, title: 'Fix flaky login test' }, { ...task, id: 'x', creationId: 'x', title: 'Fix slow export endpoint' }], 5, Date.now(), 3)).toHaveLength(2);
});
