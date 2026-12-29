import type { KanbanTask } from './kanban-store.js';

export const dispatcher = 'nerve:auto-dispatch';
const hold = /\b(?:hold|held|blocked|paused?|waiting|stopped|manual|defer(?:red)?|backlog|no[- ]?auto(?:run)?|do not (?:start|run|execute|dispatch)|needs?[- ]approval|awaiting[- ]approval)\b/i;

export function candidates(tasks: KanbanTask[], since: number, now = Date.now()) {
  if (!(since > 0) || tasks.some(t => t.status === 'in-progress' || t.run?.status === 'running')) return [];
  const done = new Set(tasks.filter(t => t.status === 'done').map(t => t.id));
  return tasks.filter(t => {
    if (t.status !== 'todo' || !t.creationId || !t.assignee?.startsWith('agent:')) return false;
    const approved = process.env.NERVE_KANBAN_APPROVED === [t.creationId, t.version].join(':');
    if (t.createdBy !== 'operator' && !approved) return false;
    if (t.createdAt < since && !t.labels.includes('auto-run')) return false;
    if (t.feedback.length || t.result || t.resultAt || t.sourceSessionKey || t.prerequisiteIds?.some(id => !done.has(id))) return false;
    if ([t.title, t.description, ...t.labels].some(s => s && hold.test(s.replaceAll('_', ' ')))) return false;
    if (now - t.updatedAt < 15000) return false;
    const r = t.run;
    if (!r) return true;
    if (r.status !== 'error' || r.runId || r.childSessionKey || r.sessionId || r.resultUnavailable || now - t.updatedAt < 60000) return false;
    if (/(disk|seagate|storage|move files|move stuff)/i.test([t.title, t.description].join(' '))) return false;
    if (r.error === 'Spawn failed: sessions.create unavailable during gateway startup') return true;
    return r.error === 'Gateway connection closed before connect completed'
      && r.sessionKey === ['kanban-not-started', t.id, r.startedAt].join(':') && r.startedAt === r.endedAt;
  }).sort((a,b) => a.createdAt - b.createdAt);
}

export function makeDispatchTick(list: () => Promise<KanbanTask[]>, ready: () => Promise<boolean>, start: (task: KanbanTask) => Promise<unknown>) {
  let busy = false;
  let cursor = '';
  return async () => {
    if (busy) return;
    busy = true;
    try {
      const queue = await list();
      if (!queue.length || !await ready()) return;
      const next = queue[(queue.findIndex(t => t.creationId === cursor) + 1) % queue.length];
      cursor = next.creationId!;
      await start(next);
    } finally {
      busy = false;
    }
  };
}
