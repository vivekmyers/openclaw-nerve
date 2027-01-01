import { useState } from 'react';
import { useGatewayOptional } from '@/contexts/GatewayContext';
import type { KnownAgent } from '@/features/sessions/useAgents';
import { WordButton } from '@/components/ui/WordButton';
import { WORKBOARD_STATUSES, type WorkboardBoard, type WorkboardCard, type WorkboardStatus } from './lib/workboard';

export const CREATE = 'workboard.cards.create';
export const UPDATE = 'workboard.cards.update';
export const MOVE = 'workboard.cards.move';
export const START = 'workboard.cards.start';
/** Cards a worker can still be started on; running, review, blocked and done already have one or are finished. */
const STARTABLE: readonly WorkboardStatus[] = ['triage', 'backlog', 'todo', 'scheduled', 'ready'];

export interface WorkboardWrites {
  can(method: string): boolean;
  create(draft: { boardId: string; title: string; notes: string; agentId: string }): Promise<void>;
  update(card: WorkboardCard, patch: Partial<Pick<WorkboardCard, 'title' | 'notes' | 'priority'>> & { agentId?: string | null }): Promise<void>;
  move(card: WorkboardCard, status: WorkboardStatus): Promise<void>;
  start(card: WorkboardCard): Promise<void>;
}

export function canStart(card: WorkboardCard) {
  return STARTABLE.includes(card.status);
}

/** Writes go straight to the gateway, guarded by the card's updatedAt, then re-read the board. */
export function useWorkboardWrites(refresh: () => void): WorkboardWrites | undefined {
  const gateway = useGatewayOptional();
  const rpc = gateway?.rpc;
  if (!rpc) return undefined;
  const can = (method: string) => !!gateway?.methods?.has(method);
  const after = async (work: Promise<unknown>) => { try { await work; } finally { refresh(); } };
  return {
    can,
    create: ({ boardId, title, notes, agentId }) => after(rpc(CREATE, {
      boardId, title, status: 'triage', priority: 'normal', labels: [],
      ...(notes.trim() && { notes }), ...(agentId && { agentId }),
    })),
    update: (card, patch) => after(rpc(UPDATE, { id: card.id, expectedUpdatedAt: card.updatedAt, patch })),
    move: (card, status) => after(rpc(MOVE, { id: card.id, status, expectedUpdatedAt: card.updatedAt })),
    start: (card) => after(rpc(START, { id: card.id })),
  };
}

function message(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return /conflict/i.test(text) ? 'This task changed meanwhile. It has been reloaded; try again.' : text;
}

function AgentSelect({ value, agents, onChange, label, disabled }: {
  value: string; agents: readonly KnownAgent[]; onChange: (id: string) => void; label: string; disabled?: boolean;
}) {
  const known = agents.some((agent) => agent.id === value);
  return (
    <select className="select" aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">Unassigned</option>
      {!known && value && <option value={value}>{value}</option>}
      {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name || agent.id}</option>)}
    </select>
  );
}

/** A draft lands in Triage on the chosen board, where Auto-link can still add its prerequisites. */
export function WorkboardDraft({ boards, boardId, agents, writes, onClose }: {
  boards: readonly WorkboardBoard[]; boardId: string | null; agents: readonly KnownAgent[]; writes: WorkboardWrites; onClose: () => void;
}) {
  const [board, setBoard] = useState(boardId ?? boards.find((b) => b.id === 'default')?.id ?? boards[0]?.id ?? 'default');
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [agentId, setAgentId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await writes.create({ boardId: board, title: title.trim(), notes, agentId });
      onClose();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="workboard-draft surface-plate" aria-label="New Workboard task" onSubmit={(event) => { event.preventDefault(); void save(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <input className="input type-card" autoFocus aria-label="Title" placeholder="Task title" value={title} onChange={(event) => setTitle(event.target.value)} />
      <textarea className="input type-text" aria-label="Notes" placeholder="Notes (optional)" rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
      <div className="workboard-draft-row">
        {!boardId && (
          <select className="select" aria-label="Board" value={board} onChange={(event) => setBoard(event.target.value)}>
            {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <AgentSelect label="Agent" value={agentId} agents={agents} onChange={setAgentId} />
        <WordButton type="submit" disabled={busy || !title.trim()}>{busy ? 'Adding…' : 'Add to Triage'}</WordButton>
        <WordButton type="button" onClick={onClose}>Cancel</WordButton>
      </div>
      {error && <p role="alert" className="type-small">{error}</p>}
    </form>
  );
}

/** Edit, reassign, move and start controls for one card, shown in its details pane. */
export function WorkboardCardEdits({ card, agents, writes }: { card: WorkboardCard; agents: readonly KnownAgent[]; writes: WorkboardWrites }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(card.title);
  const [notes, setNotes] = useState(card.notes ?? '');
  const run = async (what: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    try { await work(); } catch (err) { setError(message(err)); } finally { setBusy(null); }
  };
  return (
    <section className="workboard-edits" aria-label="Change task">
      <div className="workboard-draft-row">
        {writes.can(UPDATE) && (
          <AgentSelect label="Reassign" value={card.agentId ?? ''} agents={agents} disabled={!!busy}
            onChange={(id) => void run('assign', () => writes.update(card, { agentId: id || null }))} />
        )}
        {writes.can(MOVE) && (
          <select className="select" aria-label="Status" value={card.status} disabled={!!busy}
            onChange={(event) => void run('move', () => writes.move(card, event.target.value as WorkboardStatus))}>
            {WORKBOARD_STATUSES.map((status) => <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>)}
          </select>
        )}
        {writes.can(START) && canStart(card) && (
          <WordButton disabled={!!busy} onClick={() => void run('start', () => writes.start(card))}>{busy === 'start' ? 'Starting…' : 'Start'}</WordButton>
        )}
        {writes.can(UPDATE) && !editing && (
          <WordButton disabled={!!busy} onClick={() => { setTitle(card.title); setNotes(card.notes ?? ''); setEditing(true); }}>Edit</WordButton>
        )}
      </div>
      {editing && (
        <form className="workboard-draft" onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim()) return;
          void run('edit', async () => { await writes.update(card, { title: title.trim(), notes }); setEditing(false); });
        }}>
          <input className="input type-card" aria-label="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
          <textarea className="input type-text" aria-label="Notes" rows={5} value={notes} onChange={(event) => setNotes(event.target.value)} />
          <div className="workboard-draft-row">
            <WordButton type="submit" disabled={!!busy || !title.trim()}>{busy === 'edit' ? 'Saving…' : 'Save'}</WordButton>
            <WordButton type="button" onClick={() => setEditing(false)}>Cancel</WordButton>
          </div>
        </form>
      )}
      {error && <p role="alert" className="type-small">{error}</p>}
    </section>
  );
}
