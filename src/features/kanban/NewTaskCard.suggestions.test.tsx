import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewTaskCard } from './NewTaskCard';

vi.mock('@/features/workspace/panel', () => ({ useChanges: () => ({}) }));
const agents = ['nexus', 'ledger', 'designer', 'forge', 'iris'].map((id) => ({ id, name: id, letters: id[0] }));
afterEach(() => {
  const cancel = screen.queryByRole('button', { name: 'Cancel' });
  if (cancel) fireEvent.click(cancel);
  cleanup();
});

describe('new task agent suggestions', () => {
  it('shows names, updates from typing, and can reveal the whole roster', () => {
    render(<NewTaskCard agents={agents} onAdd={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'iris' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'nexus' })).toHaveTextContent('nexus');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fix react bug' } });
    expect(screen.getByRole('button', { name: 'forge' })).toHaveTextContent('forge');
    expect(screen.queryByRole('button', { name: 'ledger' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All agents' }));
    expect(screen.getByRole('button', { name: 'ledger' })).toHaveTextContent('ledger');
    fireEvent.click(screen.getByRole('button', { name: 'Fewer agents' }));
    expect(screen.queryByRole('button', { name: 'ledger' })).not.toBeInTheDocument();
  });
  it('preserves manual selection when the title changes and submits that assignee', () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    render(<NewTaskCard agents={agents} onAdd={onAdd} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'ledger' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fix react bug' } });
    expect(screen.getByRole('button', { name: 'ledger' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /Add/ }));
    expect(onAdd).toHaveBeenCalledWith({ title: 'fix react bug', assignee: 'agent:ledger' }, []);
  });
});
