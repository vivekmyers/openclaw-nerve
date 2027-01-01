import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewTaskCard } from './NewTaskCard';

function png(name = 'image.png') {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
}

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
    // With nothing typed, the coordinator fallback leads: nexus, forge, then roster order
    expect(screen.queryByRole('button', { name: 'designer' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fix react bug' } });
    expect(screen.getByRole('button', { name: 'forge' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ledger' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All agents' }));
    expect(screen.getByRole('button', { name: 'ledger' })).toBeInTheDocument();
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

describe('a new task card', () => {
  it('takes a pasted screenshot and adds it with the task', async () => {
    URL.createObjectURL ??= vi.fn(() => 'blob:x');
    URL.revokeObjectURL ??= vi.fn();
    const onAdd = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(<NewTaskCard agents={[]} onAdd={onAdd} onClose={() => undefined} />);
    const field = screen.getByRole('textbox', { name: 'What needs doing?' });
    await user.type(field, 'Fix the pill');
    const image = png();
    fireEvent.paste(field, { clipboardData: { files: [image], types: ['Files'], getData: () => '' } });
    expect(screen.getByRole('group', { name: 'Images for this task' })).toBeInTheDocument();
    expect(field).toHaveValue('Fix the pill');
    await user.click(screen.getByRole('button', { name: /^Add/ }));
    expect(onAdd).toHaveBeenCalledWith({ title: 'Fix the pill' }, [image]);
  });

  it('leaves pasted text to the title', () => {
    const onAdd = vi.fn(async () => undefined);
    render(<NewTaskCard agents={[]} onAdd={onAdd} onClose={() => undefined} />);
    const field = screen.getByRole('textbox', { name: 'What needs doing?' });
    fireEvent.paste(field, { clipboardData: { files: [], types: ['text/plain'], getData: () => 'words' } });
    expect(screen.queryByRole('group', { name: 'Images for this task' })).toBeNull();
  });
});
