import { WorkboardPriorityChip } from './ToneChip';
import { dagTitle } from './lib/dagTitle';
import { Fragment, useMemo, useState } from 'react';
import { AgentKey, PersonKey } from '@/components/ui/AgentKey';
import { DagViewport } from './DagViewport';
import type { WorkboardCard } from './lib/workboard';
import { cardLinks, dagSize, layoutDag, lineage, type DagEdge } from './lib/workboardDag';
import { dagFilterActive, dagFilterChoices, filterDagCards, noDagFilter, UNASSIGNED, type DagFilter } from './lib/dagFilter';

type Agents = readonly { id: string; name: string }[];

const pad = 12;
const noSuggestions: readonly DagEdge[] = [];

/** The priority a Workboard card names. Normal adds nothing to the graph. */
const PRIORITY_WORD: Partial<Record<WorkboardCard['priority'], string>> = { urgent: 'Urgent', high: 'High', low: 'Low' };

/** What can be done to a card straight from the graph. Each returns once the change is saved. */
export interface DagActions {
  comment?: (id: string, body: string) => Promise<void>;
  reassign?: (id: string, agentId: string | null) => Promise<void>;
  waitFor?: (id: string, prerequisite: string) => Promise<void>;
}

/** Keep the controls at reading size, independent of the canvas zoom. */
function DagPanel({ card, agents, actions, choices, onOpen, onClose }: { card: WorkboardCard; agents: Agents; actions: DagActions; choices: WorkboardCard[]; onOpen?: (id: string) => void; onClose: () => void }) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [waitingFor, setWaitingFor] = useState('');
  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(true); setSaid('');
    try { await work(); setSaid(what); } catch (error) { setSaid('Not saved. ' + (error instanceof Error ? error.message : String(error))); } finally { setBusy(false); }
  };
  const known = !card.agentId || agents.some((agent) => agent.id === card.agentId);
  const prerequisite = choices.find((choice) => choice.id === waitingFor);
  return <div className="workboard-dag-panel" role="dialog" aria-label={'Act on ' + card.title}>
    <div className="workboard-dag-panel-head type-small"><span className="workboard-dag-panel-title">{card.title}</span><button type="button" className="workboard-dag-panel-x" aria-label="Close" onClick={onClose}>×</button></div>
    {actions.reassign && <label className="workboard-dag-panel-row type-small">Agent
      <select disabled={busy} value={card.agentId ?? ''} onChange={(event) => { const next = event.target.value || null; void run(next ? 'Assigned to ' + (agents.find((a) => a.id === next)?.name ?? next) : 'Unassigned', () => actions.reassign!(card.id, next)); }}>
        <option value="">Unassigned</option>
        {!known && <option value={card.agentId}>{card.agentId}</option>}
        {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </select>
    </label>}
    {choices.length > 0 && <form className="workboard-dag-panel-form" onSubmit={(event) => {
      event.preventDefault();
      if (prerequisite) void run(`Waits for ${prerequisite.title}`, async () => {
        await actions.waitFor!(card.id, prerequisite.id);
        setWaitingFor('');
      });
    }}>
      <label className="workboard-dag-panel-row type-small">Waits for
        <select disabled={busy} value={prerequisite?.id ?? ''} onChange={(event) => setWaitingFor(event.target.value)}>
          <option value="">Choose a task</option>
          {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.title}</option>)}
        </select>
      </label>
      <button type="submit" className="workboard-dag-panel-send type-small" disabled={!prerequisite || busy}>Add link</button>
    </form>}
    {actions.comment && <form className="workboard-dag-panel-form" onSubmit={(event) => { event.preventDefault(); const text = body.trim(); if (text) void run('Comment added', async () => { await actions.comment!(card.id, text); setBody(''); }); }}>
      <textarea className="type-small" rows={3} placeholder="Comment" aria-label="Comment" value={body} disabled={busy} onChange={(event) => setBody(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit(); }} />
      <div className="workboard-dag-panel-row">
        {onOpen && <button type="button" className="workboard-dag-panel-link type-small" onClick={() => onOpen(card.id)}>Open</button>}
        <button type="submit" className="workboard-dag-panel-send type-small" disabled={busy || !body.trim()}>Comment</button>
      </div>
    </form>}
    {said && <p className="workboard-dag-panel-said type-small" role="status">{said}</p>}
  </div>;
}

function statusWord(status: string) {
  return status === 'todo' ? 'To do' : status[0].toUpperCase() + status.slice(1);
}

