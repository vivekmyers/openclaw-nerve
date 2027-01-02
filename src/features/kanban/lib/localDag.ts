import type { KanbanProposal } from '../hooks/useProposals';
import type { KanbanTask } from '../types';
import type { WorkboardCard, WorkboardStatus } from './workboard';

const STATUSES = new Set<WorkboardStatus>(['running', 'blocked', 'review', 'ready', 'todo', 'scheduled', 'triage', 'backlog', 'done']);

/** Local Nerve tasks in the Workboard card shape the graph reads; prerequisites become parents. */
export function localDagCards(tasks: readonly KanbanTask[], proposals: readonly KanbanProposal[] = []): WorkboardCard[] {
  const cards = tasks.map<WorkboardCard>((task) => ({
    id: task.id,
    boardId: 'nerve',
    title: task.title,
    status: (STATUSES.has(task.status as WorkboardStatus) ? task.status : task.status === 'in-progress' ? 'running' : 'todo') as WorkboardStatus,
    priority: 'normal',
    agentId: task.assignee?.startsWith('agent:') ? task.assignee.slice('agent:'.length) : undefined,
    labels: task.labels,
    notes: task.description ?? task.descriptionPreview,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    parents: task.prerequisiteIds ?? [],
  }));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const proposal of proposals) {
    const parent = proposal.sourceTaskId && byId.get(proposal.sourceTaskId);
    if (!parent || proposal.status !== 'pending') continue;
    const target = typeof proposal.payload.id === 'string' ? byId.get(proposal.payload.id) : undefined;
    const title = typeof proposal.payload.title === 'string' ? proposal.payload.title : target?.title ?? 'Task update';
    cards.push({
      id: 'proposal:' + proposal.id, proposalId: proposal.id, boardId: 'nerve', title,
      status: 'triage', priority: 'normal', labels: [], createdAt: proposal.proposedAt, updatedAt: proposal.proposedAt,
      parents: [parent.id],
    });
  }
  return cards;
}
