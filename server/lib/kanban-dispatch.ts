import type { KanbanTask } from './kanban-store.js';

export const dispatcher = 'nerve:auto-dispatch';

/** Ids of cards created by a proposal the operator approved: those count as operator-authored for dispatch. */
export function operatorApprovedIds(proposals: ReadonlyArray<{ type?: string; status?: string; resolvedBy?: string; resultTaskId?: string }> = []) {
  return new Set(proposals.filter(p => p.type === 'create' && p.status === 'approved' && p.resolvedBy === 'operator' && p.resultTaskId).map(p => p.resultTaskId!));
}
const hold = /\b(?:hold|held|blocked|paused?|waiting|stopped|manual|defer(?:red)?|backlog|no[- ]?auto(?:run)?|do not (?:start|run|execute|dispatch)|needs?[- ]approval|awaiting[- ]approval)\b/i;

/**
 * Cards the auto-dispatcher may start now, oldest first, capped at the board's remaining
 * concurrency slots. `maxConcurrentRuns` is the most cards that may sit in In Progress with a run
 * going at once; the default of one keeps single-run dispatch for callers that pass no limit.
 */
export function candidates(tasks: KanbanTask[], since: number, now = Date.now(), maxConcurrentRuns = 1, operatorApproved: ReadonlySet<string> = new Set(), perAgentFreeRun = false) {
  if (!(since > 0)) return [];
  const activeTasks = tasks.filter(t => t.status === 'in-progress' || t.run?.status === 'running');
  // With perAgentFreeRun, each agent's first running card does not count against the shared limit.
  const busyAgents = new Set(activeTasks.map(t => t.assignee).filter((a): a is NonNullable<typeof a> => !!a));
  const active = perAgentFreeRun ? activeTasks.length - busyAgents.size : activeTasks.length;
  let slots = Math.max(0, maxConcurrentRuns - active);
  const done = new Set(tasks.filter(t => t.status === 'done').map(t => t.id));
  return tasks.filter(t => {
    if (t.status !== 'todo' || !t.creationId || !t.assignee?.startsWith('agent:')) return false;
    const approved = process.env.NERVE_KANBAN_APPROVED === [t.creationId, t.version].join(':');
    if (t.createdBy !== 'operator' && !approved && !operatorApproved.has(t.id)) return false;
    if (t.createdAt < since && !t.labels.includes('auto-run')) return false;
    if (t.feedback.some(f => !(f.by === 'agent:nerve-triage' && f.note.startsWith('Nerve triage: auto-assigned via rule ')) && !(f.by === 'agent:nerve-planner' && f.note.startsWith('Split into ')) && f.by !== 'agent:nerve-outcome') || t.result || t.resultAt || t.sourceSessionKey || t.prerequisiteIds?.some(id => !done.has(id))) return false;
    if ([t.title, t.description, ...t.labels].some(s => s && hold.test(s.replaceAll('_', ' ')))) return false;
    if (now - t.updatedAt < 15000) return false;
    const r = t.run;
    if (!r) return true;
    if (r.status !== 'error' || r.runId || r.childSessionKey || r.sessionId || r.resultUnavailable || now - t.updatedAt < 60000) return false;
    if (/(disk|seagate|storage|move files|move stuff)/i.test([t.title, t.description].join(' '))) return false;
    if (r.error === 'Spawn failed: sessions.create unavailable during gateway startup') return true;
    return r.error === 'Gateway connection closed before connect completed'
      && r.sessionKey === ['kanban-not-started', t.id, r.startedAt].join(':') && r.startedAt === r.endedAt;
  }).sort((a,b) => a.createdAt - b.createdAt).filter(t => {
    if (perAgentFreeRun && !busyAgents.has(t.assignee!)) { busyAgents.add(t.assignee!); return true; }
    if (slots > 0) { slots--; return true; }
    return false;
  });
}

/**
 * One dispatch pass: starts every card the queue offers, in order, so a board with room for more
 * than one run fills its free slots in a single tick. The queue is already capped to the board's
 * remaining concurrency, and a pass is skipped while another is in flight.
 */
export function makeDispatchTick(list: () => Promise<KanbanTask[]>, ready: () => Promise<boolean>, start: (task: KanbanTask) => Promise<unknown>) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      const queue = await list();
      if (!queue.length || !await ready()) return;
      for (const task of queue) await start(task);
    } finally {
      busy = false;
    }
  };
}