/** Leave the source box and enter the target box on the sides that face each other. */
/** Which board link draws the line from an upstream card to the one that follows it. */
export function edgeRelation(edge: DagEdge, links: ReadonlyMap<string, ReturnType<typeof cardLinks>>): 'parent' | 'blocks' | undefined {
  const has = (id: string, types: readonly string[], target: string) => (links.get(id) ?? []).some((link) => typeof link.type === 'string' && types.includes(link.type) && link.targetCardId === target);
  if (has(edge.from, ['blocks'], edge.to) || has(edge.to, ['blocked_by'], edge.from)) return 'blocks';
  if (has(edge.from, ['child'], edge.to) || has(edge.to, ['parent'], edge.from)) return 'parent';
  return undefined;
}

/** What a line says when the pointer is on it. */
export function edgeLabel(from: string, to: string, relation: 'parent' | 'blocks' | undefined, hint?: boolean) {
  if (hint) return `${to} waits for ${from} (guessed)`;
  if (relation === 'blocks') return `${from} blocks ${to}`;
  if (relation === 'parent') return `${from} is parent of ${to}`;
  return `${to} waits for ${from}`;
}

function edgePath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const w = dagSize.nodeWidth, h = dagSize.nodeHeight;
  const ax = pad + a.x + w / 2, ay = pad + a.y + h / 2, bx = pad + b.x + w / 2, by = pad + b.y + h / 2;
  const dx = bx - ax, dy = by - ay;
  const vertical = Math.abs(dy) / h >= Math.abs(dx) / w;
  if (vertical) {
    const s = Math.sign(dy) || 1;
    const y1 = ay + s * h / 2, y2 = by - s * (h / 2 + 2), bend = (y2 - y1) / 2;
    return `M ${ax} ${y1} C ${ax} ${y1 + bend}, ${bx} ${y2 - bend}, ${bx} ${y2}`;
  }
  const s = Math.sign(dx) || 1;
  const x1 = ax + s * w / 2, x2 = bx - s * (w / 2 + 2), bend = (x2 - x1) / 2;
  return `M ${x1} ${ay} C ${x1 + bend} ${ay}, ${x2 - bend} ${by}, ${x2} ${by}`;
}

/** Linked Workboard cards as a top-down dependency graph, laid out automatically. */
/** Owner / status menus and the collapse-Done toggle above the graph. */
function DagFilterBar({ cards, agents, filter, onChange, doneHidden }: { cards: readonly WorkboardCard[]; agents: Agents; filter: DagFilter; onChange: (next: DagFilter) => void; doneHidden: number }) {
  const choices = useMemo(() => dagFilterChoices(cards), [cards]);
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const hasDone = choices.statuses.includes('done');
  return <div className="workboard-dag-filters type-small" role="group" aria-label="Filter graph">
    <label>Owner{' '}
      <select aria-label="Filter by owner" value={filter.owner} onChange={(event) => onChange({ ...filter, owner: event.target.value })}>
        <option value="">Anyone</option>
        {choices.owners.map((id) => <option key={id} value={id}>{names.get(id) ?? id}</option>)}
        {choices.unassigned && <option value={UNASSIGNED}>Unassigned</option>}
      </select>
    </label>
    <label>Status{' '}
      <select aria-label="Filter by status" value={filter.status} onChange={(event) => onChange({ ...filter, status: event.target.value as DagFilter['status'] })}>
        <option value="">Any</option>
        {choices.statuses.map((status) => <option key={status} value={status}>{statusWord(status)}</option>)}
      </select>
    </label>
    {hasDone && <button type="button" aria-pressed={filter.collapseDone} onClick={() => onChange({ ...filter, collapseDone: !filter.collapseDone })}>
      {filter.collapseDone ? `Show Done${doneHidden ? ` (${doneHidden})` : ''}` : 'Collapse Done'}
    </button>}
    {dagFilterActive(filter) && <button type="button" onClick={() => onChange(noDagFilter)}>Clear</button>}
  </div>;
}

export function WorkboardDag(props: { actions?: DagActions; cards: readonly WorkboardCard[]; boardName: string; agents: Agents; suggested?: readonly DagEdge[]; onOpen?: (id: string) => void; loose?: boolean }) {
  const [filter, setFilter] = useState<DagFilter>(noDagFilter);
  const shown = useMemo(() => filterDagCards(props.cards, filter), [props.cards, filter]);
  const bar = <DagFilterBar cards={props.cards} agents={props.agents} filter={filter} onChange={setFilter} doneHidden={shown.doneHidden} />;
  if (dagFilterActive(filter) && !shown.cards.length) {
    return <>{bar}<p className="workboard-note type-small text-muted-foreground">No cards match this filter.</p></>;
  }
  return <>{props.cards.length > 0 && bar}<WorkboardDagGraph key={JSON.stringify(filter)} {...props} cards={shown.cards} /></>;
}

