import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NewTaskCard } from './NewTaskCard';

function png(name = 'image.png') {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
}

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
