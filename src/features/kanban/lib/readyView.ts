import type { KanbanTask, TaskStatus } from '../types';

/** A card an agent could start right now, read off the board's dependency links. */
export interface ReadyCard {
  id: string;
  title: string;
  status: TaskStatus;
}

/** An otherwise eligible card that cannot start, with the reason named. */
export interface WaitingCard extends ReadyCard {
  reason: string;
  blockers: ReadyCard[];
}

export interface ReadyView {
  ready: ReadyCard[];
  waiting: WaitingCard[];
}

function isResolved(task: KanbanTask | undefined): boolean {
  return task !== undefined && (task.status === 'done' || task.status === 'cancelled');
}

function cardOf(task: KanbanTask): ReadyCard {
  return { id: task.id, title: task.title, status: task.status };
}

const STARTABLE: readonly TaskStatus[] = ['backlog', 'todo'];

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
 * when every card it waits on is done or cancelled. A link to a missing card, or a cycle, keeps
 * the card out of ready with an explanation. Computed from the tasks as they are, so closing a
 * blocker readies its successor with no status edit.
 */
export function readyView(tasks: readonly KanbanTask[]): ReadyView {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const cyclic = cyclicTasks(tasks);
  const ready: ReadyCard[] = [];
  const waiting: WaitingCard[] = [];
  for (const task of tasks) {
    if (!STARTABLE.includes(task.status) || task.run?.status === 'running') continue;
    const blockers: ReadyCard[] = [];
    const missing: string[] = [];
    for (const id of task.prerequisiteIds ?? []) {
      const blocker = byId.get(id);
      if (!blocker) {
        missing.push(id);
        continue;
      }
      if (!isResolved(blocker)) blockers.push(cardOf(blocker));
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
    if (reasons.length === 0) ready.push(cardOf(task));
    else waiting.push({ ...cardOf(task), reason: reasons.join(' '), blockers });
  }
  return { ready, waiting };
}
