import { isReadOnlyRequest } from './kanban-outcome.js';
import type { KanbanProposal, KanbanTask } from './kanban-store.js';
import { isEnded, normalizeTitle, TRIAGE_ACTOR, TRIAGE_LABEL } from './kanban-triage.js';

const lookupTitle = /^(?:check|report|verify) kanban task (status|priority|assignee|unresolved prerequisites): ([a-z0-9]+(?:-[a-z0-9]+)*)$/i;
const lookupLabels = new Set(['auto-run', TRIAGE_LABEL, 'read-only', 'readonly']);

function boardValue(field: string, target: KanbanTask, tasks: KanbanTask[]): string | undefined {
  switch (field) {
    case 'status':
      return /^(?:backlog|todo|in-progress|review|done|cancelled)$/.test(target.status) ? target.status : undefined;
    case 'priority':
      return /^(?:low|normal|high|critical)$/.test(target.priority) ? target.priority : undefined;
    case 'assignee':
      if (target.assignee === undefined) return 'unassigned';
      return /^(?:operator|agent:[a-z0-9][a-z0-9_-]*)$/i.test(target.assignee) ? target.assignee : undefined;
    case 'unresolved prerequisites': {
      const ids = target.prerequisiteIds ?? [];
      const required = new Set(ids);
      if (required.size !== ids.length || required.has(target.id)) return;
      const seen = new Set<string>();
      let unresolved = 0;
      for (const task of tasks) {
        if (!required.has(task.id)) continue;
        if (seen.has(task.id)) return;
        seen.add(task.id);
        if (task.status !== 'done') unresolved++;
      }
      return seen.size === required.size ? String(unresolved) : undefined;
    }
  }
}

/** Check the entire request and response against the same locked board snapshot as run completion. */
export function automaticEvidence(task: KanbanTask, tasks: KanbanTask[]): string | undefined {
  const { run } = task;
  if (task.status !== 'review' || run?.status !== 'done' || run.phase === 'queued' || run.error || run.resultUnavailable
    || !task.result || task.resultAt === undefined || task.resultAt < run.startedAt
    || task.createdBy !== 'operator' || task.sourceSessionKey || task.attachments?.length
    || (task.priority !== 'normal' && task.priority !== 'low') || task.assignee === 'operator'
    || task.labels.some(label => !lookupLabels.has(label)) || task.outcome?.setBy || task.outcome?.correctedFrom
    || task.feedback.some(f => f.by !== TRIAGE_ACTOR || !f.note.startsWith('Nerve triage: auto-assigned via rule '))) return;

  const match = lookupTitle.exec(task.title.trim());
  if (!match) return;
  const field = match[1].toLowerCase();
  const id = match[2];
  if (id === task.id) return;
  let target: KanbanTask | undefined;
  for (const candidate of tasks) {
    if (candidate.id !== id) continue;
    if (target || candidate.createdAt > task.createdAt) return;
    target = candidate;
  }
  if (!target || task.prerequisiteIds?.some(key => !tasks.some(t => t.id === key && t.status === 'done'))) return;
  const value = boardValue(field, target, tasks);
  if (value === undefined) return;
  const prefix = `Verified Kanban task ${id}: `;
  const description = task.description?.trim();
  const short = field === 'status' && task.result.trim() === prefix + value;
  const template = short ? '<status>' : `${field}=<value>`;
  if (description && description !== `Reply exactly: ${prefix}${template}`) return;
  if (!short && task.result.trim() !== `${prefix}${field}=${value}`) return;
  return `Board snapshot matched ${id} at version ${target.version}: ${field}=${value}.`;
}

/** One observation per started card, including work returned to the queue or still in flight. */
export function deliveryMetrics(tasks: KanbanTask[]) {
  let started = 0;
  let verified = 0;
  let autonomous = 0;
  let manual = 0;
  let corrected = 0;
  for (const { run, outcomeHistory, status, delivery } of tasks) {
    if (!outcomeHistory?.length && (!run || run.phase === 'queued' || run.sessionKey.startsWith('kanban-not-started:'))) continue;
    started++;
    if (status !== 'done' || !delivery) continue;
    verified++;
    if (delivery.method === 'operator') manual++;
    if (!delivery.withoutCorrection) corrected++;
    else if (delivery.method === 'automatic') autonomous++;
  }
  return { started, verified, autonomous, manual, corrected, autonomousRate: started ? autonomous / started : null };
}

type Triage = { kind: 'duplicate' | 'decision' | 'ready'; reason: string };
const rank = { decision: 0, ready: 1, duplicate: 2 };

function assess(proposal: KanbanProposal, titles: Map<string, string>): Triage {
  if (proposal.type === 'update') return { kind: 'decision', reason: 'Review changes to an existing task.' };
  const { title, description, labels = [], priority, status, assignee, model } = proposal.payload;
  if (typeof title !== 'string') return { kind: 'decision', reason: 'Missing task title.' };
  const key = normalizeTitle(title);
  if (!key) return { kind: 'decision', reason: 'Clarify the proposed task title.' };
  const match = titles.get(key);
  if (match) return { kind: 'duplicate', reason: `Title matches ${match}. Compare the scope before approving.` };
  titles.set(key, `pending proposal ${proposal.id}`);
  if ((status !== undefined && status !== 'backlog' && status !== 'todo') || assignee === 'operator' || model
    || priority === 'critical' || priority === 'high') {
    return { kind: 'decision', reason: 'Confirm the proposed status, priority or execution settings.' };
  }
  if ((description !== undefined && typeof description !== 'string') || !Array.isArray(labels)
    || !labels.every(label => typeof label === 'string') || !isReadOnlyRequest({ title, description, labels })) {
    return { kind: 'decision', reason: 'Check scope, permissions and possible side effects.' };
  }
  return { kind: 'ready', reason: 'Read-only request ready for operator review.' };
}

export function triageProposals(proposals: KanbanProposal[], tasks: KanbanTask[]): (KanbanProposal & { triage?: Triage })[] {
  const titles = new Map<string, string>();
  for (const task of tasks) {
    if (!isEnded(task)) titles.set(normalizeTitle(task.title), `open task ${task.id}`);
  }
  const pending = proposals.filter(p => p.status === 'pending').sort((a, b) => a.proposedAt - b.proposedAt);
  const ranked = new Map(pending.map(p => [p, assess(p, titles)]));
  return proposals.map<KanbanProposal & { triage?: Triage }>(p => p.status === 'pending' ? { ...p, triage: ranked.get(p) } : p)
    .sort((a, b) => (a.triage ? rank[a.triage.kind] : 3) - (b.triage ? rank[b.triage.kind] : 3));
}
