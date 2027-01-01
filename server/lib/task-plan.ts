/**
 * Plans a newly created task: links it to the open tasks it depends on and, when it is clearly
 * several separate pieces of work, splits it into ordered subtasks.
 * @module
 *
 * Runs in the background after POST /api/kanban/tasks so creating a card never waits on a model.
 * Dependencies come only from ids the model was shown; anything else is dropped. A split writes
 * 2-5 subtasks chained in series, and the original card then depends on the last one, so it runs
 * as the final integration/verification step. Set NERVE_TASK_PLAN=off to disable.
 */
import { runModel } from './attention-summaries.js';
import type { KanbanTask } from './kanban-store.js';

type RpcCall = Parameters<typeof runModel>[0];

export interface TaskPlan { deps: string[]; split: string[]; why?: string }

const OPEN = new Set(['backlog', 'todo', 'in-progress', 'review']);
const MAX_CANDIDATES = 80;

export function planCandidates(task: KanbanTask, all: readonly KanbanTask[]): KanbanTask[] {
  return all
    .filter((t) => t.id !== task.id && OPEN.has(t.status))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, MAX_CANDIDATES);
}

export function buildPlanPrompt(task: KanbanTask, candidates: readonly KanbanTask[]): string {
  const list = candidates.map((t) => `- ${t.id} [${t.status}]: ${t.title.slice(0, 140)}`).join('\n');
  return [
    'You plan a new task on a kanban board.',
    '1. DEPS: which existing open tasks must finish BEFORE the new task can start? Only real prerequisites (it needs their output), not merely related topics. Usually none.',
    '2. SPLIT: if the new task bundles clearly separate pieces of work, list 2-5 short ordered subtask titles. If it is one coherent piece of work, answer none. Do not split small or single-purpose tasks.',
    '',
    'Existing open tasks (id [status]: title):',
    list || '(none)',
    '',
    `New task title: ${task.title}`,
    task.description && task.description !== task.title ? `New task description: ${task.description.slice(0, 2000)}` : '',
    '',
    'Answer with exactly these lines:',
    'DEPS: <comma-separated ids from the list, or none>',
    'SPLIT: <subtask titles separated by " | ", or none>',
    'WHY: <under 20 words>',
  ].filter((l) => l !== '').join('\n');
}

export function parsePlanAnswer(text: string, ids: readonly string[]): TaskPlan | null {
  const depLine = /DEPS\s*:\s*(.*)/i.exec(text)?.[1]?.trim();
  const splitLine = /SPLIT\s*:\s*(.*)/i.exec(text)?.[1]?.trim();
  if (depLine === undefined && splitLine === undefined) return null;
  const known = new Set(ids);
  const deps = /^none\b/i.test(depLine ?? 'none') ? []
    : [...new Set((depLine ?? '').split(/[,\s]+/).map((s) => s.replace(/[`*#]/g, '')).filter((s) => known.has(s)))].slice(0, 10);
  let split = /^none\b/i.test(splitLine ?? 'none') ? []
    : (splitLine ?? '').split('|').map((s) => s.replace(/^\s*(?:\d+[.)]\s*|[-*]\s+)/, '').trim()).filter((s) => s.length >= 3).map((s) => s.slice(0, 200));
  if (split.length < 2) split = [];
  return { deps, split: split.slice(0, 5), why: /WHY\s*:\s*(.+)/i.exec(text)?.[1]?.trim() };
}

type CreateInput = Parameters<import('./kanban-store.js').KanbanStore['createTask']>[0];
export interface PlanStore {
  getTask(id: string): Promise<KanbanTask>;
  createTask(input: CreateInput): Promise<KanbanTask>;
  updateTask(id: string, version: number, patch: Pick<Partial<KanbanTask>, 'prerequisiteIds' | 'feedback'>, actor?: string): Promise<KanbanTask>;
}

export const PLAN_ACTOR = 'agent:nerve-planner' as const;

export async function planNewTask(
  store: PlanStore, task: KanbanTask, all: readonly KanbanTask[],
  { rpc, modelRef, agent = 'nexus', timeoutMs = 90_000 }: { rpc: RpcCall; modelRef?: string; agent?: string; timeoutMs?: number },
): Promise<TaskPlan | null> {
  if (task.status !== 'backlog' && task.status !== 'todo') return null;
  const candidates = planCandidates(task, all);
  const raw = await runModel(rpc, { sessionKey: `agent:${agent}:kanban-plan`, prompt: buildPlanPrompt(task, candidates), modelRef, timeoutMs, what: 'Planning' });
  const plan = parsePlanAnswer(raw, candidates.map((t) => t.id));
  if (!plan || (!plan.deps.length && !plan.split.length)) return plan;

  // Re-read: the card may have been edited, started or deleted while the model thought.
  let current = await store.getTask(task.id);
  if (current.status !== 'backlog' && current.status !== 'todo') return null;
  const prereqs = new Set(current.prerequisiteIds ?? []);
  for (const d of plan.deps) prereqs.add(d);

  const subIds: string[] = [];
  let prev: string[] = plan.deps.slice();
  for (const title of plan.split) {
    const sub = await store.createTask({
      title, description: `Part of “${current.title}” (#${current.id}).`,
      status: current.status, priority: current.priority, createdBy: current.createdBy,
      assignee: current.assignee, labels: current.labels, prerequisiteIds: prev.length ? prev : undefined,
    });
    subIds.push(sub.id);
    prev = [sub.id];
  }
  if (subIds.length) prereqs.add(subIds[subIds.length - 1]);

  const note = [
    plan.deps.length ? `Linked prerequisites: ${plan.deps.map((d) => '#' + d).join(', ')}.` : '',
    subIds.length ? `Split into ${subIds.length} subtasks in series: ${subIds.map((d) => '#' + d).join(' → ')}; this card runs last.` : '',
    plan.why ? `(${plan.why})` : '',
  ].filter(Boolean).join(' ');
  current = await store.getTask(task.id);
  await store.updateTask(current.id, current.version, {
    prerequisiteIds: [...prereqs].slice(0, 50),
    feedback: [...(current.feedback ?? []), { at: Date.now(), by: PLAN_ACTOR, note }],
  }, PLAN_ACTOR);
  return plan;
}
