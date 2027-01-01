import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkboardDag } from './WorkboardDag';
import type { WorkboardCard } from './lib/workboard';
import { People } from './lib/people';

const card = (id: string, extra: Partial<WorkboardCard> = {}) => ({ id, title: 'Task ' + id, status: 'todo', boardId: 'b', updatedAt: 1, parentIds: [], ...extra }) as unknown as WorkboardCard;

describe('WorkboardDag actions', () => {
  it('shows each card with its agent key and a tooltip that names its state, priority and labels', () => {
    const cards = [card('a', { agentId: 'forge', priority: 'high', labels: ['bug', 'ui'] })];
    const people = new People([{ id: 'forge', name: 'Forge', letters: 'F' }]);
    render(<WorkboardDag loose cards={cards} all={cards} people={people} suggested={[]} />);
    const node = screen.getByRole('button', { name: /Task a/ });
    expect(node.querySelector('[popover]')?.textContent).toBe('Task a\nTo do · Forge\nPriority: high\nLabels: bug, ui');
    expect(node).toHaveAccessibleDescription('Priority: high Labels: bug, ui');
    expect(node.querySelector('.agent-key')).toBeTruthy();
  });

  it('comments on and reassigns the selected card', async () => {
    const comment = vi.fn().mockResolvedValue(undefined);
    const reassign = vi.fn().mockResolvedValue(undefined);
    const cards = [card('a', { agentId: 'forge' })];
    const agents = [{ id: 'forge', name: 'Forge' }, { id: 'nexus', name: 'Nexus' }];
    render(<WorkboardDag loose cards={cards} all={cards} people={new People(agents as never)} suggested={[]} actions={{ comment, reassign, agents }} />);
    fireEvent.click(screen.getByRole('button', { name: /Task a/ }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'nexus' } });
    await waitFor(() => expect(reassign).toHaveBeenCalledWith('a', 'nexus'));
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'looks good' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(comment).toHaveBeenCalledWith('a', 'looks good'));
    expect(await screen.findByText('Comment added')).toBeTruthy();
  });
});
