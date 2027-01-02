/**
 * Kanban task store — JSON file persistence with mutex-protected I/O.
 *
 * Runtime data lives under `${NERVE_DATA_DIR:-~/.nerve}/kanban/tasks.json`.
 * Legacy installs may still have data under `server-dist/data/kanban/` or
 * `server/data/kanban/`, so the store performs a one-time migration into the
 * canonical runtime directory on first init. Every mutating operation acquires
 * the store mutex, reads the file, applies the change, and writes back
 * atomically. CAS version checks prevent stale overwrites.
 * @module
 */

import { admissionBlock, operatorApprovedIds, candidates, dispatcher } from './kanban-dispatch.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { canonicalizeKanbanAssignee, InvalidKanbanAssigneeError } from './kanban-assignee.js';
import { createMutex } from './mutex.js';
import type { TaskAttachment } from './kanban-attachments.js';
import { createTriageOf, rerouteSteward, TRIAGE_ACTOR } from './kanban-triage.js';
import { automaticEvidence, triageProposals } from './kanban-review.js';
import type { KanbanTriageConfig, TriageLabelRecord } from './kanban-triage.js';
import { classifyTaskOutcome, hasDeliveryEvidence, safeToRetry, resolveOutcomeHandling, DEFAULT_OUTCOME_HANDLING } from './kanban-outcome.js';
import type { OutcomeHandlingPatch, OutcomeRecord, TaskOutcome, TaskOutcomeKind } from './kanban-outcome.js';

// ── Helpers ──────────────────────────────────────────────────────────

/** Derive a URL-safe slug from a task title, capped at `max` chars. */
function slugify(title: string, max = 30): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/** Build a unique task ID from the title, appending -2, -3… on collision. */
function uniqueSlugId(title: string, existingIds: Set<string>): string {
  const base = slugify(title) || 'task';
  if (!existingIds.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
}

export class InvalidPrerequisiteError extends Error {}

// An unresolved reference must never silently point at a new task with the same title.
function reservedIds(tasks: KanbanTask[]) {
  const ids = new Set<string>();
  for (const task of tasks) {
    ids.add(task.id);
    for (const id of task.prerequisiteIds ?? []) ids.add(id);
  }
  return ids;
}

/** Check the same locked snapshot as the versioned write. */
function validatePrerequisites(tasks: KanbanTask[], id: string, ids: string[]) {
  if (ids.length > 50) throw new InvalidPrerequisiteError('Choose at most 50 prerequisites.');
  if (ids.includes(id)) throw new InvalidPrerequisiteError('A task cannot wait on itself.');
  if (new Set(ids).size !== ids.length) throw new InvalidPrerequisiteError('A prerequisite appears twice.');
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (ids.some(key => !byId.has(key))) throw new InvalidPrerequisiteError('Remove or replace missing prerequisites.');
  const pending = ids.slice();
  const visited = new Set<string>();
  while (pending.length) {
    const key = pending.pop()!;
    if (key === id) throw new InvalidPrerequisiteError('This link would create a cycle.');
    if (visited.has(key)) continue;
    visited.add(key);
    for (const parent of byId.get(key)?.prerequisiteIds ?? []) pending.push(parent);
  }
}

const runKeySequenceByBase = new Map<string, number>();

/** Build a human-readable run key that stays unique across same-millisecond reruns. */
function uniqueRunSessionKey(id: string, now: number): string {
  const base = `kb-${id}-${now}`;
  const nextSequence = (runKeySequenceByBase.get(base) ?? 0) + 1;
  runKeySequenceByBase.set(base, nextSequence);
  return nextSequence === 1 ? base : `${base}-${nextSequence.toString(36)}`;
}

/** Whether `value` names this run: its own key, its child session's, or the gateway's run id. */
export function matchesRunIdentifier(run: TaskRunLink, value: string): boolean {
  return value === run.sessionKey
    || value === run.childSessionKey
    || value === run.sessionId
    || value === run.runId;
}

function canonicalizeProposalPayloadAssignee(payload: Record<string, unknown>): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(payload, 'assignee')) return payload;
  return {
    ...payload,
    assignee: payload.assignee == null
      ? undefined
      : canonicalizeKanbanAssignee(String(payload.assignee)),
  };
}

// ── Types ────────────────────────────────────────────────────────────

/** Built-in status keys that ship with the default board config. */
export const BUILT_IN_STATUSES = ['backlog', 'todo', 'in-progress', 'review', 'done', 'cancelled'] as const;
export type BuiltInStatus = typeof BUILT_IN_STATUSES[number];

/**
 * TaskStatus is a string so users can define custom column keys.
 * Built-in values are still the recommended defaults.
 */
export type TaskStatus = string;
export type TaskPriority = 'critical' | 'high' | 'normal' | 'low';
export type TaskActor = 'operator' | `agent:${string}`;

export interface TaskFeedback {
  at: number;
  by: TaskActor;
  note: string;
  /**
   * On a reject: the result the note sent back (reject clears the task's own), so the next run's
   * instructions can show the agent what the note is about. Capped at FEEDBACK_RESULT_MAX_CHARS.
   */
  result?: string;
}

export interface TaskRunLink {
  sessionKey: string;
  phase?: 'queued' | 'executing';
  /** The actual launch root, independent of later assignee or gateway default changes. */
  parentSessionKey?: string;
  /** The worker finished, but its result could not be read. Retry only reads history. */
  resultUnavailable?: boolean;
  childSessionKey?: string;
  sessionId?: string;
  runId?: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'done' | 'error' | 'aborted';
  error?: string;
}

/** Keeps `completedAt` in step with a status change: stamped on entering done, dropped on leaving. */
export function stampCompletion(task: { status: TaskStatus; completedAt?: number }, previous: TaskStatus, now: number): void {
  if (task.status !== 'done') delete task.completedAt;
  else if (previous !== 'done') task.completedAt = now;
}

/**
 * Keeps `reviewAt` in step with a change to a task: stamped when it enters review and when it gets
 * a new result there, dropped when it leaves. A note, a label or a new place in the column is not
 * something new to review. `before` is the task as it was.
 *
 * A task that was in review before this time was kept has none. Its first edit gives it the time it
 * was shown as ready at until then, so later edits no longer make it look new.
 */
export function stampReview(task: KanbanTask, before: KanbanTask, now: number): void {
  if (task.status !== 'review') delete task.reviewAt;
  else if (before.status !== 'review' || (task.result?.trim() && task.result !== before.result)) task.reviewAt = now;
  else task.reviewAt ??= before.resultAt ?? before.run?.endedAt ?? before.updatedAt;
}

/**
 * A card that lands outside in-progress with its run still running would sit in its new column as
 * live work for good, because nothing polls it there. That includes a card already stuck that way,
 * which clears on its next move. End the run as aborted, the way abortTask does. The route stops
 * the agent session; the store only records the end of the run.
 */
function abortRunOnLeave(task: KanbanTask, previous: TaskStatus, now: number): void {
  if (task.status === previous || task.status === 'in-progress') return;
  if (task.run?.status !== 'running') return;
  task.run = { ...task.run, status: 'aborted', endedAt: now };
  delete task.run.phase;
}

export interface KanbanTask {
  id: string;
  prerequisiteIds?: string[];
  /** Slugs may be reused after deletion. Older cards predate creation IDs. */
  creationId?: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: TaskPriority;
  createdBy: TaskActor;
  createdAt: number;
  updatedAt: number;
  version: number;
  sourceSessionKey?: string;
  assignee?: TaskActor;
  labels: string[];
  columnOrder: number;
  delivery?: { verifiedAt: number; method: 'operator' | 'automatic'; withoutCorrection: boolean };
  approvalBlock?: string;
  approvalNeedsEvidence?: boolean;
  unresolvedPrerequisiteCount?: number;
  run?: TaskRunLink;
  result?: string;
  resultAt?: number;
  /** When the task last moved into done; cleared when it leaves. Reorders do not touch it. */
  completedAt?: number;
  /** When the task last entered review or got a new result there; cleared when it leaves. Other edits do not touch it. */
  reviewAt?: number;
  model?: string;
  thinking?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'adaptive' | 'max' | 'ultra';
  dueAt?: number;
  estimateMin?: number;
  actualMin?: number;
  attachments?: TaskAttachment[];
  feedback: TaskFeedback[];
  /** Written by the triage sweep only, so it can tell when the operator undid one of its duplicate labels. */
  triageLabels?: TriageLabelRecord;
  /** Classification of the latest completed run (success, partial, failure, refusal, no-result). */
  outcome?: TaskOutcome;
  /** Every completed run's classification on this card, kept for learning which agent/model succeeds. */
  outcomeHistory?: OutcomeRecord[];
}

import type { KanbanAgentGuidanceConfig } from './kanban-guidance.js';

export interface KanbanBoardConfig {
  columns: Array<{
    key: string;
    title: string;
    visible: boolean;
  }>;
  defaults: {
    status: TaskStatus;
    priority: TaskPriority;
  };
  proposalPolicy: 'confirm' | 'auto';
  /** Most cards that may sit in In Progress with a run going at once; the auto-dispatcher fills up to this. */
  maxConcurrentRuns?: number;
  /** Legacy board preference; never expands the global limit. */
  perAgentFreeRun?: boolean;
  defaultModel?: string;
  defaultThinking?: string;
  triage?: KanbanTriageConfig;
  /** Proposal guidance injected into agent prompts (see kanban-guidance.ts). */
  agentGuidance?: Partial<KanbanAgentGuidanceConfig>;
  /** What happens after a completed run is classified (see kanban-outcome.ts). */
  outcomeHandling?: OutcomeHandlingPatch;
}

// ── Proposals ────────────────────────────────────────────────────────

export type ProposalStatus = 'pending' | 'approved' | 'rejected';

export interface KanbanProposal {
  sourceTaskId?: string;
  id: string;
  type: 'create' | 'update';
  payload: Record<string, unknown>;
  sourceSessionKey?: string;
  proposedBy: TaskActor;
  proposedAt: number;
  status: ProposalStatus;
  version: number;
  resolvedAt?: number;
  resolvedBy?: TaskActor;
  reason?: string;
  resultTaskId?: string;
  resultCreationId?: string;
}

export interface CreateProposalInput {
  sourceTaskId?: string;
  type: 'create' | 'update';
  payload: Record<string, unknown>;
  sourceSessionKey?: string;
  proposedBy: TaskActor;
}

export class ProposalNotFoundError extends Error {
  constructor(id: string) {
    super(`Proposal not found: ${id}`);
    this.name = 'ProposalNotFoundError';
  }
}

export class ProposalAlreadyResolvedError extends Error {
  proposal: KanbanProposal;
  constructor(proposal: KanbanProposal) {
    super(`Proposal already resolved: ${proposal.id} (${proposal.status})`);
    this.name = 'ProposalAlreadyResolvedError';
    this.proposal = proposal;
  }
}

