import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CREATE, MOVE, START, UPDATE, WorkboardCardEdits, WorkboardDraft, useWorkboardWrites } from './WorkboardEdits';
import type { WorkboardCard } from './lib/workboard';

const rpc = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => ({}));
const gateway = { rpc, methods: new Set([CREATE, UPDATE, MOVE, START]) };
vi.mock('@/contexts/GatewayContext', () => ({ useGatewayOptional: () => gateway }));

const agents = [{ id: 'forge', name: 'Forge', letters: 'F' }, { id: 'ops', name: 'Ops', letters: 'O' }];
const card: WorkboardCard = { id: 'c1', boardId: 'research', title: 'Old', status: 'todo', priority: 'normal', labels: [], createdAt: 1, updatedAt: 7, agentId: 'ops' };

function Edits({ refresh, draft }: { refresh: () => void; draft?: boolean }) {
  const writes = useWorkboardWrites(refresh)!;
  return draft
    ? <WorkboardDraft boards={[{ id: 'default', name: 'Default', active: 0 }, { id: 'research', name: 'Research', active: 1 }]} boardId={null} agents={agents} writes={writes} onClose={() => {}} />
    : <WorkboardCardEdits card={card} agents={agents} writes={writes} />;
}

describe('Workboard edits', () => {
  it('drafts a task into Triage on the chosen board with an agent', async () => {
    rpc.mockClear();
    const refresh = vi.fn();
    render(<Edits refresh={refresh} draft />);
    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), 'Write the thing');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Board' }), 'research');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Agent' }), 'forge');
    await userEvent.click(screen.getByRole('button', { name: 'Add to Triage' }));
    expect(rpc).toHaveBeenCalledWith(CREATE, expect.objectContaining({ boardId: 'research', title: 'Write the thing', status: 'triage', agentId: 'forge' }));
    expect(refresh).toHaveBeenCalled();
  });

  it('reassigns, moves and starts a card, guarded by updatedAt', async () => {
    rpc.mockClear();
    render(<Edits refresh={() => {}} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Reassign' }), 'forge');
    expect(rpc).toHaveBeenCalledWith(UPDATE, { id: 'c1', expectedUpdatedAt: 7, patch: { agentId: 'forge' } });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Reassign' }), '');
    expect(rpc).toHaveBeenLastCalledWith(UPDATE, { id: 'c1', expectedUpdatedAt: 7, patch: { agentId: null } });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'ready');
    expect(rpc).toHaveBeenLastCalledWith(MOVE, { id: 'c1', status: 'ready', expectedUpdatedAt: 7 });
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(rpc).toHaveBeenLastCalledWith(START, { id: 'c1' });
  });

  it('edits title and notes', async () => {
    rpc.mockClear();
    render(<Edits refresh={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const title = screen.getByRole('textbox', { name: 'Title' });
    await userEvent.clear(title);
    await userEvent.type(title, 'New');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(rpc).toHaveBeenLastCalledWith(UPDATE, { id: 'c1', expectedUpdatedAt: 7, patch: { title: 'New', notes: '' } });
  });
});
