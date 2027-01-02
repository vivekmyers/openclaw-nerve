import { useMemo } from 'react';
import { leadSentence } from '@/features/attention/itemPresentation';
import { useTaskBoard } from '@/features/kanban/hooks/useTaskBoard';
import { useTaskDetails } from '@/features/kanban/hooks/useTaskDetails';
import { approvalReason } from '@/features/kanban/lib/taskState';
import type { KanbanTask } from '@/features/kanban/types';
import { getSessionType } from '@/features/sessions/sessionKeys';
import type { ToastMessage } from '@/hooks/useToast';
import type { TaskReview } from './needs';

const isOf = ({ run }: KanbanTask, sessionKey: string) => run?.childSessionKey === sessionKey || run?.sessionKey === sessionKey;

/**
 * The task whose agent works in this chat, while its result waits for the operator. What the two
 * answers do, with their toast and their Undo, is the board's.
 */
export function useTaskReview(sessionKey: string, active: boolean, tell: (message: ToastMessage) => void): TaskReview | null {
  // Only a chat that another one started can hold a task's run
  const possible = active && getSessionType(sessionKey) === 'subagent';
  const { rows, moves } = useTaskBoard({ active: possible, tell });
  const row = possible ? rows.find((task) => task.status === 'review' && isOf(task, sessionKey)) : undefined;
  const { task: full, error } = useTaskDetails(row?.id ?? null, row);
  const { approve, sendBack } = moves;
  return useMemo(() => {
    if (!row) return null;
    const current = full?.id === row.id && full.creationId === row.creationId && full.version === row.version;
    const task = row.summary ? (current ? full : null) : row;
    const reason = task ? approvalReason(task) : error ?? 'Reading the task result…';
    return {
      id: row.id,
      words: task?.result?.trim() ? leadSentence(task.result) : undefined,
      approvalReason: reason,
      approve: task && !reason ? () => approve(task) : undefined,
      sendBack: (note: string) => sendBack(row, note),
    };
  }, [row, full, error, approve, sendBack]);
}
