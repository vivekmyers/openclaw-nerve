import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTaskBoard } from '../hooks/useTaskBoard';
import type { ShownTask } from '../lib/taskState';
import { makeTask, running } from '../testTasks';
import { TaskPage } from './TaskPage';

vi.mock('@/contexts/SessionContext', () => ({ useSessionContext: () => ({ sessions: [], agentStatus: {} }) }));
vi.mock('@/contexts/GatewayContext', () => ({ useGateway: () => ({ methods: null, connectionState: 'connected' }), useGatewayOptional: () => null }));
vi.mock('@/features/sessions/useAgents', () => ({ useAgents: () => [] }));
vi.mock('@/features/questions/QuestionsContext', () => ({ useAskedQuestions: () => ({ known: {} }) }));
vi.mock('@/features/approvals/useChatApprovals', () => ({ useChatApprovals: () => ({ approvals: [] }) }));
vi.mock('@/features/progress/useProgressCard', () => ({ useProgressCard: () => ({ card: { steps: [{ step: 'Checking email', status: 'in_progress' }] } }) }));

function open(change: Partial<ShownTask>, others: ShownTask[] = []) {
  const task = makeTask({ assignee: 'agent:ada', ...change });
  const readAgain = vi.fn(async () => {});
  const start = vi.fn();
  function Page() {
    const board = useTaskBoard({ active: false, tell: vi.fn() });
    return <TaskPage id={task.id} board={{ ...board, rows: [task, ...others], loading: false, moves: { ...board.moves, readAgain, start } }} onClose={vi.fn()} onOpenTask={vi.fn()} />;
  }
  render(<Page />);
  return { task, readAgain, start };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('task page controls', () => {
  it.each([
    ['queued', 'Queued. Waiting for the gateway to confirm execution.'],
    [undefined, 'The gateway has not confirmed execution.'],
  ] as const)('keeps Stop but shows no live progress for phase %s', (phase, message) => {
    open({ status: 'in-progress', run: { ...running, phase } });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.queryByText(/is working on it|Checking email/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start Ada' })).toBeNull();
  });

  it('shows progress after gateway confirmation', () => {
    open({ status: 'in-progress', run: running });
    expect(screen.getByText('Ada is working on it.')).toBeInTheDocument();
    expect(screen.getByText('Checking email')).toBeInTheDocument();
  });

  it('uses linked tasks when a full record has no prerequisite count', () => {
    open({ prerequisiteIds: ['two'] }, [makeTask({ id: 'two', title: 'Check the schema' })]);
    expect(screen.getByText('Waits for Check the schema before it can start.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start Ada' })).toBeNull();
    expect(screen.queryByText('In progress starts Ada')).toBeNull();
  });

  it('does not retry while a prerequisite is hidden by a filter', () => {
    open({ unresolvedPrerequisiteCount: 2, run: { ...running, status: 'error' } });
    expect(screen.getByText('Waits for 2 others before it can start.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('still retrieves missing results while blocked in Review', async () => {
    const { task, readAgain, start } = open({ status: 'review', unresolvedPrerequisiteCount: 1, run: { ...running, status: 'error', resultUnavailable: true } });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Read it again' }));
    expect(readAgain).toHaveBeenCalledWith(task);
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it.each([
    [{ unresolvedPrerequisiteCount: 1 }, /before it can be approved/],
    [{ approvalBlock: 'Attach verification first.', approvalNeedsEvidence: true }, /Attach verification first/],
    [{ outcome: { kind: 'partial', at: 5, reason: 'Missing checks.' } }, /Approval requires a successful outcome/],
    [{ outcome: undefined }, /No successful outcome was recorded/],
    [{ run: { ...running, status: 'aborted' } }, /did not finish successfully/],
  ] as const)('withholds approval but retains feedback for %j', (change, reason) => {
    open({ status: 'review', run: { ...running, status: 'done' }, outcome: { kind: 'success', at: 5, reason: 'Checks passed.' }, ...change });
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send back' })).toBeInTheDocument();
  });
});
