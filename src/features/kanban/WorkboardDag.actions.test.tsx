import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentIdentityProvider } from '@/features/identity/agentIdentity';
import { WorkboardDag } from './WorkboardDag';
import type { WorkboardCard } from './lib/workboard';

const card = (id: string, extra: Partial<WorkboardCard> = {}) => ({ id, title: 'Task ' + id, status: 'todo', boardId: 'b', updatedAt: 1, parentIds: [], ...extra }) as unknown as WorkboardCard;

describe('WorkboardDag actions', () => {
  it('shows the assigned avatar and keeps actions usable when the canvas zooms', () => {
    render(<AgentIdentityProvider value={{ forge: { avatarUrl: '/avatar/forge' } }}>
      <WorkboardDag loose boardName="Nerve" cards={[card('a', { agentId: 'forge' }), card('b')]}
        agents={[{ id: 'forge', name: 'Forge' }]} actions={{ comment: vi.fn() }} />
    </AgentIdentityProvider>);
    const node = screen.getByRole('button', { name: /Task a.*Forge/ });
    expect(node.querySelector('img')).toHaveAttribute('src', '/avatar/forge');
    expect(screen.getByRole('button', { name: /Task b.*Unassigned/ })).toBeVisible();
    fireEvent.click(node);
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'Keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveTextContent('125%');
    expect(screen.getByLabelText('Comment')).toHaveValue('Keep this draft');
    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom to 100%' }));
    expect(screen.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveTextContent('100%');
  });

  it('names state, priority, owner and labels on the node and its hover info', () => {
    render(<WorkboardDag loose boardName="Nerve" cards={[card('a', { agentId: 'forge', priority: 'urgent', labels: ['cron', 'flaky'] })]} agents={[{ id: 'forge', name: 'Forge' }]} />);
    const node = screen.getByRole('button', { name: /Task a/ });
    expect(node).toHaveAttribute('title', 'Task a\nTo do · Urgent priority · Forge\ncron, flaky');
    expect(node).toHaveTextContent('To do · Forge · Urgent');
  });

  it('comments on and reassigns the selected card', async () => {
    const comment = vi.fn().mockResolvedValue(undefined);
    const reassign = vi.fn().mockResolvedValue(undefined);
    render(<WorkboardDag loose boardName="Nerve" cards={[card('a', { agentId: 'forge' })]} agents={[{ id: 'forge', name: 'Forge' }, { id: 'nexus', name: 'Nexus' }]} actions={{ comment, reassign }} />);
    fireEvent.click(screen.getByRole('button', { name: /Task a/ }));
    fireEvent.change(screen.getAllByRole('combobox').find((el) => !el.getAttribute('aria-label')?.startsWith('Filter by'))!, { target: { value: 'nexus' } });
    await waitFor(() => expect(reassign).toHaveBeenCalledWith('a', 'nexus'));
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'looks good' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(comment).toHaveBeenCalledWith('a', 'looks good'));
    expect(await screen.findByText('Comment added')).toBeTruthy();
  });

  it('shows a priority chip on the node face for urgent, high and low, and none for normal', () => {
    const cards = [card('u', { priority: 'urgent' }), card('h', { priority: 'high' }), card('n', { priority: 'normal' }), card('l', { priority: 'low' })];
    render(<WorkboardDag loose cards={cards} boardName="Nerve" agents={[]} suggested={[]} />);
    const chip = (id: string) => screen.getByRole('button', { name: new RegExp('Task ' + id) }).querySelector('.workboard-dag-priority');
    expect(chip('u')).toHaveTextContent('Urgent');
    expect(chip('u')).toHaveAttribute('data-priority', 'urgent');
    expect(chip('h')).toHaveTextContent('High');
    expect(chip('l')).toHaveTextContent('Low');
    expect(chip('n')).toBeNull();
  });
});
