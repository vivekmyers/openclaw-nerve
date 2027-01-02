import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewTaskCard } from './NewTaskCard';

vi.mock('@/features/workspace/panel', () => ({ useChanges: () => ({}) }));
const agents = ['nexus', 'ledger', 'designer', 'forge'].map((id) => ({ id, name: id, letters: id[0] }));

const answer = (over: Record<string, unknown> = {}) => ({
  agentId: 'forge', source: 'model', confidence: 0.9,
  alternatives: [{ agentId: 'designer', reason: 'ui' }], ...over,
});
const stubRoute = (body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => body }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  const cancel = screen.queryByRole('button', { name: 'Cancel' });
  if (cancel) fireEvent.click(cancel);
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Type a title and let the 500 ms route call run to completion. */
async function typeAndRoute(value: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
  await act(async () => { await vi.advanceTimersByTimeAsync(600); });
}

describe('route picker confidence', () => {
  it('preselects the model pick, shows its alternative and the confidence', async () => {
    stubRoute(answer());
    render(<NewTaskCard agents={agents} onAdd={vi.fn()} onClose={vi.fn()} />);
    await typeAndRoute('fix react bug');
    expect(screen.getByRole('button', { name: 'forge' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'designer' })).toHaveAttribute('title', 'Also fits: ui');
    expect(screen.getByText('Suggested 90%')).toBeInTheDocument();
  });

  it('shows the pick and its alternative but preselects nobody below the threshold', async () => {
    stubRoute(answer({ confidence: 0.2 }));
    render(<NewTaskCard agents={agents} onAdd={vi.fn()} onClose={vi.fn()} />);
    await typeAndRoute('fix react bug');
    expect(screen.getByRole('button', { name: 'forge' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'designer' })).toBeInTheDocument();
    expect(screen.getByText('Suggested 20%')).toBeInTheDocument();
  });
});
