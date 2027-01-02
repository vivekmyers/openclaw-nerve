import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkboardDag } from './WorkboardDag';
import type { WorkboardCard } from './lib/workboard';

const card = (id: string, extra: Partial<WorkboardCard> = {}) => ({ id, title: 'Task ' + id, status: 'todo', boardId: 'b', updatedAt: 1, parentIds: [], ...extra }) as unknown as WorkboardCard;

describe('WorkboardDag actions', () => {
  it('comments on and reassigns the selected card', async () => {
    const comment = vi.fn().mockResolvedValue(undefined);
    const reassign = vi.fn().mockResolvedValue(undefined);
    render(<WorkboardDag loose boardName="Nerve" cards={[card('a', { agentId: 'forge' })]} agents={[{ id: 'forge', name: 'Forge' }, { id: 'nexus', name: 'Nexus' }]} actions={{ comment, reassign }} />);
    fireEvent.click(screen.getByTitle('Task a'));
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
