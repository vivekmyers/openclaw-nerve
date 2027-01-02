import { safeToRetry } from './kanban-outcome.js';
import type { KanbanProposal, KanbanTask, TaskFeedback } from './kanban-store.js';
import { getOpenClawMaxConcurrent } from './openclaw-config.js';

export const dispatcher = 'nerve:auto-dispatch';

type Approval = Pick<KanbanProposal, 'type' | 'status' | 'resolvedBy' | 'proposedBy' | 'resultTaskId' | 'resultCreationId' | 'resolvedAt'>;

export function operatorApprovedIds(proposals: readonly Approval[], tasks: readonly KanbanTask[]) {
  const approved = new Set<string>();
  if (!proposals.length) return approved;
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const proposal of proposals) {
    if (proposal.type !== 'create' || proposal.status !== 'approved' || proposal.resolvedBy !== 'operator' || !proposal.resultTaskId) continue;
    const task = byId.get(proposal.resultTaskId);
    if (!task?.creationId || task.createdBy !== proposal.proposedBy) continue;
    const sameCreation = proposal.resultCreationId !== undefined
      ? proposal.resultCreationId === task.creationId
      : proposal.resolvedAt === task.createdAt;
    if (sameCreation) approved.add(task.id);
  }
  return approved;
}

const holdMarker = /(?:^|[\n.;!?[(]|\s[-–—]\s)\s*(?:please\s+)?(?:on hold|hold|held|blocked|paused?|waiting|stop(?:ped)?|defer(?:red)?|manual(?: only)?|backlog|no ?auto(?: ?run| ?dispatch)?)(?=\s*(?:$|[.,:;!?\])–—])|\s+(?:until|pending|for|on|by|now|here|this|the (?:card|task|run))\b)/im;
const holdInstruction = /\b(?:(?:do not|don['’]t|never) (?:auto ?)?(?:start|run|execute|dispatch|retry|resume|launch|proceed)|(?:needs?|requires?|awaiting|waiting (?:on|for)|pending) (?:(?:operator|manual|human|user|my|your) )?(?:approval|confirmation)|approval required|manual only|on hold|no ?auto(?: ?run| ?dispatch)?)\b/i;

function holdText(text: string): boolean {
  const normalized = text.replace(/[_-]+|[^\S\n]+/g, ' ');
  return holdMarker.test(normalized) || holdInstruction.test(normalized);
}

function hasHold(task: KanbanTask): boolean {
  return holdText(task.title) || Boolean(task.description && holdText(task.description)) || task.labels.some(holdText)
    || task.feedback.some(feedback => feedback.by === 'operator' && holdText(feedback.note));
}

export function isDispatchHeld(task: KanbanTask): boolean {
  return task.run?.status === 'aborted' || task.run?.error === 'Agent run was stopped' || hasHold(task);
}

function active(task: KanbanTask) {
  return task.status === 'in-progress' || task.run?.status === 'running';
}

function capacity(tasks: KanbanTask[], maxConcurrentRuns: number) {
  const boardLimit = Number.isSafeInteger(maxConcurrentRuns) && maxConcurrentRuns >= 0 ? maxConcurrentRuns : 1;
  const limit = Math.min(boardLimit, getOpenClawMaxConcurrent());
  let slots = limit;
  for (const task of tasks) {
    if (active(task)) slots--;
  }
  return { limit, slots };
}

function doneIds(tasks: KanbanTask[]) {
  const done = new Set<string>();
  for (const task of tasks) {
    if (task.status === 'done' && !active(task)) done.add(task.id);
  }
  return done;
}

const stopwords = new Set(('a an and are as at be by can card cards check verify test implement support update do does for from get has have in into is it its need needs no not of on or should so task that the this to up was when why with without fix add make please issue bug nerve kanban').split(' '));

function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const word = raw.length > 4 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
    if (word.length > 1 && !stopwords.has(word)) out.add(word);
  }
  return out;
}

function overlap(x: Set<string>, y: Set<string>) {
  const small = x.size <= y.size ? x : y, big = small === x ? y : x;
  let shared = 0;
  for (const word of small) if (big.has(word)) shared++;
  return { shared, small: small.size, union: x.size + y.size - shared };
}

/**
 * Title-to-title similarity: share of the shorter title's words found in the other, discounted when the titles
 * differ a lot in length, so a terse re-filing matches but a short card does not match every long card that
 * mentions its words. Descriptions only add evidence when the titles already half-match and both cards have one (planner subtasks
 * share their parent's description, so description overlap alone proves nothing).
 */
export function cardSimilarity(a: KanbanTask, b: KanbanTask): number {
  const t = overlap(terms(a.title), terms(b.title));
  let score = t.small >= 2 && t.shared >= 2 ? (t.shared / t.small) * Math.min(1, 2 * t.shared / Math.max(1, t.union)) ** 0.5 : 0;
  if (score >= 0.5 && a.description && b.description) {
    const d = overlap(terms(a.title + ' ' + a.description), terms(b.title + ' ' + b.description));
    if (d.small >= 4) score = Math.max(score, d.shared / Math.max(1, d.union) / 0.6);
  }
  return Math.min(1, score);
}

/**
 * Cards already wired together on purpose are never duplicates: prerequisite chains, and a planner split's parent
 * and subtasks (the split note names each subtask as #id).
 */
function families(tasks: readonly KanbanTask[]) {
  const groups = new Map<string, Set<string>>();
  for (const task of tasks) {
    for (const feedback of task.feedback) {
      if (feedback.by !== 'agent:nerve-planner') continue;
      const ids = [task.id, ...(feedback.note.match(/#([a-z0-9][a-z0-9-]*)/gi) ?? []).map(ref => ref.slice(1))];
      const group = new Set(ids);
      for (const id of ids) groups.get(id)?.forEach(other => group.add(other));
      for (const id of group) groups.set(id, group);
    }
  }
  return groups;
}

function linked(a: KanbanTask, b: KanbanTask, groups?: Map<string, Set<string>>) {
  return Boolean(a.prerequisiteIds?.includes(b.id) || b.prerequisiteIds?.includes(a.id) || groups?.get(a.id)?.has(b.id));
}

export const DUPLICATE_WINDOW_MS = 6 * 60 * 60 * 1000;

function samePrerequisites(a: KanbanTask, b: KanbanTask) {
  const x = a.prerequisiteIds ?? [], y = new Set(b.prerequisiteIds ?? []);
  return x.length > 0 && x.length === y.size && x.every(id => y.has(id));
}

/**
 * The open or recently finished card this one most likely duplicates, if any. Compared against cards that are
 * running, awaiting review, or done within DUPLICATE_WINDOW_MS, plus earlier cards already chosen in the same tick.
 */
export function duplicateOf(task: KanbanTask, others: readonly KanbanTask[], now = Date.now(), groups = families(others)): KanbanTask | undefined {
  let best: KanbanTask | undefined, bestScore = 0;
  for (const other of others) {
    if (other.id === task.id || linked(task, other, groups)) continue;
    const recent = (other.completedAt ?? other.resultAt ?? other.updatedAt) >= now - DUPLICATE_WINDOW_MS;
    const open = active(other) || other.status === 'review' || other.run?.status === 'running';
    if (!open && !(other.status === 'done' && recent)) continue;
    const score = cardSimilarity(task, other);
    const threshold = samePrerequisites(task, other) ? 0.5 : 0.8;
    if (score >= threshold && score > bestScore) { best = other; bestScore = score; }
  }
  return best;
}

export function admissionBlock(tasks: KanbanTask[], task: KanbanTask, maxConcurrentRuns: number): string | undefined {
  if (active(task)) return 'This task is already in progress.';
  if (hasHold(task)) return 'This task is on hold. Clear the hold before starting it.';
  if (task.prerequisiteIds?.length) {
    const done = doneIds(tasks);
    if (task.prerequisiteIds.some(id => !done.has(id))) return 'Finish all prerequisites before starting this task.';
  }
  const { limit, slots } = capacity(tasks, maxConcurrentRuns);
  if (slots <= 0) return 'The board or gateway concurrency limit is full (' + limit + ').';
}

function dispatchMetadata(feedback: TaskFeedback): boolean {
  if (feedback.result !== undefined) return false;
  if (feedback.by === 'agent:nerve-triage') return /^Nerve triage: auto-assigned via (?:rule|sweep) /.test(feedback.note);
  if (feedback.by === 'agent:nerve-planner') return /^(?:Linked prerequisites: #|Split into \d+ subtasks in series: )/.test(feedback.note);
  return false;
}

export function candidates(tasks: KanbanTask[], since: number, now = Date.now(), maxConcurrentRuns = 1, operatorApproved: ReadonlySet<string> = new Set(), perAgentFreeRun = false) {
  if (!(since > 0) || !tasks.length) return [];
  const { slots } = capacity(tasks, maxConcurrentRuns);
  if (slots <= 0) return [];
  const done = doneIds(tasks);
  const queue = tasks.filter(t => {
    if (t.status !== 'todo' || !t.creationId || !t.assignee?.startsWith('agent:')) return false;
    const approved = process.env.NERVE_KANBAN_APPROVED === [t.creationId, t.version].join(':');
    if (t.createdBy !== 'operator' && !approved && !operatorApproved.has(t.id)) return false;
    if (t.createdAt < since && !t.labels.includes('auto-run')) return false;
    if (t.delivery || t.result !== undefined || t.resultAt !== undefined || t.sourceSessionKey || !t.feedback.every(dispatchMetadata)) return false;
    if (t.prerequisiteIds?.some(id => !done.has(id)) || isDispatchHeld(t)) return false;
    if (t.outcome?.action && !safeToRetry(t)) return false;
    if (now - t.updatedAt < 15000) return false;
    const r = t.run;
    if (!r) return !t.outcome && !t.outcomeHistory?.length && t.completedAt === undefined && t.reviewAt === undefined;
    if (r.status !== 'error' || r.runId || r.childSessionKey || r.sessionId || r.resultUnavailable || now - t.updatedAt < 60000) return false;
    if (/(disk|seagate|storage|move files|move stuff)/i.test([t.title, t.description].join(' '))) return false;
    if (r.error === 'Spawn failed: sessions.create unavailable during gateway startup') return true;
    return r.error === 'Gateway connection closed before connect completed'
      && r.sessionKey === ['kanban-not-started', t.id, r.startedAt].join(':') && r.startedAt === r.endedAt;
  }).sort((a, b) => a.createdAt - b.createdAt);
  // Hold likely duplicates of open / just-finished cards, and of an earlier card picked in this same tick.
  const seen: KanbanTask[] = [];
  const groups = families(tasks);
  for (let i = 0; i < queue.length; i++) {
    const task = queue[i];
    const twin = duplicateOf(task, tasks, now, groups) ?? seen.find(other => !linked(task, other, groups) && cardSimilarity(task, other) >= (samePrerequisites(task, other) ? 0.5 : 0.8));
    if (twin && !task.labels.includes('not-duplicate')) { queue.splice(i--, 1); continue; }
    seen.push(task);
  }
  if (!perAgentFreeRun) {
    queue.length = Math.min(queue.length, slots);
    return queue;
  }

  const busy = new Set(tasks.filter(active).map(task => task.assignee));
  const selected: KanbanTask[] = [];
  const waiting: KanbanTask[] = [];
  for (const task of queue) {
    if (busy.has(task.assignee)) {
      waiting.push(task);
    } else {
      busy.add(task.assignee);
      selected.push(task);
      if (selected.length === slots) return selected;
    }
  }
  for (const task of waiting) {
    selected.push(task);
    if (selected.length === slots) break;
  }
  return selected;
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
      for (const task of queue) {
        try {
          await start(task);
        } catch (error) {
          console.warn('[kanban] Dispatch deferred for task', task.id, error instanceof Error ? error.name : 'unknown error');
        }
      }
    } finally {
      busy = false;
    }
  };
}
