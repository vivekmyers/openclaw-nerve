// Pilot acceptance: restart-safe dispatch and evidence handoff (Forge, 2027-01-01).
// Runs against an isolated temp store file; never touches the live board.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { KanbanStore } from './kanban-store.js';
import { candidates } from './kanban-dispatch.js';

async function fresh() {
  const dir = await mkdtemp(path.join(tmpdir(), 'nerve-pilot-'));
  const file = path.join(dir, 'tasks.json');
  return { file, store: new KanbanStore(file) };
}
const mk = (s: KanbanStore, title: string) => s.createTask({ title, createdBy: 'operator', assignee: 'agent:forge' });

it('two concurrent claims (same and separate coordinators) create exactly one run', async () => {
  const { file, store } = await fresh();
  const other = new KanbanStore(file); // second coordinator instance on the same file
  const t = await mk(store, 'Pilot concurrent claim');
  const out = await Promise.all([
    store.executeTask(t.id, { sessionKey: 'kanban:pilot:A' }),
    store.executeTask(t.id, { sessionKey: 'kanban:pilot:B' }),
    other.executeTask(t.id, { sessionKey: 'kanban:pilot:C' }),
  ].map(p => p.catch((e: unknown) => e)));
  const stored = await new KanbanStore(file).getTask(t.id);
  const keys = out.filter((r: any) => r?.run).map((r: any) => r.run.sessionKey);
  console.log('PILOT_CONCURRENT', JSON.stringify({ keys, errors: out.filter((r: any) => !r?.run).map(String), stored: stored.run }));
  expect(stored.status).toBe('in-progress');
  expect(new Set(keys)).toEqual(new Set([stored.run!.sessionKey]));
});

it('a coordinator restart does not duplicate the running attempt', async () => {
  const { file, store } = await fresh();
  const t = await mk(store, 'Pilot restart');
  const first = await store.executeTask(t.id, { sessionKey: 'kanban:pilot:before' });
  const restarted = new KanbanStore(file); // fresh process: only the persisted file survives
  const again = await restarted.executeTask(t.id, { sessionKey: 'kanban:pilot:after' });
  expect(again.run!.sessionKey).toBe(first.run!.sessionKey);
  expect(candidates([await restarted.getTask(t.id)], 0, Date.now(), 5)).toEqual([]);
});

it('a stopped card cannot silently restart', async () => {
  const { file, store } = await fresh();
  const t = await mk(store, 'Pilot stop');
  await store.executeTask(t.id, { sessionKey: 'kanban:pilot:run1' });
  const stopped = await store.abortTask(t.id, 'operator stop', 'operator');
  expect(stopped.run!.status).toBe('aborted');
  const restarted = new KanbanStore(file);
  const task = await restarted.getTask(t.id);
  console.log('PILOT_STOPPED', JSON.stringify({ status: task.status, run: task.run }));
  expect(candidates([task], 0, Date.now(), 5)).toEqual([]);
  await expect(restarted.executeTask(t.id, { sessionKey: 'kanban:pilot:run2' }, 'agent:forge')).rejects.toThrow();
  await expect(restarted.executeTask(t.id, { sessionKey: 'kanban:pilot:run3' }, 'nerve:auto-dispatch')).rejects.toThrow();
  expect((await restarted.getTask(t.id)).run!.sessionKey).toBe('kanban:pilot:run1');
});

it('the review card links the attempt and its verification artifact', async () => {
  const { file, store } = await fresh();
  const t = await mk(store, 'Pilot evidence');
  const run = await store.executeTask(t.id, { sessionKey: 'kanban:pilot:ev' });
  const artifact = '/tmp/pilot-artifact.log';
  await store.completeRun(t.id, run.run!.sessionKey, `Delivered. Verified: ${artifact} (vitest passed)`, undefined, { runId: 'run-pilot-ev' });
  const review = await new KanbanStore(file).getTask(t.id);
  console.log('PILOT_REVIEW', JSON.stringify({ status: review.status, run: review.run, result: review.result, outcome: review.outcome, delivery: review.delivery }));
  expect(review.status).toBe('review');
  expect(review.run).toMatchObject({ sessionKey: 'kanban:pilot:ev', runId: 'run-pilot-ev', status: 'done' });
  expect(review.result).toContain(artifact);
});

it('another process holding the board lock blocks a claim until it releases', async () => {
  const { file, store } = await fresh();
  const t = await mk(store, 'Pilot cross-process lock');
  const { writeFile, rm } = await import('node:fs/promises');
  await writeFile(`${file}.lock`, '99999 foreign'); // simulated second server process mid-write
  let settled = false;
  const claim = store.executeTask(t.id, { sessionKey: 'kanban:pilot:xp' }).then((r) => { settled = true; return r; });
  await new Promise((r) => setTimeout(r, 150));
  expect(settled).toBe(false);
  await rm(`${file}.lock`);
  expect((await claim).run!.sessionKey).toBe('kanban:pilot:xp');
});
