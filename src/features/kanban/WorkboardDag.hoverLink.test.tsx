import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkboardDag } from './WorkboardDag';
import type { WorkboardCard } from './lib/workboard';

const card = (id: string, extra: Partial<WorkboardCard> = {}) => ({ id, title: 'Task ' + id, status: 'todo', boardId: 'b', updatedAt: 1, parentIds: [], ...extra }) as unknown as WorkboardCard;

describe('WorkboardDag hover add-dependent', () => {
  it('links two cards from the node "+" without selecting a card first', async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    render(<WorkboardDag loose boardName="Nerve" cards={[card('a'), card('b')]} agents={[]} actions={{ waitFor: wait }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add dependent to Task a' }));
    expect(screen.queryByRole('button', { name: /Add dependent/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Task b/ }));
    await waitFor(() => expect(wait).toHaveBeenCalledWith('b', 'a'));
    expect(await screen.findByText(/Task b waits for Task a/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Task b/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('refuses a dependent that is not To do or Backlog', () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    render(<WorkboardDag loose boardName="Nerve" cards={[card('a'), card('b', { status: 'running' } as Partial<WorkboardCard>)]} agents={[]} actions={{ waitFor: wait }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add dependent to Task a' }));
    fireEvent.click(screen.getByRole('button', { name: /^Task b/ }));
    expect(wait).not.toHaveBeenCalled();
    expect(screen.getByText(/Only To do or Backlog/)).toBeTruthy();
  });

  it('hides the hotspot when linking is not available', () => {
    render(<WorkboardDag loose boardName="Nerve" cards={[card('a')]} agents={[]} actions={{ comment: vi.fn() }} />);
    expect(screen.queryByRole('button', { name: /Add dependent/ })).toBeNull();
  });
});
