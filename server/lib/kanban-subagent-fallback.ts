/**
 * Server-side Kanban subagent launch helper.
 *
 * Kanban tasks should run as real child sessions under an existing top-level
 * agent root, not as synthetic message conventions that hope the parent will
 * spawn on our behalf.
 *
 * Historical note: the surrounding route code still uses the word “fallback”
 * because assigned-root execution originally existed as a macOS-specific
 * workaround. The transport here is now a first-class session primitive.
 *
 * @module
 */

import { randomUUID } from 'node:crypto';
import { kanbanRootAgentId, resolveKanbanAssigneeRootSessionKey } from './kanban-assignee.js';
import { gatewayRpcCall, GatewayRpcTransportError } from './gateway-rpc.js';

const LAUNCH_TIMEOUT_MS = 60_000;

function uncertain(error: unknown): boolean {
  return error instanceof GatewayRpcTransportError
    || /timeout|timed out|connection closed|socket hang up|shutting down|econnreset|epipe/i.test(String(error));
}

export interface KanbanFallbackLaunchResult {
  /** Deterministic correlation key stored on the task run link. */
  sessionKey: string;
  /** Existing top-level agent root that owns the spawned child. */
  parentSessionKey: string;
  /** Real worker session created under the selected parent root. */
  childSessionKey: string;
  /** Back-compat snapshot hook for older poller logic. */
  knownSessionKeysBefore: string[];
  /** Optional runId returned by the initial session send. */
  runId?: string;
}

/**
 * Generate a deterministic Kanban run correlation key from a launch label.
 *
 * Historical note: the run link field is still named `sessionKey`, but for
 * Kanban execution this value is only a stable run correlation key. The real
 * worker session key is attached separately as `childSessionKey`.
 */
export function buildKanbanFallbackRunKey(label: string): string {
  const normalized = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return `kanban-root:${normalized}`;
}

/** Resolve the owning top-level worker root session for a task assignee. */
export function resolveKanbanFallbackParentSessionKey(assignee?: string): string | null {
  return resolveKanbanAssigneeRootSessionKey(assignee);
}

function buildChildSessionKey(parentSessionKey: string): string {
  const agentId = kanbanRootAgentId(parentSessionKey);
  if (!agentId) {
    throw new Error(`Parent agent session must be a top-level root: ${parentSessionKey}`);
  }
  return `agent:${agentId}:subagent:${randomUUID()}`;
}

/**
 * Launch a Kanban task as a real child session under an existing top-level
 * agent root.
 */
export async function launchKanbanFallbackSubagentViaRpc(params: {
  label: string;
  task: string;
  parentSessionKey: string;
  model?: string;
  thinking?: string;
  beforeSend?: (ids: { childSessionKey: string; runId: string }) => Promise<boolean>;
}): Promise<KanbanFallbackLaunchResult> {
  const sessionKey = buildKanbanFallbackRunKey(params.label);
  const childSessionKey = buildChildSessionKey(params.parentSessionKey);

  let createResponse: { key?: string; sessionKey?: string; sessionId?: string };
  try {
    createResponse = await gatewayRpcCall('sessions.create', {
      key: childSessionKey,
      parentSessionKey: params.parentSessionKey,
      label: params.label,
      ...(params.model ? { model: params.model } : {}),
    }, LAUNCH_TIMEOUT_MS) as typeof createResponse;
  } catch (error) {
    if (!uncertain(error)) throw error;
    // Creation alone never sends the task. Only continue on the original, unused child.
    const response = await gatewayRpcCall('sessions.describe', { key: childSessionKey }, LAUNCH_TIMEOUT_MS)
      .catch(() => null) as { session?: {
        key?: string; sessionId?: string; label?: string; parentSessionKey?: string;
        activeRunIds?: string[]; hasActiveRun?: boolean; hasMessages?: boolean; status?: string;
        startedAt?: number; endedAt?: number;
      } } | null;
    const child = response?.session;
    if (!child || child.key !== childSessionKey || !child.sessionId || child.label !== params.label
      || child.parentSessionKey !== params.parentSessionKey || child.hasMessages !== false
      || !Array.isArray(child.activeRunIds) || child.activeRunIds.length || child.hasActiveRun
      || child.status || child.startedAt != null || child.endedAt != null) throw error;
    createResponse = child;
  }

  const resolvedChildSessionKey = typeof createResponse.key === 'string' && createResponse.key.trim()
    ? createResponse.key
    : typeof createResponse.sessionKey === 'string' && createResponse.sessionKey.trim()
      ? createResponse.sessionKey
      : childSessionKey;

  const runId = `kanban-subagent-${Date.now()}-${randomUUID().slice(0, 8)}`;
  if (params.beforeSend && !await params.beforeSend({ childSessionKey: resolvedChildSessionKey, runId })) {
    throw new Error('Task run ended before send');
  }

  let sendResponse: { runId?: string };
  try {
    sendResponse = await gatewayRpcCall('sessions.send', {
      key: resolvedChildSessionKey,
      message: params.task,
      ...(params.thinking ? { thinking: params.thinking } : {}),
      idempotencyKey: runId,
    }, LAUNCH_TIMEOUT_MS) as { runId?: string };
  } catch (error) {
    // An acknowledgement can arrive after the socket deadline. Keep observing this exact
    // child instead of cancelling an accepted send or starting another worker.
    if (uncertain(error)) {
      console.warn(`[kanban] Send outcome unknown; watching ${resolvedChildSessionKey} (${runId})`);
      sendResponse = { runId };
    } else {
      try {
        await gatewayRpcCall('sessions.delete', {
          key: resolvedChildSessionKey,
          ...(createResponse.sessionId ? { expectedSessionId: createResponse.sessionId } : {}),
          deleteTranscript: true,
        });
      } catch {
        // Preserve the original rejection.
      }
      throw error;
    }
  }

  return {
    sessionKey,
    parentSessionKey: params.parentSessionKey,
    childSessionKey: resolvedChildSessionKey,
    knownSessionKeysBefore: [params.parentSessionKey],
    runId: sendResponse.runId,
  };
}
