import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentGuidanceSettings } from './AgentGuidanceSettings';

const base = {
  enabled: true,
  outsideKanbanRuns: true,
  targetMin: 1,
  targetMax: 3,
  maxMarkers: 5,
  encourage: true,
  extraInstructions: '',
};
const text = '## Nerve Kanban proposals\n\nAim for 1 to 3 proposals.';
const note = 'Agents pick up changes after the next OpenClaw gateway restart.';

function server() {
  const state = { settings: { ...base } as Record<string, unknown>, puts: [] as Record<string, unknown>[] };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'PUT') {
      const patch = (JSON.parse(String(init.body)) as { agentGuidance: Record<string, unknown> }).agentGuidance;
      state.puts.push(patch);
      state.settings = { ...state.settings, ...patch };
      return json({ ...state.settings, agentGuidanceFile: { path: '/tmp/x', changed: true } });
    }
    return json({ settings: state.settings, text, note });
  }));
  return state;
}

afterEach(() => vi.unstubAllGlobals());

describe('AgentGuidanceSettings', () => {
  it('shows the settings, the text agents get, and the restart note', async () => {
    server();
    render(<AgentGuidanceSettings />);
    expect(await screen.findByText('Follow-up proposals')).toBeInTheDocument();
    expect(screen.getByLabelText('Guidance agents will get')).toHaveValue(text);
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Ask agents to propose follow-up work' })).toBeChecked();
  });

  it('saves a toggle as an agentGuidance patch', async () => {
    const state = server();
    render(<AgentGuidanceSettings />);
    const toggle = await screen.findByRole('switch', { name: 'Ask agents to propose follow-up work' });
    fireEvent.click(toggle);
    await waitFor(() => expect(state.puts).toContainEqual({ enabled: false }));
  });

  it('saves an edited proposal range on blur', async () => {
    const state = server();
    render(<AgentGuidanceSettings />);
    const max = await screen.findByLabelText('Most proposals');
    fireEvent.change(max, { target: { value: '4' } });
    fireEvent.blur(max);
    await waitFor(() => expect(state.puts).toContainEqual({ targetMin: 1, targetMax: 4 }));
  });

  it('hides the tuning rows when proposals are off', async () => {
    const state = server();
    state.settings.enabled = false;
    render(<AgentGuidanceSettings />);
    expect(await screen.findByText('Follow-up proposals')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Lean toward proposing' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Guidance agents will get')).toBeInTheDocument();
  });
});