export interface StoreData {
  tasks: KanbanTask[];
  proposals: KanbanProposal[];
  config: KanbanBoardConfig;
  meta: {
    schemaVersion: number;
    updatedAt: number;
  };
}

// ── Pagination envelope ──────────────────────────────────────────────

export interface TaskListResult {
  items: KanbanTask[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

// ── Filter options ───────────────────────────────────────────────────

export interface TaskFilters {
  status?: TaskStatus[];
  priority?: TaskPriority[];
  assignee?: string;
  label?: string;
  labels?: string[];
  q?: string;
  limit?: number;
  offset?: number;
}

// ── Version-conflict error ───────────────────────────────────────────

export class VersionConflictError extends Error {
  serverVersion: number;
  latest: KanbanTask;
  constructor(serverVersion: number, latest: KanbanTask, reason = 'version_conflict') {
    super(reason);
    this.name = 'VersionConflictError';
    this.serverVersion = serverVersion;
    this.latest = latest;
  }
}

export class TaskNotFoundError extends Error {
  constructor(id: string) {
    super(`Task not found: ${id}`);
    this.name = 'TaskNotFoundError';
  }
}

export class InvalidTaskStatusError extends Error {
  status: string;
  allowed: string[];
  constructor(status: string, allowed: Iterable<string>) {
    const allowedList = [...allowed];
    super(`Invalid task status: ${status}`);
    this.name = 'InvalidTaskStatusError';
    this.status = status;
    this.allowed = allowedList;
  }
}

export class InvalidBoardConfigError extends Error {
  details: string;
  statuses: string[];
  constructor(details: string, statuses: Iterable<string> = []) {
    const statusList = [...statuses];
    super(details);
    this.name = 'InvalidBoardConfigError';
    this.details = details;
    this.statuses = statusList;
  }
}

export class InvalidTransitionError extends Error {
  from: TaskStatus;
  to: TaskStatus;
  constructor(from: TaskStatus, to: TaskStatus, message: string) {
    super(message);
    this.name = 'InvalidTransitionError';
    this.from = from;
    this.to = to;
  }
}

// ── Constants ────────────────────────────────────────────────────────

const CURRENT_SCHEMA_VERSION = 1;
/** The most of a sent-back result a reject's feedback entry keeps: feedback rides on every read of the board. */
const FEEDBACK_RESULT_MAX_CHARS = 4_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const STATUS_ORDER: Record<string, number> = {
  backlog: 0,
  todo: 1,
  'in-progress': 2,
  review: 3,
  done: 4,
  cancelled: 5,
};

const REQUIRED_BOARD_COLUMNS: TaskStatus[] = ['backlog', 'todo', 'in-progress', 'review', 'done'];
const VALID_TASK_STATUSES = new Set<string>(BUILT_IN_STATUSES);
const VALID_TASK_PRIORITIES = new Set<TaskPriority>(['critical', 'high', 'normal', 'low']);

function sanitizeLabels(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((item): item is string => typeof item === 'string');
}

function sanitizePriority(raw: unknown): TaskPriority | undefined {
  return typeof raw === 'string' && VALID_TASK_PRIORITIES.has(raw as TaskPriority)
    ? (raw as TaskPriority)
    : undefined;
}

function getConfiguredStatuses(config: KanbanBoardConfig): TaskStatus[] {
  return config.columns.map((column) => column.key);
}

/**
 * Where a task stands, for a refusal a person reads, named as the board shows the column
 * (columnTitle in the app): a title the operator gave as typed, a stock one in sentence case.
 */
function columnTitleOf(config: KanbanBoardConfig, status: TaskStatus): string {
  const title = config.columns.find((column) => column.key === status)?.title?.trim();
  const stock = DEFAULT_CONFIG.columns.find((column) => column.key === status)?.title;
  if (title && title !== stock) return title;
  const words = stock ?? status.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

function getStatusOrderMap(config: KanbanBoardConfig): Map<string, number> {
  return new Map(config.columns.map((column, index) => [column.key, index] as const));
}

function getAllowedTaskStatuses(config: KanbanBoardConfig): Set<string> {
  return new Set([...BUILT_IN_STATUSES, ...getConfiguredStatuses(config)]);
}

function isAllowedTaskStatus(value: string, config: KanbanBoardConfig): boolean {
  return getAllowedTaskStatuses(config).has(value);
}

function normalizeTaskStatus(value: unknown, configColumns?: TaskStatus[]): TaskStatus {
  if (typeof value !== 'string') return DEFAULT_CONFIG.defaults.status;
  // Accept built-in statuses or any key defined in the current board config
  if (VALID_TASK_STATUSES.has(value)) return value;
  if (configColumns && configColumns.includes(value)) return value;
  return DEFAULT_CONFIG.defaults.status;
}

function normalizeTaskPriority(value: unknown): TaskPriority {
  if (value === 'medium') return 'normal';
  return typeof value === 'string' && VALID_TASK_PRIORITIES.has(value as TaskPriority)
    ? (value as TaskPriority)
    : DEFAULT_CONFIG.defaults.priority;
}

const DEFAULT_CONFIG: KanbanBoardConfig = {
  columns: [
    { key: 'backlog', title: 'Backlog', visible: true },
    { key: 'todo', title: 'To Do', visible: true },
    { key: 'in-progress', title: 'In Progress', visible: true },
    { key: 'review', title: 'Review', visible: true },
    { key: 'done', title: 'Done', visible: true },
    { key: 'cancelled', title: 'Cancelled', visible: false },
  ],
  defaults: {
    status: 'todo',
    priority: 'normal',
  },
  proposalPolicy: 'confirm',
  maxConcurrentRuns: 6,
  perAgentFreeRun: true,
  outcomeHandling: structuredClone(DEFAULT_OUTCOME_HANDLING),
};

function emptyStore(): StoreData {
  return {
    tasks: [],
    proposals: [],
    config: structuredClone(DEFAULT_CONFIG),
    meta: { schemaVersion: CURRENT_SCHEMA_VERSION, updatedAt: Date.now() },
  };
}

// ── Audit log ────────────────────────────────────────────────────────

export type AuditAction = 'create' | 'update' | 'delete' | 'reorder' | 'config_update'
  | 'execute' | 'start_failed' | 'approve' | 'reject' | 'abort' | 'complete_run'
  | 'proposal_create' | 'proposal_approve' | 'proposal_reject' | 'outcome_retry' | 'outcome_set' | 'reconcile';

interface AuditEntry {
  ts: number;
  action: AuditAction;
  taskId?: string;
  actor?: string;
  detail?: string;
}

function needsDelivery(task: KanbanTask): boolean {
  return Boolean(task.run || task.delivery || task.outcome || task.outcomeHistory?.length || task.result !== undefined
    || task.resultAt !== undefined || task.prerequisiteIds?.length || task.sourceSessionKey
    || task.createdBy?.startsWith('agent:') || task.assignee?.startsWith('agent:') || task.labels?.includes('auto-run'));
}

function runBlock(task: KanbanTask): string | undefined {
  const run = task.run;
  if (run?.resultUnavailable) return 'Recover the original result before approving this task.';
  if (run && (run.status !== 'done' || run.error)) return `The run is ${run.status}. A successful terminal run is required.`;
}

function evidenceBlock(task: KanbanTask): string | undefined {
  if (!needsDelivery(task)) return;
  if (task.outcome?.kind === 'success') {
    if (hasDeliveryEvidence(task.result)) return;
    if (task.outcome.setBy === 'operator' && task.outcome.reason.startsWith('corrected by you: ')
      && hasDeliveryEvidence(task.outcome.reason.slice('corrected by you: '.length))) return;
    const { delivery } = task;
    if (delivery?.method === 'operator' && !delivery.withoutCorrection && task.outcome.setBy === 'operator'
      && task.feedback.some(f => f.by === 'operator' && f.at === delivery.verifiedAt && hasDeliveryEvidence(f.note))) return;
  }
  return 'Delivery is not verified. Provide specific evidence of completed work or send the task back.';
}

function approvalState(task: KanbanTask, done?: Set<string>) {
  const missing = task.prerequisiteIds?.filter(id => !done?.has(id));
  const state: Pick<KanbanTask, 'approvalBlock' | 'approvalNeedsEvidence' | 'unresolvedPrerequisiteCount'> = {};
  if (missing && task.prerequisiteIds?.length) state.unresolvedPrerequisiteCount = missing.length;
  if (task.status === 'review') {
    const blocked = missing?.length ? `Unfinished prerequisites: ${missing.join(', ')}.` : runBlock(task);
    if (blocked) state.approvalBlock = blocked;
    else {
      const evidence = evidenceBlock(task);
      if (evidence) {
        state.approvalBlock = evidence;
        state.approvalNeedsEvidence = true;
      }
    }
  }
  return state;
}

function recordDelivery(task: KanbanTask, method: 'operator' | 'automatic', now: number) {
  task.delivery = {
    verifiedAt: now,
    method,
    withoutCorrection: Boolean(task.run && !task.outcome?.setBy && !task.outcome?.correctedFrom && !task.outcome?.attempt
      && task.outcomeHistory?.length === 1 && task.outcomeHistory[0].kind === 'success'
      && task.feedback.every(f => f.by === TRIAGE_ACTOR && !f.result)),
  };
}

function previousResult(task: KanbanTask): Pick<TaskFeedback, 'result'> {
  const result = task.result?.trim();
  if (!result) return {};
  return { result: result.length > FEEDBACK_RESULT_MAX_CHARS ? `${result.slice(0, FEEDBACK_RESULT_MAX_CHARS)}\n\n[truncated]` : result };
}

function classifyStoredResult(task: KanbanTask, config: KanbanBoardConfig): boolean {
  if (task.status !== 'review' && task.status !== 'done') return false;
  if ((!task.run && task.result === undefined && task.resultAt === undefined && !task.outcome)
    || task.outcome?.setBy || task.outcome?.action) return false;
  const classified = classifyTaskOutcome({
    result: task.result,
    error: task.run?.status === 'error' ? task.run.error || 'Run failed' : task.run?.error,
    resultUnavailable: task.run?.resultUnavailable,
  });
  const before = task.outcome;
  if (before?.kind === classified.kind && (before.reason === classified.reason || task.delivery?.method === 'automatic')) return false;
  const at = before?.at ?? task.resultAt ?? task.run?.endedAt ?? task.updatedAt;
  task.outcome = { ...before, ...classified, at };
  const history = task.outcomeHistory ??= [];
  const last = history.at(-1);
  if (last && (before || last.at === at)) last.kind = classified.kind;
  else if (task.run || task.result !== undefined || task.resultAt !== undefined) {
    history.push({ at, kind: classified.kind, assignee: task.assignee, model: task.model ?? config.defaultModel });
  }
  return true;
}

/** Only independently supported roots and their fully resolved descendants count, even on a cyclic legacy board. */
function supportedDoneIds(tasks: KanbanTask[]): Set<string> {
  const resolved = new Set<string>();
  const waiting = new Map<string, KanbanTask[]>();
  const remaining = new Map<string, number>();
  for (const task of tasks) {
    if (task.status !== 'done' || runBlock(task) || evidenceBlock(task)) continue;
    if (!task.prerequisiteIds?.length) resolved.add(task.id);
    else {
      remaining.set(task.id, task.prerequisiteIds.length);
      for (const id of task.prerequisiteIds) {
        const children = waiting.get(id);
        if (children) children.push(task);
        else waiting.set(id, [task]);
      }
    }
  }
  for (const id of resolved) {
    for (const child of waiting.get(id) ?? []) {
      const count = remaining.get(child.id)! - 1;
      remaining.set(child.id, count);
      if (!count) resolved.add(child.id);
    }
  }
  return resolved;
}

function validateEdit(data: StoreData, task: KanbanTask, before?: KanbanTask, operator = true) {
  const from = before?.status ?? data.config.defaults.status;
  if (task.status === 'done') {
    if (from !== 'done' || !before) {
      if (!operator || needsDelivery(task) || (before && needsDelivery(before))) {
        throw new InvalidTransitionError(from, 'done', 'Move this task to review and approve verified delivery with all prerequisites complete.');
      }
    } else if (task.result !== before.result || task.resultAt !== before.resultAt
      || task.prerequisiteIds !== before.prerequisiteIds || (needsDelivery(task) && !needsDelivery(before))) {
      throw new InvalidTransitionError(from, 'review', 'Reopen this task before changing its delivery evidence or prerequisites.');
    }
  } else {
    delete task.delivery;
  }
  if (before) {
    if (before.run && (before.result !== task.result || before.resultAt !== task.resultAt)) {
      throw new InvalidTransitionError(from, task.status, 'Run identity and original results can only be changed by the run workflow.');
    }
    stampCompletion(task, from, task.updatedAt);
    stampReview(task, before, task.updatedAt);
    abortRunOnLeave(task, from, task.updatedAt);
  }
  classifyStoredResult(task, data.config);
}

function proposalPrerequisites(data: StoreData, id: string, value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(link => typeof link === 'string')) {
    throw new InvalidPrerequisiteError('Choose a list of prerequisite IDs.');
  }
  validatePrerequisites(data.tasks, id, value);
  return value.slice();
}

export function canRecoverResult(task: KanbanTask): boolean {
  const { run, outcome, status } = task;
  if (!run || !['todo', 'backlog', 'review'].includes(status) || outcome?.setBy || outcome?.action
    || run.status === 'aborted' || run.status === 'running' || run.sessionKey.startsWith('kanban-not-started:')) return false;
  if (run.resultUnavailable) return true;
  if (run.status === 'done') return status === 'review' && outcome?.kind === 'no-result';
  if (!run.childSessionKey && !run.sessionId && !run.runId && run.error?.startsWith('Spawn failed:')) return false;
  return Boolean(run.childSessionKey || run.sessionId || run.runId || /\b(?:stop(?:ped)?|interrupt(?:ed)?|timed?[ -]?out|killed|aborted|failed|lost)\b/i.test(run.error ?? ''));
}

function requireAdmission(data: StoreData, task: KanbanTask) {
  const reason = admissionBlock(data.tasks, task, data.config.maxConcurrentRuns ?? DEFAULT_CONFIG.maxConcurrentRuns!);
  if (reason) throw new InvalidTransitionError(task.status, 'in-progress', reason);
}

function requireOutcome(task: KanbanTask, expected: { version: number; sessionKey: string }) {
  if (task.version !== expected.version || !task.run || task.run.sessionKey !== expected.sessionKey) {
    throw new VersionConflictError(task.version, task);
  }
  if (task.status !== 'review' || runBlock(task) || !task.outcome || task.outcome.setBy || task.outcome.action || task.outcome.kind === 'success') {
    throw new InvalidTransitionError(task.status, 'todo', 'This run is not awaiting outcome handling.');
  }
  return task.outcome;
}

// ── Store class ──────────────────────────────────────────────────────

// One writer per board file: instances in this process share a mutex, and other processes
// (an old and a new server overlapping during a restart) are excluded by an O_EXCL lock file.
const FILE_MUTEXES = new Map<string, ReturnType<typeof createMutex>>();
const LOCK_STALE_MS = 30_000;
async function acquireFileLock(lockPath: string): Promise<() => Promise<void>> {
  await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const handle = await fs.promises.open(lockPath, 'wx');
      await handle.writeFile(`${process.pid} ${Date.now()}`);
      await handle.close();
      return () => fs.promises.rm(lockPath, { force: true });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const stat = await fs.promises.stat(lockPath).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) { await fs.promises.rm(lockPath, { force: true }); continue; }
      if (attempt > 2000) throw new Error(`Kanban store lock busy: ${lockPath}`);
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 10));
    }
  }
}
function fileLocked(filePath: string): ReturnType<typeof createMutex> {
  let mutex = FILE_MUTEXES.get(filePath);
  if (!mutex) FILE_MUTEXES.set(filePath, mutex = createMutex());
  const inProcess = mutex;
  return (async <T>(fn: () => Promise<T>): Promise<T> => inProcess(async () => {
    const release = await acquireFileLock(`${filePath}.lock`);
    try { return await fn(); } finally { await release(); }
  })) as ReturnType<typeof createMutex>;
}

