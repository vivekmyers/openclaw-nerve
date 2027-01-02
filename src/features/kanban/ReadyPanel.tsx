import { readyView } from './lib/readyView';
import type { KanbanTask } from './types';

/**
 * The dependency-aware Ready view, read-only: what can start now, and the reason each
 * otherwise eligible card cannot. Unlike the add-dependent controls, it changes nothing;
 * it recomputes from the board's links, so a closed blocker readies its successor on its own.
 */
export function ReadyPanel({ tasks, onOpen }: { tasks: readonly KanbanTask[]; onOpen: (id: string) => void }) {
  const view = readyView(tasks);
  if (view.ready.length === 0 && view.waiting.length === 0) return null;
  return <div className="ready-panel type-small" aria-label="Ready view">
    <div className="ready-panel-group">
      <span className="ready-panel-head">Ready now ({view.ready.length})</span>
      {view.ready.length === 0 && <span className="ready-panel-none">Nothing is ready.</span>}
      {view.ready.map((card) => (
        <button key={card.id} type="button" className="ready-panel-card" onClick={() => onOpen(card.id)}>{card.title}</button>
      ))}
    </div>
    {view.waiting.length > 0 && <div className="ready-panel-group">
      <span className="ready-panel-head">Waiting ({view.waiting.length})</span>
      {view.waiting.map((card) => (
        <span key={card.id} className="ready-panel-wait">
          <button type="button" className="ready-panel-card" onClick={() => onOpen(card.id)}>{card.title}</button>
          <span className="ready-panel-reason">{card.reason}</span>
        </span>
      ))}
    </div>}
  </div>;
}
