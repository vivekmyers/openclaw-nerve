/**
 * The requests behind a task, one function each, without a word about the board around them. What
 * they are combined to is in moves.ts.
 */
import type { KanbanTask, TaskFeedback, TaskFollowUp, TaskOutcomeKind, TaskPriority, TaskStatus } from '../types';

/** The neighbour a card is put beside, so cards that a filter hides keep their place. */
export interface Anchor {
  id: string;
  side: 'before' | 'after';
}

export interface CreateTaskPayload {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  labels?: string[];
  assignee?: string;
}

export interface UpdateTaskPayload {
  creationId?: string | null;
  prerequisiteCreations?: { id: string; creationId: string | null }[];
  prerequisiteIds?: string[];
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  labels?: string[];
  assignee?: string | null;
  feedback?: TaskFeedback[];
  dueAt?: number | null;
  model?: string | null;
  result?: string | null;
  resultAt?: number | null;
  version: number;
}

/** A task that was sent back, and why its agent did not start on the note. */
export type SentBackTask = KanbanTask & { startError?: { error: string; details?: string } };

/** What the server said when it refused, with the task as it stands there when it told. */
export class TaskRequestError extends Error {
  /** The HTTP status, or 0 when no answer came. */
  readonly status: number;
  /** The server's own word for it: version_conflict, anchor_changed, invalid_execution_target. */
  readonly code: string;
  /** Its reason in a sentence. */
  readonly details?: string;
  readonly latest?: KanbanTask;

  constructor(status: number, body: { error?: string; details?: string; latest?: KanbanTask } = {}) {
    super(body.details || body.error || `HTTP ${status}`);
    this.name = 'TaskRequestError';
    this.status = status;
    this.code = body.error ?? '';
    this.details = body.details;
    this.latest = body.latest;
  }
}

function pathOf(id: string, action = ''): string {
  return `/api/kanban/tasks/${encodeURIComponent(id)}${action}`;
}

async function answerOf<T>(res: Response): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new TaskRequestError(res.status, body && typeof body === 'object' ? body : {});
  }
  if (!body) throw new Error('Unexpected response');
  return body as T;
}

function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((res) => answerOf<T>(res));
}

/** A pasted or picked image as bare base64, which is what the attach request carries. */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(reader.error ?? new Error('The image could not be read'));
    reader.readAsDataURL(file);
  });
}

/** Where the page reads one stored image back from. */
export function attachmentUrl(taskId: string, attachmentId: string): string {
  return `/api/kanban/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export const taskRequests = {
  read(id: string, signal?: AbortSignal): Promise<KanbanTask> {
    return fetch(pathOf(id), { signal, cache: 'no-store' }).then((res) => answerOf<KanbanTask>(res));
  },

  create(payload: CreateTaskPayload): Promise<KanbanTask> {
    return send('/api/kanban/tasks', 'POST', payload);
  },

  /** Attach one image to a task. The task's version guards the write, as every other change does. */
  addAttachment(id: string, version: number, file: File): Promise<KanbanTask> {
    return fileToBase64(file).then((data) => send<KanbanTask>(pathOf(id, '/attachments'), 'POST', {
      version,
      name: file.name || 'screenshot.png',
      mime: file.type || 'image/png',
      data,
    }));
  },

  removeAttachment(id: string, version: number, attachmentId: string): Promise<KanbanTask> {
    return send<KanbanTask>(`${pathOf(id, '/attachments')}/${encodeURIComponent(attachmentId)}?version=${version}`, 'DELETE');
  },

  update(id: string, payload: UpdateTaskPayload): Promise<KanbanTask> {
    return send(pathOf(id), 'PATCH', payload);
  },

  reorder(id: string, to: { version: number; targetStatus: TaskStatus; targetIndex: number; anchor?: Anchor }): Promise<KanbanTask> {
    return send(pathOf(id, '/reorder'), 'POST', to);
  },

  execute(id: string, seen: { version: number; creationId: string | null }): Promise<KanbanTask> {
    return send(pathOf(id, '/execute'), 'POST', seen);
  },

  /** Reads what the old run answered. It never starts a new one. */
  retryResult(id: string, seen: { version: number; sessionKey: string }): Promise<KanbanTask> {
    return send(pathOf(id, '/retry-result'), 'POST', seen);
  },

  /** Correct the outcome class of the latest run. */
  setOutcome(id: string, change: { version: number; kind: TaskOutcomeKind; note?: string }): Promise<KanbanTask> {
    return send(pathOf(id, '/outcome'), 'POST', change);
  },

  approve(id: string, seen: { version: number; followUp?: TaskFollowUp }): Promise<KanbanTask> {
    return send(pathOf(id, '/approve'), 'POST', seen);
  },

  /** Back to To do with a note. With `start` the server starts its agent in the same request. */
  reject(id: string, seen: { version: number; note: string; start?: boolean }): Promise<SentBackTask> {
    return send(pathOf(id, '/reject'), 'POST', seen);
  },

  /**
   * Sent when the time for Undo is over, which can be the moment the page closes. A task that somebody
   * changed after `version` stays.
   */
  async remove(id: string, version: number): Promise<void> {
    const res = await fetch(`${pathOf(id)}?version=${version}`, { method: 'DELETE', keepalive: true });
    if (!res.ok) await answerOf(res);
  },
};

export type TaskRequests = typeof taskRequests;