export class KanbanStore {
  private readonly filePath: string;
  private readonly auditPath: string;
  private readonly withLock: ReturnType<typeof createMutex>;
  private readonly legacyCandidatePaths: string[];
  private initialized = false;
  // Only list reads share this snapshot. Mutations always read a private copy under the lock.
  private snapshot?: { stamp: string; revision: string; data: StoreData };

  constructor(filePath?: string) {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const projectRoot = process.env.NERVE_PROJECT_ROOT || path.resolve(__dirname, '..', '..');
    const dataRoot = process.env.NERVE_DATA_DIR || path.join(os.homedir() || process.cwd(), '.nerve');
    const dataDir = path.join(dataRoot, 'kanban');
    this.filePath = filePath || path.join(dataDir, 'tasks.json');
    this.auditPath = path.join(path.dirname(this.filePath), 'audit.log');
    this.legacyCandidatePaths = filePath
      ? []
      : [
          path.join(projectRoot, 'server-dist', 'data', 'kanban', 'tasks.json'),
          path.join(projectRoot, 'server', 'data', 'kanban', 'tasks.json'),
        ];
    this.withLock = fileLocked(path.resolve(this.filePath));
  }

  // ── Low-level I/O ────────────────────────────────────────────────

  private async readRaw(): Promise<StoreData> {
    try {
      const raw = await fs.promises.readFile(this.filePath, 'utf-8');
      const data = JSON.parse(raw) as StoreData;
      return this.migrate(data);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return emptyStore();
      }
      throw err;
    }
  }

  private async writeRaw(data: StoreData): Promise<void> {
    data.meta.updatedAt = Date.now();
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });
    // Atomic write: write to temp file then rename
    const tmp = this.filePath + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.promises.rename(tmp, this.filePath);
    this.snapshot = undefined;
  }

  private async fileStamp(): Promise<string> {
    const stat = await fs.promises.stat(this.filePath, { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  }

  /** Called under the store lock. Reject a racing external edit rather than caching a torn read. */
  private async readSnapshot() {
    const stamp = await this.fileStamp();
    if (this.snapshot?.stamp === stamp) return this.snapshot;
    const data = await this.readRaw();
    if (await this.fileStamp() !== stamp) throw new Error('Board changed during read');
    this.snapshot = { stamp, data, revision: crypto.randomUUID() };
    return this.snapshot;
  }

  private migrate(data: StoreData): StoreData {
    // Future migrations go here, keyed on data.meta.schemaVersion
    if (!data.meta) {
      data.meta = { schemaVersion: CURRENT_SCHEMA_VERSION, updatedAt: Date.now() };
    }
    if (!data.config) {
      data.config = structuredClone(DEFAULT_CONFIG);
    }
    if (!Array.isArray(data.tasks)) {
      data.tasks = [];
    }
    if (!Array.isArray(data.proposals)) {
      data.proposals = [];
    }
    // Backfill missing config fields from defaults and strip retired fields
    if (!data.config.columns || data.config.columns.length === 0) {
      data.config.columns = structuredClone(DEFAULT_CONFIG.columns);
    } else {
      data.config.columns = data.config.columns.map(({ key, title, visible }) => ({
        key,
        title,
        visible,
      }));
    }
    if (!data.config.defaults || !data.config.defaults.status) {
      data.config.defaults = structuredClone(DEFAULT_CONFIG.defaults);
    }
    const configuredStatuses = getConfiguredStatuses(data.config);
    data.config.defaults.status = normalizeTaskStatus(data.config.defaults.status, configuredStatuses);
    data.config.defaults.priority = normalizeTaskPriority(data.config.defaults.priority);
    if (!data.config.proposalPolicy) {
      data.config.proposalPolicy = 'confirm';
    }
    if (!data.config.maxConcurrentRuns || data.config.maxConcurrentRuns < 1) {
      data.config.maxConcurrentRuns = DEFAULT_CONFIG.maxConcurrentRuns;
    }
    const legacyConfig = data.config as unknown as Record<string, unknown>;
    delete legacyConfig.reviewRequired;
    delete legacyConfig.allowDoneDragBypass;
    delete legacyConfig.quickViewLimit;
    data.config.outcomeHandling = resolveOutcomeHandling(data.config.outcomeHandling);
    data.tasks = data.tasks.map((task) => {
      const childSessionKey = task.run?.childSessionKey ?? task.run?.sessionId;
      task.feedback ??= [];
      task.labels ??= [];
      return {
        ...task,
        status: normalizeTaskStatus(task.status, configuredStatuses),
        priority: normalizeTaskPriority(task.priority),
        run: task.run
          ? {
              ...task.run,
              childSessionKey,
              sessionId: task.run.sessionId ?? childSessionKey,
            }
          : task.run,
      };
    });
    data.meta.schemaVersion = CURRENT_SCHEMA_VERSION;
    return data;
  }

  private async loadLegacyCandidate(filePath: string): Promise<{
    filePath: string;
    auditPath: string;
    data: StoreData;
    contentScore: number;
    mtimeMs: number;
  } | null> {
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as StoreData;
      const data = this.migrate(parsed);
      const stats = await fs.promises.stat(filePath);
      return {
        filePath,
        auditPath: path.join(path.dirname(filePath), 'audit.log'),
        data,
        contentScore: data.tasks.length + data.proposals.length,
        mtimeMs: stats.mtimeMs,
      };
    } catch {
      return null;
    }
  }

  private async migrateLegacyStoreIfNeeded(): Promise<boolean> {
    if (this.legacyCandidatePaths.length === 0) return false;

    const candidates = (await Promise.all(this.legacyCandidatePaths.map((filePath) => this.loadLegacyCandidate(filePath))))
      .filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null)
      .sort((a, b) => b.contentScore - a.contentScore || b.mtimeMs - a.mtimeMs);

    if (candidates.length === 0) return false;

    const selected = candidates[0];
    await this.writeRaw(selected.data);

    try {
      await fs.promises.copyFile(selected.auditPath, this.auditPath);
    } catch {
      // audit log migration is best-effort
    }

    console.log(`[kanban-store] migrated legacy store from ${selected.filePath} to ${this.filePath}`);
    return true;
  }

  private async audit(entry: AuditEntry): Promise<void> {
    try {
      const dir = path.dirname(this.auditPath);
      await fs.promises.mkdir(dir, { recursive: true });
      const line = JSON.stringify(entry) + '\n';
      await fs.promises.appendFile(this.auditPath, line);
    } catch {
      // audit is best-effort, never block mutations
    }
  }

  // ── Public API ───────────────────────────────────────────────────

  private async reconcile(data: StoreData, startup: boolean) {
    const now = Date.now();
    const changes = new Map<KanbanTask, string>();
    if (startup) {
      for (const task of data.tasks) {
        if (classifyStoredResult(task, data.config)) changes.set(task, `classified ${task.outcome!.kind}`);
      }
    }
    const supported = supportedDoneIds(data.tasks);
    if (startup) {
      const approved = operatorApprovedIds(data.proposals, data.tasks);
      for (const task of data.tasks) {
        if (task.run || task.delivery || task.result !== undefined || task.resultAt !== undefined || task.outcome || task.outcomeHistory?.length
          || task.status !== 'todo' || task.prerequisiteIds?.some(id => !supported.has(id))) continue;
        const assignee = rerouteSteward(task, data.tasks, data.config, approved);
        if (!assignee || assignee === task.assignee) continue;
        changes.set(task, `rerouted ${task.assignee} to ${assignee}`);
        task.assignee = assignee;
        task.feedback.push({ at: now, by: TRIAGE_ACTOR, note: `Nerve triage: auto-assigned via rule for ${assignee}. Clear the assignee to undo.` });
      }
    }
    let order = data.tasks.reduce((max, task) => task.status === 'review' ? Math.max(max, task.columnOrder ?? -1) : max, -1);
    for (const task of data.tasks) {
      if (task.status !== 'done' || supported.has(task.id)) continue;
      const missing = task.prerequisiteIds?.filter(id => !supported.has(id));
      const reason = missing?.length ? `Unfinished prerequisites: ${missing.join(', ')}.` : runBlock(task) ?? evidenceBlock(task);
      task.status = 'review';
      task.reviewAt = now;
      task.columnOrder = ++order;
      delete task.completedAt;
      delete task.delivery;
      task.feedback.push({ at: now, by: 'agent:nerve-outcome', note: `Reopened for review. ${reason}` });
      changes.set(task, `reopened for review: ${reason}`);
    }
    if (startup && !changes.size) return;
    for (const task of changes.keys()) {
      task.version = (task.version ?? 0) + 1;
      task.updatedAt = now;
    }
    await this.writeRaw(data);
    for (const [task, detail] of changes) {
      await this.audit({ ts: now, action: 'reconcile', taskId: task.id, detail });
    }
  }

  private async saveEdits(data: StoreData, invalidatesDone: boolean) {
    if (invalidatesDone) await this.reconcile(data, false);
    else await this.writeRaw(data);
  }

  private async initializeUnlocked() {
    try {
      await fs.promises.access(this.filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      if (!await this.migrateLegacyStoreIfNeeded()) await this.writeRaw(emptyStore());
    }
    await this.reconcile(await this.readRaw(), true);
    this.initialized = true;
  }

  async init(): Promise<void> {
    await this.withLock(() => this.initializeUnlocked());
  }

  private async withStore<T>(fn: () => Promise<T>): Promise<T> {
    return this.withLock(async () => {
      if (!this.initialized) await this.initializeUnlocked();
      return fn();
    });
  }

  // ── Tasks: List ──────────────────────────────────────────────────

  async listTasks(filters: TaskFilters = {}): Promise<TaskListResult> {
    const page = await this.readTaskPage(filters);
    return page.result!;
  }

  async dispatchQueue(since: number): Promise<KanbanTask[]> {
    return this.withStore(async () => {
      const { data } = await this.readSnapshot();
      const maxConcurrentRuns = data.config.maxConcurrentRuns ?? DEFAULT_CONFIG.maxConcurrentRuns;
      return candidates(data.tasks, since, Date.now(), maxConcurrentRuns, operatorApprovedIds(data.proposals, data.tasks), data.config.perAgentFreeRun ?? DEFAULT_CONFIG.perAgentFreeRun);
    });
  }

  async runningTasks(options: { includeRecovery?: boolean } = {}): Promise<KanbanTask[]> {
    return this.withStore(async () => {
      const { data } = await this.readSnapshot();
      return structuredClone(data.tasks.filter(task => (task.status === 'in-progress' && task.run?.status === 'running')
        || (options.includeRecovery && canRecoverResult(task))));
    });
  }

  async readTaskPage(filters: TaskFilters, knownRevisions?: ReadonlySet<string>) {
    return this.withStore(async () => {
      const { data, revision } = await this.readSnapshot();
      if (knownRevisions?.has(revision) || knownRevisions?.has('*')) return { revision, result: null };
      let tasks = data.tasks.slice();

      // Apply filters
      if (filters.status?.length) {
        const set = new Set(filters.status);
        tasks = tasks.filter((t) => set.has(t.status));
      }
      if (filters.priority?.length) {
        const set = new Set(filters.priority);
        tasks = tasks.filter((t) => set.has(t.priority));
      }
      if (filters.assignee) {
        tasks = tasks.filter((t) => t.assignee === filters.assignee);
      }
      if (filters.label) {
        tasks = tasks.filter((t) => t.labels.includes(filters.label!));
      }
      for (const label of filters.labels ?? []) {
        tasks = tasks.filter((task) => task.labels.includes(label));
      }
      if (filters.q) {
        const q = filters.q.toLowerCase();
        tasks = tasks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            (t.description?.toLowerCase().includes(q) ?? false) ||
            t.labels.some((l) => l.toLowerCase().includes(q)),
        );
      }

      const statusOrder = getStatusOrderMap(data.config);

      // Sort: status order → columnOrder → updatedAt desc
      tasks.sort((a, b) => {
        const statusDiff = (statusOrder.get(a.status) ?? STATUS_ORDER[a.status] ?? Number.MAX_SAFE_INTEGER)
          - (statusOrder.get(b.status) ?? STATUS_ORDER[b.status] ?? Number.MAX_SAFE_INTEGER);
        if (statusDiff !== 0) return statusDiff;
        const orderDiff = a.columnOrder - b.columnOrder;
        if (orderDiff !== 0) return orderDiff;
        return b.updatedAt - a.updatedAt;
      });

      const total = tasks.length;
      const rawLimit = typeof filters.limit === 'number' && Number.isFinite(filters.limit)
        ? Math.trunc(filters.limit)
        : DEFAULT_LIMIT;
      const rawOffset = typeof filters.offset === 'number' && Number.isFinite(filters.offset)
        ? Math.trunc(filters.offset)
        : 0;
      const limit = Math.min(Math.max(rawLimit, 1), MAX_LIMIT);
      const offset = Math.max(rawOffset, 0);
      const items = structuredClone(tasks.slice(offset, offset + limit));
      const done = items.some(task => task.prerequisiteIds?.length) ? supportedDoneIds(data.tasks) : undefined;
      for (const task of items) {
        if (task.status === 'review' || task.prerequisiteIds?.length) Object.assign(task, approvalState(task, done));
      }
      return { revision, config: structuredClone(data.config), result: { items, total, limit, offset, hasMore: offset + limit < total } };
    });
  }

  // ── Tasks: Get ───────────────────────────────────────────────────

  async getTask(id: string): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const task = data.tasks.find((t) => t.id === id);
      if (!task) throw new TaskNotFoundError(id);
      if (task.status === 'review' || task.prerequisiteIds?.length) {
        Object.assign(task, approvalState(task, task.prerequisiteIds?.length ? supportedDoneIds(data.tasks) : undefined));
      }
      return task;
    });
  }

  // ── Tasks: Create ────────────────────────────────────────────────

  async createTask(input: {
    title: string;
    prerequisiteIds?: string[];
    description?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    createdBy: TaskActor;
    sourceSessionKey?: string;
    assignee?: TaskActor;
    labels?: string[];
    model?: string;
    thinking?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'adaptive' | 'max' | 'ultra';
    dueAt?: number;
    estimateMin?: number;
  }): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();

      if (input.status && !isAllowedTaskStatus(input.status, data.config)) {
        throw new InvalidTaskStatusError(input.status, getAllowedTaskStatuses(data.config));
      }

      // Compute columnOrder — append to end of target column
      const targetStatus = input.status ?? data.config.defaults.status;
      const maxOrder = data.tasks
        .filter((t) => t.status === targetStatus)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);

      const now = Date.now();
      const existingIds = reservedIds(data.tasks);
      const assignee = input.assignee == null
        ? undefined
        : canonicalizeKanbanAssignee(input.assignee);
      const task: KanbanTask = {
        id: uniqueSlugId(input.title, existingIds),
        creationId: crypto.randomUUID(),
        title: input.title,
        description: input.description,
        status: targetStatus,
        // A card made straight into done was finished now, so Today can place it.
        ...(targetStatus === 'done' ? { completedAt: now } : {}),
        ...(targetStatus === 'review' ? { reviewAt: now } : {}),
        priority: input.priority ?? data.config.defaults.priority,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
        version: 1,
        sourceSessionKey: input.sourceSessionKey,
        assignee,
        labels: input.labels ?? [],
        columnOrder: maxOrder + 1,
        model: input.model,
        thinking: input.thinking,
        dueAt: input.dueAt,
        estimateMin: input.estimateMin,
        feedback: [],
      };

      if (input.prerequisiteIds?.length) {
        task.prerequisiteIds = input.prerequisiteIds.slice();
        validatePrerequisites(data.tasks, task.id, task.prerequisiteIds);
      }
      validateEdit(data, task, undefined, input.createdBy === 'operator');
      data.tasks.push(task);
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'create', taskId: task.id, actor: input.createdBy });
      return task;
    });
  }

  // ── Tasks: Update (with CAS) ─────────────────────────────────────

  async updateTask(
    id: string,
    version: number,
    patch: Partial<
      Pick<
        KanbanTask,
        | 'title'
        | 'description'
        | 'status'
        | 'priority'
        | 'assignee'
        | 'labels'
        | 'model'
        | 'thinking'
        | 'dueAt'
        | 'estimateMin'
        | 'actualMin'
        | 'result'
        | 'resultAt'
        | 'feedback'
        | 'triageLabels'
        | 'prerequisiteIds'
      >
    >,
    actor?: string,
    expected?: {
      creationId?: string | null;
      prerequisiteCreations?: { id: string; creationId: string | null }[];
    },
  ): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);

      const task = data.tasks[idx];
      if (task.version !== version ||
          (expected?.creationId !== undefined && (task.creationId ?? null) !== expected.creationId)) {
        throw new VersionConflictError(task.version, task);
      }

      if (patch.status && !isAllowedTaskStatus(patch.status, data.config)) {
        throw new InvalidTaskStatusError(patch.status, getAllowedTaskStatuses(data.config));
      }

      // Apply patch
      const normalizedPatch = { ...patch };
      if ('run' in patch || 'outcome' in patch || 'outcomeHistory' in patch || 'delivery' in patch) {
        throw new InvalidTransitionError(task.status, task.status, 'Run and delivery records belong to the run workflow.');
      }
      if (patch.prerequisiteIds !== undefined) {
        normalizedPatch.prerequisiteIds = patch.prerequisiteIds.slice();
        validatePrerequisites(data.tasks, id, normalizedPatch.prerequisiteIds);
        // A slug is reserved only once a link exists. A picker can still be holding
        // an older task with this slug when we take the write lock.
        if (expected?.prerequisiteCreations) {
          const current = new Map(data.tasks.map(row => [row.id, row.creationId ?? null]));
          for (const link of expected.prerequisiteCreations) {
            if (current.get(link.id) !== link.creationId) {
              throw new InvalidPrerequisiteError('A prerequisite was replaced. Remove it and select it again.');
            }
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'assignee')) {
        normalizedPatch.assignee = patch.assignee == null
          ? undefined
          : canonicalizeKanbanAssignee(patch.assignee);
      }

      const now = Date.now();
      const updated: KanbanTask = {
        ...task,
        ...normalizedPatch,
        updatedAt: now,
        version: task.version + 1,
      };

      // If status changed, re-compute columnOrder (append to end of new column)
      if (normalizedPatch.status && normalizedPatch.status !== task.status) {
        const maxOrder = data.tasks
          .filter((t) => t.status === normalizedPatch.status && t.id !== id)
          .reduce((max, t) => Math.max(max, t.columnOrder), -1);
        updated.columnOrder = maxOrder + 1;
      }
      validateEdit(data, updated, task, !actor || actor === 'operator');

      data.tasks[idx] = updated;
      await this.saveEdits(data, task.status === 'done' && (updated.status !== 'done' || task.feedback !== updated.feedback));
      await this.audit({
        ts: now,
        action: 'update',
        taskId: id,
        actor,
        detail: Object.keys(normalizedPatch).join(','),
      });
      return updated;
    });
  }

  // ── Tasks: Attachments ───────────────────────────────────────────

  /** Append a descriptor and bump the version under the lock. The route has already stored the bytes. */
  async addAttachment(id: string, version: number, attachment: TaskAttachment, actor?: string): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      const task = data.tasks[idx];
      if (task.version !== version) throw new VersionConflictError(task.version, task);
      const now = Date.now();
      const attachments = [...(task.attachments ?? []), attachment];
      const updated: KanbanTask = { ...task, attachments, updatedAt: now, version: task.version + 1 };
      data.tasks[idx] = updated;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'update', taskId: id, actor, detail: 'attachments' });
      return updated;
    });
  }

  /** Drop a descriptor and bump the version under the lock. The route removes the bytes after this. */
  async removeAttachment(id: string, version: number, attachmentId: string, actor?: string): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      const task = data.tasks[idx];
      if (task.version !== version) throw new VersionConflictError(task.version, task);
      const now = Date.now();
      const attachments = (task.attachments ?? []).filter((a) => a.id !== attachmentId);
      const updated: KanbanTask = { ...task, attachments, updatedAt: now, version: task.version + 1 };
      data.tasks[idx] = updated;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'update', taskId: id, actor, detail: 'attachments' });
      return updated;
    });
  }

  // ── Tasks: Delete ────────────────────────────────────────────────

  /** `version`, when given, is the version of the task the operator saw: one that changed since is kept. */
  async deleteTask(id: string, actor?: string, version?: number): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      if (version !== undefined && data.tasks[idx].version !== version) {
        throw new VersionConflictError(data.tasks[idx].version, data.tasks[idx]);
      }

      const [deleted] = data.tasks.splice(idx, 1);
      await this.saveEdits(data, deleted.status === 'done');
      await this.audit({ ts: Date.now(), action: 'delete', taskId: id, actor });
      return deleted;
    });
  }

  // ── Tasks: Reorder ───────────────────────────────────────────────

  async reorderTask(
    id: string,
    version: number,
    targetStatus: TaskStatus,
    targetIndex: number,
    actor?: string,
    anchor?: { id: string; side: 'before' | 'after' },
  ): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);

      const task = data.tasks[idx];
      if (task.version !== version) {
        throw new VersionConflictError(task.version, task);
      }

      if (!isAllowedTaskStatus(targetStatus, data.config)) {
        throw new InvalidTaskStatusError(targetStatus, getAllowedTaskStatuses(data.config));
      }

      const now = Date.now();

      // Get all tasks in target column (excluding the task being moved)
      const columnTasks = data.tasks
        .filter((t) => t.status === targetStatus && t.id !== id)
        .sort((a, b) => a.columnOrder - b.columnOrder);

      // A filtered list index is relative to visible cards. Locate the neighbouring card
      // in the full column before assigning the position, keeping hidden cards in order.
      if (anchor) {
        const neighbour = columnTasks.findIndex(t => t.id === anchor.id);
        if (neighbour === -1) throw new VersionConflictError(task.version, task, 'anchor_changed');
        targetIndex = neighbour + (anchor.side === 'after' ? 1 : 0);
      }
      const clampedIndex = Math.max(0, Math.min(targetIndex, columnTasks.length));

      // Insert at target position and reassign columnOrder sequentially
      columnTasks.splice(clampedIndex, 0, task);
      for (let i = 0; i < columnTasks.length; i++) {
        const t = columnTasks[i];
        t.columnOrder = i;
        if (t.id !== id) {
          t.updatedAt = now;
        }
      }

      // Update the moved task
      const before = { ...task };
      task.status = targetStatus;
      task.columnOrder = clampedIndex;
      task.updatedAt = now;
      task.version += 1;
      validateEdit(data, task, before, !actor || actor === 'operator');

      await this.saveEdits(data, before.status === 'done' && task.status !== 'done');
      await this.audit({
        ts: now,
        action: 'reorder',
        taskId: id,
        actor,
        detail: `status=${targetStatus},index=${clampedIndex}`,
      });
      return task;
    });
  }

  // ── Config ───────────────────────────────────────────────────────

  async getConfig(): Promise<KanbanBoardConfig> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      return data.config;
    });
  }

  async updateConfig(patch: Partial<KanbanBoardConfig>): Promise<KanbanBoardConfig> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const nextConfig: KanbanBoardConfig = {
        ...data.config,
        ...patch,
        columns: patch.columns ?? data.config.columns,
        defaults: { ...data.config.defaults, ...patch.defaults },
        ...(patch.agentGuidance ? { agentGuidance: { ...data.config.agentGuidance, ...patch.agentGuidance } } : {}),
        ...(patch.outcomeHandling ? {
          outcomeHandling: resolveOutcomeHandling({
            ...data.config.outcomeHandling,
            ...patch.outcomeHandling,
            reassign: { ...resolveOutcomeHandling(data.config.outcomeHandling).reassign, ...patch.outcomeHandling.reassign },
          }),
        } : {}),
      };

      const configuredStatuses = new Set(getConfiguredStatuses(nextConfig));
      const missingBuiltIns = REQUIRED_BOARD_COLUMNS.filter((status) => !configuredStatuses.has(status));
      if (missingBuiltIns.length > 0) {
        throw new InvalidBoardConfigError(
          `Missing required board columns: ${missingBuiltIns.join(', ')}`,
          missingBuiltIns,
        );
      }

      if (!isAllowedTaskStatus(nextConfig.defaults.status, nextConfig)) {
        throw new InvalidTaskStatusError(nextConfig.defaults.status, getAllowedTaskStatuses(nextConfig));
      }

      const referencedStatuses = new Set<string>([
        ...data.tasks.map((task) => task.status),
        ...data.proposals
          .filter((proposal) => proposal.status === 'pending')
          .flatMap((proposal) => (
            typeof proposal.payload?.status === 'string' ? [proposal.payload.status] : []
          )),
      ]);
      const removedReferencedStatuses = [...referencedStatuses].filter((status) => !configuredStatuses.has(status));
      if (removedReferencedStatuses.length > 0) {
        throw new InvalidBoardConfigError(
          `Cannot remove columns still in use: ${removedReferencedStatuses.join(', ')}`,
          removedReferencedStatuses,
        );
      }

      data.config = nextConfig;
      await this.writeRaw(data);
      await this.audit({ ts: Date.now(), action: 'config_update' });
      return data.config;
    });
  }

  // ── Workflow: Execute ──────────────────────────────────────────────

  async executeTask(
    id: string,
    options?: { model?: string; thinking?: KanbanTask['thinking']; sessionKey?: string; parentSessionKey?: string; version?: number; reviewedVersion?: number | null; creationId?: string | null },
    actor?: string,
  ): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);

      const task = data.tasks[idx];

      if ((options?.version !== undefined && task.version !== options.version)
        || (options?.creationId !== undefined && (task.creationId ?? null) !== options.creationId)) {
        throw new VersionConflictError(task.version, task);
      }

      if (actor === dispatcher && !candidates(data.tasks, Number(process.env.NERVE_KANBAN_AUTO_SINCE), Date.now(), data.config.maxConcurrentRuns ?? DEFAULT_CONFIG.maxConcurrentRuns, operatorApprovedIds(data.proposals, data.tasks), data.config.perAgentFreeRun ?? DEFAULT_CONFIG.perAgentFreeRun).includes(task)) {
        throw new VersionConflictError(task.version, task);
      }

      // Idempotency: if already in-progress with an active run, return as-is
      if (task.status === 'in-progress' && task.run?.status === 'running') {
        return task;
      }

      // Validate transition: must be in todo or backlog
      if (task.status !== 'todo' && task.status !== 'backlog') {
        throw new InvalidTransitionError(
          task.status,
          'in-progress',
          `This task is not waiting to run. It is in ${columnTitleOf(data.config, task.status)}.`,
        );
      }

      const now = Date.now();
      const reviewedVersion = options?.reviewedVersion === undefined ? options?.version : options.reviewedVersion;
      if (actor === 'agent:nerve-outcome' && (!task.outcome?.action || task.run || options?.version === undefined
        || !safeToRetry({ ...task, result: task.feedback.at(-1)?.result }))) {
        throw new InvalidTransitionError(task.status, 'in-progress', 'The automatic retry is no longer eligible.');
      }
      if (task.run?.status === 'aborted' && ((actor && actor !== 'operator') || (task.run.error && reviewedVersion !== task.version))) {
        throw new InvalidTransitionError(task.status, 'in-progress', 'Review the current stop state before starting this task again.');
      }
      if (task.run?.status === 'running' || task.run?.resultUnavailable || canRecoverResult(task)) {
        throw new InvalidTransitionError(task.status, 'in-progress', 'Check the original run and recover its result before starting again.');
      }
      requireAdmission(data, task);
      const sessionKey = options?.sessionKey ?? uniqueRunSessionKey(id, now);
      if (task.run && matchesRunIdentifier(task.run, sessionKey)) {
        throw new InvalidTransitionError(task.status, 'in-progress', 'A new run requires a new session key.');
      }
      if (task.result?.trim()) {
        task.feedback.push({ at: now, by: 'agent:nerve-outcome', note: 'Previous result before restart.', ...previousResult(task) });
      }

      task.status = 'in-progress';
      delete task.completedAt;
      delete task.delivery;
      task.run = {
        sessionKey,
        phase: 'queued',
        parentSessionKey: options?.parentSessionKey,
        startedAt: now,
        status: 'running',
      };
      task.result = undefined;
      task.resultAt = undefined;
      if (options?.model) task.model = options.model;
      if (options?.thinking) task.thinking = options.thinking;

      // Re-compute columnOrder for in-progress column
      const maxOrder = data.tasks
        .filter((t) => t.status === 'in-progress' && t.id !== id)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);
      task.columnOrder = maxOrder + 1;

      task.updatedAt = now;
      task.version += 1;

      data.tasks[idx] = task;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'execute', taskId: id, actor });
      return task;
    });
  }

  async confirmExecution(id: string, sessionKey: string): Promise<void> {
    await this.withStore(async () => {
      const data = await this.readRaw();
      const task = data.tasks.find(t => t.id === id);
      if (task?.status !== 'in-progress' || task.run?.sessionKey !== sessionKey
        || task.run.status !== 'running' || task.run.phase === 'executing') return;
      task.run.phase = 'executing';
      await this.writeRaw(data);
    });
  }

  async attachRunIdentifiers(
    taskId: string,
    sessionKey: string,
    identifiers: { childSessionKey?: string; runId?: string },
  ): Promise<KanbanTask | null> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === taskId);
      if (idx === -1) throw new TaskNotFoundError(taskId);

      const task = data.tasks[idx];
      if (!task.run || task.run.status !== 'running' || task.run.sessionKey !== sessionKey) {
        return null;
      }

      if ((identifiers.childSessionKey && task.run.childSessionKey && identifiers.childSessionKey !== task.run.childSessionKey)
        || (identifiers.runId && task.run.runId && identifiers.runId !== task.run.runId)) return null;
      const nextChildSessionKey = identifiers.childSessionKey ?? task.run.childSessionKey ?? task.run.sessionId;
      const nextRunId = identifiers.runId ?? task.run.runId;
      const nextSessionId = task.run.sessionId ?? nextChildSessionKey;

      if (
        nextChildSessionKey === task.run.childSessionKey
        && nextRunId === task.run.runId
        && nextSessionId === task.run.sessionId
      ) {
        return task;
      }

      task.run = {
        ...task.run,
        childSessionKey: nextChildSessionKey,
        sessionId: nextSessionId,
        runId: nextRunId,
      };
      data.tasks[idx] = task;
      await this.writeRaw(data);
      return task;
    });
  }

  // ── Workflow: Approve ────────────────────────────────────────────

  /**
   * `version`, when given, is the version of the task the operator reviewed: a task changed since (a worker
   * sent a newer result back to review) is left where it is, so a result nobody saw is not approved.
   */
  async approveTask(id: string, note?: string, actor?: string, version?: number, followUp?: { title: string; description?: string }): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);

      const task = data.tasks[idx];

      if (version !== undefined && task.version !== version) {
        throw new VersionConflictError(task.version, task);
      }

      if (task.status !== 'review') {
        throw new InvalidTransitionError(
          task.status,
          'done',
          `This task is not waiting for review. It is in ${columnTitleOf(data.config, task.status)}.`,
        );
      }

      if (actor && actor !== 'operator') {
        throw new InvalidTransitionError(task.status, 'done', 'Only an operator can approve a task.');
      }
      const state = approvalState(task, task.prerequisiteIds?.length ? supportedDoneIds(data.tasks) : undefined);
      if (state.approvalBlock && !(state.approvalNeedsEvidence && hasDeliveryEvidence(note))) {
        throw new InvalidTransitionError(task.status, 'done', state.approvalBlock);
      }
      const now = Date.now();
      if (state.approvalNeedsEvidence) {
        const before = task.outcome;
        task.outcome = {
          ...before, kind: 'success', setBy: 'operator', at: before?.at ?? now,
          reason: 'Delivery verified by operator evidence in the approval note.',
          ...(before && before.kind !== 'success' ? { correctedFrom: before.kind } : {}),
        };
      }
      if (needsDelivery(task)) recordDelivery(task, 'operator', now);
      task.status = 'done';
      task.completedAt = now;
      delete task.reviewAt;

      if (note) {
        task.feedback.push({
          at: now,
          by: (actor as TaskActor) ?? 'operator',
          note,
        });
      }

      // Re-compute columnOrder for done column
      const maxOrder = data.tasks
        .filter((t) => t.status === 'done' && t.id !== id)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);
      task.columnOrder = maxOrder + 1;

      task.updatedAt = now;
      task.version += 1;

      data.tasks[idx] = task;
      if (followUp) await this._createTaskUnlocked(data, { ...followUp, assignee: task.assignee }, 'operator', id);
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'approve', taskId: id, actor });
      return task;
    });
  }

  // ── Workflow: Reject ─────────────────────────────────────────────

  async rejectTask(id: string, note: string, actor?: string, version?: number): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);

      const task = data.tasks[idx];

      if (version !== undefined && task.version !== version) {
        throw new VersionConflictError(task.version, task);
      }

      if (task.status !== 'review') {
        throw new InvalidTransitionError(
          task.status,
          'todo',
          `This task is not waiting for review. It is in ${columnTitleOf(data.config, task.status)}.`,
        );
      }

      const now = Date.now();
      task.status = 'todo';
      delete task.reviewAt;

      if (task.run?.status === 'running' || task.run?.resultUnavailable || (task.run?.status === 'aborted' && task.run.error)) {
        throw new InvalidTransitionError('review', 'todo', 'Check the original run before sending it back.');
      }
      task.feedback.push({ at: now, by: (actor as TaskActor) ?? 'operator', note, ...previousResult(task) });

      // Clear the run so it can be re-executed
      task.run = undefined;
      task.result = undefined;
      task.resultAt = undefined;
      delete task.outcome;

      // Re-compute columnOrder for todo column
      const maxOrder = data.tasks
        .filter((t) => t.status === 'todo' && t.id !== id)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);
      task.columnOrder = maxOrder + 1;

      task.updatedAt = now;
      task.version += 1;

      data.tasks[idx] = task;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'reject', taskId: id, actor });
      return task;
    });
  }

  /**
   * Keeps why a task that was sent back did not start, as a run that failed. The one who sent it back may
   * have closed the window by then, and the card says it to whoever opens the next one.
   */
  async markStartFailed(id: string, version: number, error: string): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      const task = data.tasks[idx];
      if (task.version !== version) throw new VersionConflictError(task.version, task);

      const now = Date.now();
      if (task.status !== 'todo' || task.run) {
        throw new InvalidTransitionError(task.status, 'todo', 'This task is not waiting to start.');
      }
      task.run = { sessionKey: `kanban-not-started:${id}:${now}`, startedAt: now, endedAt: now, status: 'error', error };
      task.updatedAt = now;
      task.version += 1;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'start_failed', taskId: id });
      return task;
    });
  }

  // ── Workflow: Abort ──────────────────────────────────────────────

  async abortTask(id: string, note?: string, actor?: string, expectedRunKey?: string): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);

      const task = data.tasks[idx];

      if (task.status !== 'in-progress' || !task.run || task.run.status !== 'running') {
        throw new InvalidTransitionError(
          task.status,
          'todo',
          `This task is not running. It is in ${columnTitleOf(data.config, task.status)}.`,
        );
      }

      if (expectedRunKey !== undefined && task.run.sessionKey !== expectedRunKey) {
        throw new InvalidTransitionError(task.status, 'todo', 'This task run changed. Refresh before stopping it.');
      }
      const now = Date.now();

      // Mark run as aborted
      task.run.status = 'aborted';
      task.run.endedAt = now;
      delete task.run.phase;

      // Move back to todo
      task.status = 'todo';

      if (note) {
        task.feedback.push({
          at: now,
          by: (actor as TaskActor) ?? 'operator',
          note,
        });
      }

      // Re-compute columnOrder for todo column
      const maxOrder = data.tasks
        .filter((t) => t.status === 'todo' && t.id !== id)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);
      task.columnOrder = maxOrder + 1;

      task.updatedAt = now;
      task.version += 1;

      data.tasks[idx] = task;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'abort', taskId: id, actor });
      return task;
    });
  }

  /**
   * Say on an ended run that its agent may not have stopped. A newer run of the task is left alone.
   * A new version, so an open task reloads and a run started from the old one is refused.
   */
  async markStopUnconfirmed(id: string, runKey: string, error: string): Promise<void> {
    await this.withStore(async () => {
      const data = await this.readRaw();
      const task = data.tasks.find((t) => t.id === id);
      if (task?.run?.sessionKey !== runKey || task.run.status !== 'aborted') return;
      task.run.error = error;
      task.updatedAt = Date.now();
      task.version += 1;
      await this.writeRaw(data);
    });
  }

  // ── Run completion handler ───────────────────────────────────────

  async completeRun(
    taskId: string,
    sessionKey: string,
    result?: string,
    error?: string,
    options: {
      childSessionKey?: string;
      parentSessionKey?: string;
      runId?: string;
      terminalAt?: number;
      resultUnavailable?: boolean;
      retryVersion?: number;
      readOnly?: boolean;
      proposals?: CreateProposalInput[];
      onApplied?: (before: KanbanTask, after: KanbanTask) => void;
    } = {},
  ): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === taskId);
      if (idx === -1) throw new TaskNotFoundError(taskId);

      const task = data.tasks[idx];

      const recovering = options.retryVersion !== undefined;
      const eligible = recovering
        ? task.version === options.retryVersion && canRecoverResult(task)
        : task.status === 'in-progress' && task.run?.status === 'running';
      if (!task.run || !eligible) {
        throw new InvalidTransitionError(
          task.status,
          error ? 'todo' : 'review',
          `No active run to complete on task "${taskId}"`,
        );
      }

      if (!matchesRunIdentifier(task.run, sessionKey)
        || ((recovering || options.childSessionKey) && task.run.sessionKey !== sessionKey)
        || (options.runId && task.run.runId && task.run.runId !== options.runId)
        || (options.parentSessionKey && task.run.parentSessionKey && task.run.parentSessionKey !== options.parentSessionKey)
        || (options.childSessionKey && task.run.childSessionKey && task.run.childSessionKey !== options.childSessionKey)) {
        throw new InvalidTransitionError(
          task.status,
          error ? 'todo' : 'review',
          `Run key mismatch for task "${taskId}": active run is "${task.run.sessionKey}", got "${sessionKey}"`,
        );
      }

      const now = Date.now();
      task.run.endedAt ??= options.terminalAt ?? now;
      if (options.runId) task.run.runId ??= options.runId;
      if (options.parentSessionKey) task.run.parentSessionKey = options.parentSessionKey;
      if (options.childSessionKey) {
        task.run.childSessionKey = options.childSessionKey;
        task.run.sessionId = options.childSessionKey;
      }
      delete task.run.phase;
      if (options.resultUnavailable) task.run.resultUnavailable = true;
      else delete task.run.resultUnavailable;
      task.run.status = error ? 'error' : 'done';
      if (error) task.run.error = error;
      else delete task.run.error;
      if (result?.trim()) {
        if (recovering && task.result?.trim() && task.result !== result) {
          task.feedback.push({ at: now, by: 'agent:nerve-outcome', note: 'Previous result before recovery.', ...previousResult(task) });
        }
        task.result = result;
        task.resultAt = now;
      }
      task.status = error && !options.resultUnavailable && !recovering ? 'todo' : 'review';
      if (task.status === 'review') task.reviewAt = now;
      task.updatedAt = now;
      task.version += 1;

      const classified = classifyTaskOutcome({ result: task.result, error, resultUnavailable: task.run.resultUnavailable });
      const before = task.outcome;
      task.outcome = {
        ...classified,
        at: now,
        ...(before?.attempt ? { attempt: before.attempt } : {}),
      };
      const history = task.outcomeHistory ??= [];
      const prior = recovering && before ? history.at(-1) : undefined;
      if (prior) {
        prior.at = now;
        prior.kind = classified.kind;
      } else {
        history.push({ at: now, kind: classified.kind, assignee: task.assignee, model: task.model ?? data.config.defaultModel });
      }
      if (!recovering && !options.readOnly && !error && !options.resultUnavailable && result && !options.proposals?.length
        && !before?.setBy && !before?.action && !task.outcome.attempt && history.length === 1
        && (!task.prerequisiteIds?.length || !approvalState(task, supportedDoneIds(data.tasks)).unresolvedPrerequisiteCount)) {
        const evidence = automaticEvidence(task, data.tasks);
        if (evidence) {
          task.outcome.kind = 'success';
          task.outcome.reason = evidence;
          history[0].kind = 'success';
          task.status = 'done';
          task.completedAt = now;
          delete task.reviewAt;
          recordDelivery(task, 'automatic', now);
        }
      }
      task.columnOrder = data.tasks.reduce((max, other) => other.id !== task.id && other.status === task.status
        ? Math.max(max, other.columnOrder) : max, -1) + 1;

      data.tasks[idx] = task;
      // The result and its proposals commit in a single rename. No marker or agent stop
      // escapes a failed write, and another completion cannot apply this run twice.
      const applied: Array<[KanbanTask, KanbanTask]> = [];
      const created: KanbanProposal[] = [];
      for (const input of recovering || options.readOnly || error || options.resultUnavailable ? [] : options.proposals ?? []) {
        try {
          const change = await this.createProposalUnlocked(data, { ...input, sourceTaskId: task.id });
          created.push(change.proposal);
          if (change.previous && change.task) applied.push([change.previous, change.task]);
        } catch (err) {
          if (!(err instanceof InvalidTaskStatusError || err instanceof InvalidKanbanAssigneeError || err instanceof TaskNotFoundError
            || err instanceof InvalidTransitionError || err instanceof InvalidPrerequisiteError)) throw err;
          console.warn('[kanban] Skipping invalid proposal', err.message);
        }
      }
      await this.saveEdits(data, applied.some(([before]) => before.status === 'done'));
      for (const [before, after] of applied) options.onApplied?.(before, after);
      for (const proposal of created) {
        await this.audit({ ts: now, action: 'proposal_create', detail: `type=${proposal.type}` });
      }
      await this.audit({
        ts: now,
        action: 'complete_run',
        taskId,
        detail: `session=${sessionKey},outcome=${task.outcome.kind}${task.delivery ? ',verified=automatic' : ''}${recovering ? ',recovery' : ''}`,
      });
      return data.tasks[idx]!;
    });
  }

  // ── Proposals ─────────────────────────────────────────────────────

  /**
   * Re-queue a card whose run was classified refusal/partial/failure to another agent, or nudge
   * the same agent after a run that stored no result. The next run starts from todo with the
   * earlier result cleared, a note the agent reads, and the attempt kept on the outcome.
   */
  async retryAfterOutcome(id: string, input: {
    version: number;
    sessionKey: string;
    action: 'reassigned' | 'nudged';
    assignee?: string;
    model?: string;
    clearModel?: boolean;
    note: string;
    attempt: number;
  }): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      const task = data.tasks[idx];
      const outcome = requireOutcome(task, input);
      const rules = resolveOutcomeHandling(data.config.outcomeHandling);
      const allowed = outcome.kind === 'no-result' ? input.action === 'nudged' && rules.nudgeNoResult
        : outcome.kind !== 'success' && input.action === 'reassigned' && rules.reassign[outcome.kind];
      if (!allowed || !rules.enabled || !safeToRetry(task) || input.attempt !== (outcome.attempt ?? 0) + 1
        || input.attempt > rules.maxAttempts) {
        throw new InvalidTransitionError(task.status, 'todo', 'This outcome is not eligible for an automatic retry.');
      }
      requireAdmission(data, task);
      const now = Date.now();
      if (input.assignee) task.assignee = canonicalizeKanbanAssignee(input.assignee);
      if (input.clearModel) delete task.model;
      else if (input.model !== undefined) task.model = input.model;

      task.status = 'todo';
      delete task.reviewAt;
      task.feedback.push({ at: now, by: 'agent:nerve-outcome', note: input.note, ...previousResult(task) });
      task.run = undefined;
      task.result = undefined;
      task.resultAt = undefined;
      task.outcome = {
        ...outcome,
        action: input.action,
        attempt: input.attempt,
        ...(input.assignee ? { toAssignee: task.assignee } : {}),
        ...(task.model ? { toModel: task.model } : {}),
      };

      const maxOrder = data.tasks
        .filter((t) => t.status === 'todo' && t.id !== id)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);
      task.columnOrder = maxOrder + 1;
      task.updatedAt = now;
      task.version += 1;

      data.tasks[idx] = task;
      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'outcome_retry', taskId: id, detail: `action=${input.action},assignee=${task.assignee ?? ''},attempt=${input.attempt}` });
      return task;
    });
  }

  /**
   * A person corrects the class of the latest run. The correction is kept (setBy) so automatic
   * reclassification never overwrites it, and it feeds the agent history used for reassignment.
   */
  async setOutcome(id: string, input: { version: number; kind: TaskOutcomeKind; note?: string }): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      const task = data.tasks[idx];
      if (task.version !== input.version) throw new VersionConflictError(task.version, task);
      if (task.run?.status === 'running' || task.outcome?.action) {
        throw new InvalidTransitionError(task.status, 'review', 'Wait for the current run before correcting the outcome.');
      }
      const now = Date.now();
      const before = task.outcome;
      const from = before?.setBy ? before.correctedFrom : before?.kind;
      const note = input.note?.trim();
      task.outcome = {
        ...(before ?? {}),
        kind: input.kind,
        reason: note ? `corrected by you: ${note}` : 'corrected by you',
        at: before?.at ?? now,
        setBy: 'operator',
        ...(from && from !== input.kind ? { correctedFrom: from } : {}),
      };
      if (!from || from === input.kind) delete task.outcome.correctedFrom;
      const history = task.outcomeHistory ?? [];
      if (history.length) history[history.length - 1] = { ...history[history.length - 1], kind: input.kind };
      else history.push({ at: now, kind: input.kind, assignee: task.assignee, model: task.model ?? data.config.defaultModel });
      task.outcomeHistory = history;
      task.updatedAt = now;
      task.version += 1;
      data.tasks[idx] = task;
      if (task.delivery) task.delivery.withoutCorrection = false;
      await this.saveEdits(data, task.status === 'done');
      await this.audit({ ts: now, action: 'outcome_set', taskId: id, actor: 'operator', detail: `from=${from ?? ''},to=${input.kind}` });
      return task;
    });
  }

  async noteOutcome(id: string, note: string, expected: { version: number; sessionKey: string }): Promise<KanbanTask> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const idx = data.tasks.findIndex((t) => t.id === id);
      if (idx === -1) throw new TaskNotFoundError(id);
      const task = data.tasks[idx];
      requireOutcome(task, expected);
      const now = Date.now();
      task.feedback.push({ at: now, by: 'agent:nerve-outcome', note });
      task.updatedAt = now;
      task.version += 1;
      data.tasks[idx] = task;
      await this.writeRaw(data);
      return task;
    });
  }

  async createProposal(input: CreateProposalInput): Promise<KanbanProposal> {
    return (await this.createProposalWithTask(input)).proposal;
  }

  /**
   * Like `createProposal`, and for a proposal the board applies at once (auto policy) it also
   * returns the changed `task`. For an update, `previous` is that task as it was before, taken
   * inside the same locked section, so the route can tell that a run just ended.
   */
  async createProposalWithTask(
    input: CreateProposalInput,
  ): Promise<{ proposal: KanbanProposal; task?: KanbanTask; previous?: KanbanTask }> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const created = await this.createProposalUnlocked(data, input);
      await this.saveEdits(data, created.previous?.status === 'done');
      await this.audit({ ts: created.proposal.proposedAt, action: 'proposal_create', detail: `type=${input.type}` });
      return created;
    });
  }

  private async createProposalUnlocked(data: StoreData, input: CreateProposalInput) {
    const now = Date.now();

    const payload = canonicalizeProposalPayloadAssignee(input.payload);

    if ('status' in payload && typeof payload.status === 'string' && !isAllowedTaskStatus(payload.status, data.config)) {
      throw new InvalidTaskStatusError(payload.status, getAllowedTaskStatuses(data.config));
    }

    const proposal: KanbanProposal = {
      id: crypto.randomUUID(),
      type: input.type,
      payload,
      sourceSessionKey: input.sourceSessionKey,
      sourceTaskId: input.sourceTaskId,
      proposedBy: input.proposedBy,
      proposedAt: now,
      status: 'pending',
      version: 1,
    };

    let task: KanbanTask | undefined;
    let previous: KanbanTask | undefined;

    // In auto mode, immediately execute the proposal
    if (data.config.proposalPolicy === 'auto') {
      if (input.type === 'create') {
        task = await this._createTaskUnlocked(data, payload, input.proposedBy, input.sourceTaskId);
        proposal.status = 'approved';
        proposal.resolvedAt = now;
        proposal.resolvedBy = input.proposedBy;
        proposal.resultTaskId = task.id;
        proposal.resultCreationId = task.creationId;
      } else {
        previous = data.tasks.find((t) => t.id === payload.id);
        task = await this._applyUpdateUnlocked(data, payload);
        proposal.status = 'approved';
        proposal.resolvedAt = now;
        proposal.resolvedBy = input.proposedBy;
        proposal.resultTaskId = payload.id as string;
      }
    }

    data.proposals.push(proposal);
    return { proposal, task, previous };
  }

  /** `previous` is the task as it was before an update proposal was applied, so the route can tell that a run just ended. */
  async approveProposal(
    id: string,
    actor: TaskActor = 'operator',
  ): Promise<{ proposal: KanbanProposal; task: KanbanTask; previous?: KanbanTask }> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const proposal = data.proposals.find((p) => p.id === id);
      if (!proposal) throw new ProposalNotFoundError(id);
      if (proposal.status !== 'pending') throw new ProposalAlreadyResolvedError(proposal);

      const now = Date.now();
      let task: KanbanTask;
      let previous: KanbanTask | undefined;

      if (proposal.type === 'create') {
        task = await this._createTaskUnlocked(data, proposal.payload, proposal.proposedBy, proposal.sourceTaskId);
        proposal.resultTaskId = task.id;
        proposal.resultCreationId = task.creationId;
      } else {
        previous = data.tasks.find((t) => t.id === proposal.payload.id);
        task = await this._applyUpdateUnlocked(data, proposal.payload, actor === 'operator');
        proposal.resultTaskId = proposal.payload.id as string;
      }

      proposal.status = 'approved';
      proposal.resolvedAt = now;
      proposal.resolvedBy = actor;
      proposal.version += 1;

      await this.saveEdits(data, previous?.status === 'done');
      await this.audit({ ts: now, action: 'proposal_approve', detail: `proposal=${id}`, actor });
      return { proposal, task, previous };
    });
  }

  async rejectProposal(
    id: string,
    reason?: string,
    actor: TaskActor = 'operator',
  ): Promise<KanbanProposal> {
    return this.withStore(async () => {
      const data = await this.readRaw();
      const proposal = data.proposals.find((p) => p.id === id);
      if (!proposal) throw new ProposalNotFoundError(id);
      if (proposal.status !== 'pending') throw new ProposalAlreadyResolvedError(proposal);

      const now = Date.now();
      proposal.status = 'rejected';
      proposal.resolvedAt = now;
      proposal.resolvedBy = actor;
      proposal.reason = reason;
      proposal.version += 1;

      await this.writeRaw(data);
      await this.audit({ ts: now, action: 'proposal_reject', detail: `proposal=${id}`, actor });
      return proposal;
    });
  }

  async listProposals(statusFilter?: ProposalStatus): Promise<KanbanProposal[]> {
    const list = await this.readProposalList(statusFilter);
    return list.proposals!;
  }

  async readProposalList(statusFilter?: ProposalStatus, knownRevisions?: ReadonlySet<string>) {
    return this.withStore(async () => {
      const { data, revision } = await this.readSnapshot();
      if (knownRevisions?.has(revision) || knownRevisions?.has('*')) return { revision, proposals: null };
      let proposals = data.proposals.slice();
      if (statusFilter) {
        proposals = proposals.filter((p) => p.status === statusFilter);
      }
      proposals.sort((a, b) => b.proposedAt - a.proposedAt);
      return { revision, proposals: structuredClone(triageProposals(proposals, data.tasks)) };
    });
  }

  // ── Internal helpers for proposals (call ONLY while lock is held) ──

  private async _createTaskUnlocked(
    data: StoreData,
    payload: Record<string, unknown>,
    proposedBy: TaskActor,
    sourceTaskId?: string,
  ): Promise<KanbanTask> {
    const targetStatus = (payload.status as TaskStatus) ?? data.config.defaults.status;
    if (!isAllowedTaskStatus(targetStatus, data.config)) {
      throw new InvalidTaskStatusError(targetStatus, getAllowedTaskStatuses(data.config));
    }
    const maxOrder = data.tasks
      .filter((t) => t.status === targetStatus)
      .reduce((max, t) => Math.max(max, t.columnOrder), -1);

    const now = Date.now();
    const existingIds = reservedIds(data.tasks);
    const title = typeof payload.title === 'string' && payload.title.trim().length > 0 ? payload.title : 'untitled';
    const description = typeof payload.description === 'string' ? payload.description : undefined;
    const priority = sanitizePriority(payload.priority) ?? data.config.defaults.priority;
    const labels = sanitizeLabels(payload.labels) ?? [];
    const assignee = payload.assignee == null
      ? undefined
      : typeof payload.assignee === 'string'
        ? canonicalizeKanbanAssignee(payload.assignee)
        : undefined;
    const task: KanbanTask = {
      id: uniqueSlugId(title, existingIds),
      creationId: crypto.randomUUID(),
      title,
      description,
      status: targetStatus,
      ...(targetStatus === 'done' ? { completedAt: now } : {}),
      ...(targetStatus === 'review' ? { reviewAt: now } : {}),
      priority,
      createdBy: proposedBy,
      createdAt: now,
      updatedAt: now,
      version: 1,
      sourceSessionKey: typeof payload.sourceSessionKey === 'string' ? payload.sourceSessionKey : undefined,
      assignee,
      labels,
      columnOrder: maxOrder + 1,
      model: typeof payload.model === 'string' ? payload.model : undefined,
      thinking: typeof payload.thinking === 'string' ? payload.thinking as KanbanTask['thinking'] : undefined,
      dueAt: typeof payload.dueAt === 'number' && Number.isFinite(payload.dueAt) ? payload.dueAt : undefined,
      estimateMin: typeof payload.estimateMin === 'number' && Number.isFinite(payload.estimateMin) ? payload.estimateMin : undefined,
      feedback: [],
    };

    if (sourceTaskId && data.tasks.some((parent) => parent.id === sourceTaskId)) task.prerequisiteIds = [sourceTaskId];

    // Cards created by approved or auto-policy proposals get the same
    // creation-time triage as direct POSTs, so matching cards are routed
    // immediately instead of waiting for a later sweep.
    const triage = createTriageOf(task, data.config);
    if (triage) {
      task.assignee = triage.assignee;
      task.labels = triage.labels;
      task.feedback = [{ at: now, by: TRIAGE_ACTOR, note: triage.note }];
    }

    if (payload.prerequisiteIds !== undefined) {
      task.prerequisiteIds = proposalPrerequisites(data, task.id, payload.prerequisiteIds);
    }
    validateEdit(data, task, undefined, false);
    data.tasks.push(task);
    return task;
  }

  private async _applyUpdateUnlocked(
    data: StoreData,
    payload: Record<string, unknown>,
    operator = false,
  ): Promise<KanbanTask> {
    const taskId = payload.id as string;
    const idx = data.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new TaskNotFoundError(taskId);

    const task = data.tasks[idx];
    const now = Date.now();

    // No CAS version check here — proposals intentionally override current state.
    // The proposal workflow (confirm/auto) serves as the gating mechanism instead.

    // Build patch from payload: allowlist safe fields only and defensively sanitize types.
    const patch: Record<string, unknown> = {};
    if (typeof payload.title === 'string' && payload.title.trim().length > 0) {
      patch.title = payload.title;
    }
    if (typeof payload.description === 'string') {
      patch.description = payload.description;
    }
    if ('status' in payload && payload.status !== undefined) {
      patch.status = payload.status;
    }
    const safePriority = sanitizePriority(payload.priority);
    if (safePriority !== undefined) {
      patch.priority = safePriority;
    }
    if ('assignee' in payload) {
      patch.assignee = payload.assignee == null
        ? undefined
        : typeof payload.assignee === 'string'
          ? canonicalizeKanbanAssignee(payload.assignee)
          : task.assignee;
    }
    const safeLabels = sanitizeLabels(payload.labels);
    if (safeLabels !== undefined) {
      patch.labels = safeLabels;
    }
    if (typeof payload.result === 'string') {
      patch.result = payload.result;
    }
    if (payload.prerequisiteIds !== undefined) {
      patch.prerequisiteIds = proposalPrerequisites(data, task.id, payload.prerequisiteIds);
    }

    // If status changed, re-compute columnOrder
    if (patch.status && patch.status !== task.status) {
      if (typeof patch.status !== 'string' || !isAllowedTaskStatus(patch.status, data.config)) {
        throw new InvalidTaskStatusError(String(patch.status), getAllowedTaskStatuses(data.config));
      }
      const maxOrder = data.tasks
        .filter((t) => t.status === (patch.status as TaskStatus) && t.id !== taskId)
        .reduce((max, t) => Math.max(max, t.columnOrder), -1);
      patch.columnOrder = maxOrder + 1;
    }

    const updated: KanbanTask = { ...task, ...patch, updatedAt: now, version: task.version + 1 } as KanbanTask;
    validateEdit(data, updated, task, operator);
    data.tasks[idx] = updated;
    return updated;
  }

  /** Reset store to empty (for testing). */
  async reset(): Promise<void> {
    await this.withLock(async () => {
      await this.writeRaw(emptyStore());
    });
  }
}

// ── Singleton ────────────────────────────────────────────────────────

let _instance: KanbanStore | undefined;

export function getKanbanStore(): KanbanStore {
  if (!_instance) {
    _instance = new KanbanStore();
  }
  return _instance;
}

/** Override the singleton (for testing). */
export function setKanbanStore(store: KanbanStore): void {
  _instance = store;
}
