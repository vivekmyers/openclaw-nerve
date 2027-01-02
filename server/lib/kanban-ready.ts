import type { KanbanTask, TaskStatus } from './kanban-store.js';

/** A card that an agent could start right now, read off the board's dependency links. */
export interface ReadyTask {
  id: string;
  title: string;
  status: TaskStatus;
  priority: KanbanTask['priority'];
  assignee?: KanbanTask['assignee'];
}

/** An otherwise eligible card that cannot start, with the reason named. */
export interface WaitingTask extends ReadyTask {
  reason: string;
  blockers: { id: string; title: string; status: TaskStatus }[];
}

export interface ReadyView {
  ready: ReadyTask[];
  waiting: WaitingTask[];
  generatedAt: number;
}

const STARTABLE: readonly TaskStatus[] = ['backlog', 'todo'];

function summaryOf(task: KanbanTask): ReadyTask {
  return { id: task.id, title: task.title, status: task.status, priority: task.priority, assignee: task.assignee };
}

function isResolved(task: KanbanTask | undefined): boolean {
  return task !== undefined && (task.status === 'done' || task.status === 'cancelled');
}

/** Tasks whose prerequisite links close a loop, so no order of work can start them. */
function cyclicTasks(tasks: readonly KanbanTask[]): Set<string> {
  const nextOf = new Map(tasks.map((task) => [task.id, task.prerequisiteIds ?? []]));
  const state = new Map<string, 1 | 2>();
  const cyclic = new Set<string>();
  const walk = (id: string, path: string[]): void => {
    const seen = state.get(id);
    if (seen === 2) return;
    if (seen === 1) {
      for (const member of path.slice(path.indexOf(id))) cyclic.add(member);
      return;
    }
    state.set(id, 1);
    path.push(id);
    for (const dep of nextOf.get(id) ?? []) walk(dep, path);
    path.pop();
    state.set(id, 2);
  };
  for (const id of nextOf.keys()) walk(id, []);
  return cyclic;
}

/**
 * Ready work derived from the board's dependency links, in the spirit of Beads: a card is ready
 * when every card it waits on is done or cancelled. A card with a link to a missing card, or caught
 * in a cycle, stays out of ready with an explanation. Computed fresh on every call, so closing a
 * blocker readies its successor with no status edit.
 */
export function readyView(tasks: readonly KanbanTask[], now = Date.now()): ReadyView {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const cyclic = cyclicTasks(tasks);
  const ready: ReadyTask[] = [];
  const waiting: WaitingTask[] = [];
  for (const task of tasks) {
    if (!STARTABLE.includes(task.status) || task.run?.status === 'running') continue;
    const blockers: WaitingTask['blockers'] = [];
    const missing: string[] = [];
    for (const id of task.prerequisiteIds ?? []) {
      const blocker = byId.get(id);
      if (!blocker) {
        missing.push(id);
        continue;
      }
      if (!isResolved(blocker)) blockers.push({ id: blocker.id, title: blocker.title, status: blocker.status });
    }
    const reasons: string[] = [];
    if (blockers.length > 0) {
      const names = blockers.map((one) => `"${one.title}" (${one.status})`).join(', ');
      reasons.push(`Waiting on ${names}.`);
    }
    if (missing.length > 0) reasons.push(`Prerequisite ${missing.join(', ')} is not on the board.`);
    if (cyclic.has(task.id)) {
      const loop = (task.prerequisiteIds ?? []).map((id) => byId.get(id)?.title ?? id).join(', ');
      reasons.push(`Part of a dependency cycle through ${loop}.`);
    }
    if (reasons.length === 0) ready.push(summaryOf(task));
    else waiting.push({ ...summaryOf(task), reason: reasons.join(' '), blockers });
  }
  return { ready, waiting, generatedAt: now };
}
