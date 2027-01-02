// Kanban type contracts — Frozen v1
// Change policy: coordinator approval + issue-file sync required.

/**
 * TaskStatus is a plain string so custom column keys are supported.
 * The board config (from /api/kanban/config) is the canonical source of truth
 * for which statuses are valid and how columns are ordered.
 */
export type TaskStatus = string;
export type TaskPriority = 'critical' | 'high' | 'normal' | 'low';

/**
 * Default column display order used as a fallback before the board config loads.
 * Consumers should prefer `config.columns` from useKanban() over this constant.
 */
export const COLUMNS: TaskStatus[] = ['backlog', 'todo', 'in-progress', 'review', 'done'];

/** Human-readable labels for built-in columns. Custom columns use their `title` from config. */
export const COLUMN_LABELS: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'To Do',
  'in-progress': 'In Progress',
  review: 'Review',
  done: 'Done',
  cancelled: 'Cancelled',
};
export type TaskActor = 'operator' | `agent:${string}`;

export interface TaskFollowUp { title: string; description?: string }

export interface TaskFeedback {
  at: number;
  by: TaskActor;
  note: string;
}

/** An image the operator attached to a task, so its agent (and the page) can see it. */
export interface TaskAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  at: number;
}

export interface TaskRunLink {
  sessionKey: string;
  parentSessionKey?: string;
  resultUnavailable?: boolean;
  /** Worker session spawned for the run, when it differs from sessionKey. */
  childSessionKey?: string;
  sessionId?: string;
  runId?: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'done' | 'error' | 'aborted';
  phase?: 'queued' | 'executing';
  error?: string;
}

export interface KanbanTask {
  creationId?: string;
  /** Lightweight board cards must be opened by id before editing or running them. */
  summary?: true;
  descriptionPreview?: string;
  id: string;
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
  prerequisiteIds?: string[];
  unresolvedPrerequisiteCount?: number;
  approvalBlock?: string;
  approvalNeedsEvidence?: true;
  delivery?: { verifiedAt: number; method: 'operator' | 'automatic'; withoutCorrection: boolean };
  columnOrder: number;
  run?: TaskRunLink;
  result?: string;
  resultAt?: number;
  /** When the task last moved into done (older cards may not have it). */
  completedAt?: number;
  /** When the task last entered review or got a new result there (older cards may not have it). */
  reviewAt?: number;
  model?: string;
  thinking?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'adaptive' | 'max' | 'ultra';
  dueAt?: number;
  estimateMin?: number;
  actualMin?: number;
  attachments?: TaskAttachment[];
  feedback: TaskFeedback[];
  /** Classification of the latest completed run. */
  outcome?: TaskOutcome;
  outcomeHistory?: OutcomeRecord[];
}

export type TaskOutcomeKind = 'success' | 'partial' | 'failure' | 'refusal' | 'no-result';

export interface TaskOutcome {
  kind: TaskOutcomeKind;
  reason: string;
  at: number;
  action?: 'reassigned' | 'nudged';
  attempt?: number;
  toAssignee?: string;
  toModel?: string;
  setBy?: 'operator';
  correctedFrom?: TaskOutcomeKind;
}

export interface OutcomeRecord {
  at: number;
  kind: TaskOutcomeKind;
  assignee?: string;
  model?: string;
}