function WorkboardDagGraph({ cards, boardName, agents, suggested = noSuggestions, onOpen, loose = false, actions }: { actions?: DagActions; cards: readonly WorkboardCard[]; boardName: string; agents: Agents; suggested?: readonly DagEdge[]; onOpen?: (id: string) => void; loose?: boolean }) {
  const layout = useMemo(() => layoutDag(cards, dagSize, suggested, { loose }), [cards, suggested, loose]);
  const [focus, setFocus] = useState<string>();
  const [panelLeft, setPanelLeft] = useState(false);
  /** The card whose hover "+" was pressed: the next card clicked will wait for it. */
  const [linkFrom, setLinkFrom] = useState<string>();
  const [linkSaid, setLinkSaid] = useState<string>();
  const relations = useMemo(() => new Map(layout.nodes.map(({ card }) => [card.id, cardLinks(card)])), [layout.nodes]);
  const [hovered, setHovered] = useState<string>();
  const at = useMemo(() => new Map(layout.nodes.map((node) => [node.card.id, node])), [layout.nodes]);
  const selected = focus ? at.get(focus)?.card : undefined;
  const edges: (DagEdge & { hint?: boolean })[] = useMemo(() => [...layout.edges, ...layout.suggested.map((edge) => ({ ...edge, hint: true }))], [layout]);
  const linked = useMemo(() => new Set(edges.flatMap((edge) => [edge.from, edge.to])), [edges]);
  const lit = useMemo(() => selected && linked.has(selected.id) ? lineage(selected.id, edges) : undefined, [selected, linked, edges]);
  const names = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents]);

  if (!layout.nodes.length) {
    return <p className="workboard-note type-small text-muted-foreground">{loose ? `No open tasks on ${boardName}.` : `No linked cards on ${boardName}. Parent, child and blocking links show up here.`}</p>;
  }
  const width = layout.width + pad * 2;
  const height = layout.height + pad * 2;
  const choices = actions?.waitFor && selected && (selected.status === 'todo' || selected.status === 'backlog') && (selected.parents?.length ?? 0) < 50
    ? cards.filter((other) => !other.proposalId && other.status !== 'done' && other.id !== selected.id && !lit?.has(other.id))
    : [];
  const caption = <>
    {layout.nodes.length} {layout.nodes.length === 1 ? 'card' : 'cards'}{loose && `, ${linked.size} linked`}
    {layout.unlinked.length > 0 && `, ${layout.unlinked.length} ${loose ? 'done' : 'without links'} hidden`}.
    {layout.suggested.length > 0 && ` ${layout.suggested.length} inferred ${layout.suggested.length === 1 ? 'link' : 'links'} dashed.`}
    {layout.dropped.length > 0 && ` ${layout.dropped.length} circular links left out.`}
    {linkFrom ? ` Pick the card that should wait for ${at.get(linkFrom)?.card.title ?? 'it'}. Esc cancels.` : linked.size ? ' Select a card to trace its chain.' : actions?.waitFor && ' Select a To do or Backlog card to add a link.'}
    {linkSaid && <span role="status"> {linkSaid}</span>}
  </>;
  const canWait = (card: WorkboardCard) => (card.status === 'todo' || card.status === 'backlog') && (card.parents?.length ?? 0) < 50;
  const linkTo = (dependent: WorkboardCard) => {
    const prerequisite = linkFrom ? at.get(linkFrom)?.card : undefined;
    setLinkFrom(undefined);
    if (!prerequisite || !actions?.waitFor || dependent.id === prerequisite.id) return;
    if (!canWait(dependent)) { setLinkSaid('Not linked. Only To do or Backlog cards can wait.'); return; }
    if (lineage(dependent.id, edges).has(prerequisite.id)) { setLinkSaid('Not linked. These cards are already in one chain.'); return; }
    actions.waitFor(dependent.id, prerequisite.id).then(
      () => setLinkSaid(`${dependent.title} waits for ${prerequisite.title}`),
      (error) => setLinkSaid('Not saved. ' + (error instanceof Error ? error.message : String(error))),
    );
  };
  return <DagViewport name={boardName} width={width} height={height} caption={caption} panelLeft={panelLeft} onEscape={() => { if (linkFrom) setLinkFrom(undefined); else setFocus(undefined); }}
    panel={actions && selected && <DagPanel key={selected.id} card={selected} agents={agents} actions={selected.proposalId ? {} : actions} choices={selected.proposalId ? [] : choices} onOpen={onOpen} onClose={() => setFocus(undefined)} />}>
        <svg className="workboard-dag-edges" width={width} height={height} aria-hidden="true">
          <defs>
            <marker id="workboard-dag-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 8 4 L 0 8 z" fill="context-stroke" />
            </marker>
          </defs>
          {edges.map((edge: DagEdge & { hint?: boolean }) => {
            const from = at.get(edge.from)!;
            const to = at.get(edge.to)!;
            const on = lit ? lit.has(edge.from) && lit.has(edge.to) : undefined;
            const key = (edge.hint ? '~' : '') + edge.from + '>' + edge.to;
            const label = edgeLabel(from.card.title, to.card.title, edgeRelation(edge, relations), edge.hint);
            return <g key={key}>
            <path
              className="workboard-dag-edge"
              data-hover={hovered === key ? '' : undefined}
              data-running={from.card.status === 'running' || to.card.status === 'running' ? '' : undefined}
              data-dim={on === false ? '' : undefined}
              data-lit={on ? '' : undefined}
              data-hint={edge.hint ? '' : undefined}
              markerEnd="url(#workboard-dag-arrow)"
              d={edgePath(from, to)}
            />
            <path
              className="workboard-dag-edge-hit"
              data-testid="workboard-dag-edge-hit"
              d={edgePath(from, to)}
              onMouseEnter={() => setHovered(key)}
              onMouseLeave={() => setHovered((was) => (was === key ? undefined : was))}
            ><title>{label}</title></path>
            </g>;
          })}
        </svg>
        {hovered && (() => {
          const edge = edges.find((e: DagEdge & { hint?: boolean }) => (e.hint ? '~' : '') + e.from + '>' + e.to === hovered);
          const a = edge && at.get(edge.from), b = edge && at.get(edge.to);
          if (!edge || !a || !b) return null;
          const x = pad + (a.x + b.x) / 2 + dagSize.nodeWidth / 2, y = pad + (a.y + b.y) / 2 + dagSize.nodeHeight / 2;
          return <span className="workboard-dag-edge-label type-small" role="tooltip" style={{ left: x, top: y }}>
            {edgeLabel(a.card.title, b.card.title, edgeRelation(edge, relations), edge.hint)}
          </span>;
        })()}
        {layout.nodes.map((node) => {
          const { agentId, status, priority, labels } = node.card;
          const owner = agentId ? names.get(agentId) ?? agentId : 'Unassigned';
          const state = status === 'running' ? 'live' : status === 'blocked' || status === 'review' ? 'operator' : 'off';
          const urgency = PRIORITY_WORD[priority] ?? null;
          const tip = [node.card.title, `${statusWord(status)} · ${urgency ? urgency + ' priority · ' : ''}${owner}`, labels?.length ? labels.join(', ') : ''].filter(Boolean).join('\n');
          return <Fragment key={node.card.id}><button
          type="button"
          className="workboard-dag-node"
          data-status={node.card.status}
          data-dim={lit && !lit.has(node.card.id) ? '' : undefined}
          aria-pressed={focus === node.card.id}
          data-link-source={linkFrom === node.card.id ? '' : undefined}
          title={tip}
          style={{ left: pad + node.x, top: pad + node.y, width: dagSize.nodeWidth, height: dagSize.nodeHeight }}
          onClick={(event) => {
            if (linkFrom) { if (!node.card.proposalId) linkTo(node.card); return; }
            // Opening the panel must not move the double-click target.
            const bounds = event.currentTarget.closest('.workboard-dag')!.getBoundingClientRect();
            const rect = event.currentTarget.getBoundingClientRect();
            setPanelLeft(rect.left + rect.width / 2 > bounds.left + bounds.width / 2);
            setFocus((current) => (current === node.card.id ? undefined : node.card.id));
          }}
          onDoubleClick={onOpen && (() => onOpen(node.card.id))}
        >
          {agentId
            ? <AgentKey decorative size={22} agentId={agentId} name={owner} state={state} />
            : <PersonKey decorative who="nobody" size={22} />}
          <span className="workboard-dag-body">
            <span className="workboard-dag-title type-title">{dagTitle(node.card.title, node.card.notes)}</span>
            <span className="workboard-dag-meta type-small"><span className="workboard-dag-dot" aria-hidden="true" />{node.card.proposalId ? 'Pending proposal' : statusWord(status) + ' · ' + owner}{urgency && <> · <span className="workboard-dag-priority" data-priority={node.card.priority}><WorkboardPriorityChip priority={node.card.priority} /></span></>}</span>
          </span>
        </button>
        {actions?.waitFor && !node.card.proposalId && node.card.status !== 'done' && !linkFrom && <button
          type="button"
          className="workboard-dag-add type-small"
          aria-label={`Add dependent to ${node.card.title}`}
          title="Add dependent: pick a card that waits for this one"
          style={{ left: pad + node.x + dagSize.nodeWidth / 2, top: pad + node.y + dagSize.nodeHeight }}
          onClick={(event) => {
            const source = event.currentTarget.previousElementSibling;
            if (source instanceof HTMLButtonElement) source.focus({ preventScroll: true });
            setLinkSaid(undefined);
            setLinkFrom(node.card.id);
          }}
        >+</button>}
        </Fragment>;
        })}
  </DagViewport>;
}
