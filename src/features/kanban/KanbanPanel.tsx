import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { RuleNode } from '@/components/ui/Diamond';
import { Button } from '@/components/ui/button';
import { Toast } from '@/components/ui/Toast';
import { WordButton } from '@/components/ui/WordButton';
import { useSessionContext } from '@/contexts/SessionContext';
import { getRootAgentId } from '@/features/sessions/sessionKeys';
import { PanelLead, PANEL_WORDS, usePanelLoad } from '@/features/workspace/panel';
import '@/features/workspace/panel/panel.css';
import { useBackHandler } from '@/hooks/useBackHandler';
import { useToast } from '@/hooks/useToast';
import { TOGGLE_GRAPH_EVENT } from '@/hooks/useAppKeys';
import type { KanbanCardProps } from './KanbanCard';
import { KanbanBoard } from './KanbanBoard';
import { KanbanHeader } from './KanbanHeader';
import { NewTaskCard } from './NewTaskCard';
import { WorkboardDag, type DagActions } from './WorkboardDag';
import { ReadyPanel } from './ReadyPanel';
import { taskRequests } from './lib/taskRequests';
import { WorkboardView } from './WorkboardView';
import { localDagCards } from './lib/localDag';
import { useCloseAside } from './hooks/useCloseAside';
import { useLocalAutoLink } from './hooks/useLocalAutoLink';
import { NO_FILTERS, type KanbanFilters } from './hooks/useKanban';
import { useProposals } from './hooks/useProposals';
import { useTaskBoard } from './hooks/useTaskBoard';
import { TaskPage } from './page/TaskPage';
import type { KanbanTask } from './types';
import './board.css';

interface KanbanPanelProps {
  initialFilters?: KanbanFilters;
  /** Opens the chat of a task's run. */
  onOpenRun?: (id: string, session: string, filters: KanbanFilters) => void;
  /** Opens the page of this task. */
  initialTaskId?: string | null;
  /** Called once the page is open (to clear the id). */
  onInitialTaskConsumed?: () => void;
  /** Opens the proposals with this one marked. */
  initialProposalId?: string | null;
  /** Called once the proposal has been shown (to clear the id). */
  onInitialProposalConsumed?: () => void;
  /** A request for a new task; each new value opens the card for one once, also when it came before this was mounted. */
  createTaskRequest?: number | null;
  /** Called once that card is open (to clear the request). */
  onCreateTaskRequestConsumed?: () => void;
}

export function KanbanPanel(props: KanbanPanelProps = {}) {
  // A command can arrive while Workboard is showing and the local board isn't mounted.
  const [createEvent, setCreateEvent] = useState<Event | null>(null);
  useEffect(() => {
    window.addEventListener('nerve:open-create-task', setCreateEvent);
    return () => window.removeEventListener('nerve:open-create-task', setCreateEvent);
  }, []);
  const request = createEvent ?? props.createTaskRequest;
  return (
    <WorkboardView localRequest={request ?? props.initialTaskId ?? props.initialProposalId}>
      {(source) => (
        <NerveBoard
          {...props}
          source={source}
          createTaskRequest={request}
          onCreateTaskRequestConsumed={createEvent ? () => setCreateEvent(null) : props.onCreateTaskRequestConsumed}
        />
      )}
    </WorkboardView>
  );
}

/** The local strip, lanes, and the page of a task over their right side. */
function NerveBoard({
  source, initialFilters, onOpenRun, initialTaskId, onInitialTaskConsumed, initialProposalId, onInitialProposalConsumed, createTaskRequest, onCreateTaskRequestConsumed,
}: Omit<KanbanPanelProps, 'createTaskRequest'> & { source: ReactNode; createTaskRequest?: Event | number | null }) {
  const toast = useToast();
  const board = useTaskBoard({ initialFilters, tell: toast.show });
  const { rows, ready, loading, error, filters, setFilters, filtered, fetchTasks, agents, newIn, addTask } = board;
  const {
    proposals, loading: proposalsLoading, error: proposalError, refetch: retryProposals, approveProposal, rejectProposal,
  } = useProposals();
  const { currentSession } = useSessionContext();

  const [selection, setSelection] = useState<{ id: string; reveal: boolean } | null>(null);
  const [creating, setCreating] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  /* A task opened from elsewhere, once the board is there to show it on */
  const [requestedId, setRequestedId] = useState<string | null>(null);
  if (!loading && requestedId !== (initialTaskId ?? null)) {
    setRequestedId(initialTaskId ?? null);
    if (initialTaskId) setSelection({ id: initialTaskId, reveal: true });
  }
  const consumedTask = useRef<string | null>(null);
  useEffect(() => {
    if (requestedId && requestedId !== consumedTask.current) onInitialTaskConsumed?.();
    consumedTask.current = requestedId;
  }, [requestedId, onInitialTaskConsumed]);

  // The strip opens the proposals and marks this one. The request is done once it is in the list, or
  // once the first load shows that it was answered already. A cleared id makes the next request fresh.
  const consumedProposal = useRef<string | null>(null);
  useEffect(() => {
    if (!initialProposalId) {
      consumedProposal.current = null;
      return;
    }
    if (initialProposalId === consumedProposal.current) return;
    if ((proposalError || proposalsLoading) && !proposals.some((proposal) => proposal.id === initialProposalId)) return;
    consumedProposal.current = initialProposalId;
    onInitialProposalConsumed?.();
  }, [initialProposalId, proposals, proposalsLoading, proposalError, onInitialProposalConsumed]);

  /* A new task from the command palette. The app holds the request until this view is there. */
  const startCreating = useCallback(() => {
    setSelection(null);
    setCreating(true);
  }, []);
  const [seenCreate, setSeenCreate] = useState<Event | number | null>(null);
  if (createTaskRequest != null && createTaskRequest !== seenCreate) {
    setSeenCreate(createTaskRequest);
    startCreating();
  }
  useEffect(() => {
    if (seenCreate !== null && createTaskRequest === seenCreate) onCreateTaskRequestConsumed?.();
  }, [seenCreate, createTaskRequest, onCreateTaskRequestConsumed]);

  /* The page takes the focus when it was opened by keyboard, and gives it back to its card */
  const byKeyboard = useRef(false);
  const open = useCallback<KanbanCardProps['onOpen']>((task, event) => {
    byKeyboard.current = event.detail === 0;
    setSelection({ id: task.id, reveal: false });
  }, []);
  const openLinked = useCallback((task: KanbanTask) => setSelection({ id: task.id, reveal: true }), []);
  const selectedId = selection?.id;
  const lastOpen = useRef<string | undefined>(undefined);
  useEffect(() => {
    const before = lastOpen.current;
    lastOpen.current = selectedId;
    if (!root.current || before === selectedId) return;
    if (selectedId) {
      if (byKeyboard.current) root.current.querySelector<HTMLElement>('.board-aside [data-panel-back]')?.focus();
      return;
    }
    // Only when the focus went with the page, not when somebody is on to something else
    if (document.activeElement !== document.body) return;
    const card = Array.from(root.current.querySelectorAll<HTMLElement>('[data-card]')).find((element) => element.dataset.card === before);
    card?.querySelector<HTMLElement>('[data-card-open]')?.focus({ preventScroll: true });
  }, [selectedId]);

  const close = useCallback(() => setSelection(null), []);
  useBackHandler(selection !== null, close);
  const aside = useRef<HTMLElement>(null);
  // A press on the board, away from the page, puts it away
  useCloseAside(aside, selection !== null, close);
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('[data-owns-escape]')) return;
      // Marked used, so the app's own Escape, which stops a running reply, stands down
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedId, close]);

  const newTaskButton = useRef<HTMLElement | null>(null);
  const openNewTask = useCallback(() => {
    newTaskButton.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    startCreating();
  }, [startCreating]);
  const closeNewTask = useCallback(() => {
    setCreating(false);
    newTaskButton.current?.focus({ preventScroll: true });
  }, []);
  const taskTitles = useMemo(() => Object.fromEntries(rows.map((task) => [task.id, task.title])), [rows]);
  const load = usePanelLoad({ words: PANEL_WORDS.tasks, known: ready, error: ready ? null : error, retry: () => void fetchTasks() });
  const [graph, setGraph] = useState(false);
  const [graphProposal, setGraphProposal] = useState<string | null>(null);
  useEffect(() => { if (graphProposal) setGraphProposal(null); }, [graphProposal]);
  // `v`, or g then g
  useEffect(() => {
    const toggle = () => setGraph((shown) => !shown);
    window.addEventListener(TOGGLE_GRAPH_EVENT, toggle);
    return () => window.removeEventListener(TOGGLE_GRAPH_EVENT, toggle);
  }, []);
  const dagCards = useMemo(() => (graph ? localDagCards(rows, proposals) : []), [graph, rows, proposals]);
  const autoLink = useLocalAutoLink(rows, board.updateTask, filtered || loading || !!error);
  const { updateTask, fetchTasks: refetch } = board;
  const dagActions = useMemo<DagActions>(() => ({
    waitFor: async (id, prerequisite) => {
      const task = rows.find((row) => row.id === id)!;
      const parent = rows.find((row) => row.id === prerequisite)!;
      if ((task.status !== 'backlog' && task.status !== 'todo') || task.run?.status === 'running') {
        throw new Error('Only tasks in Backlog or To do can add prerequisites.');
      }
      await updateTask(id, {
        version: task.version, creationId: task.creationId ?? null,
        prerequisiteIds: [...(task.prerequisiteIds ?? []), prerequisite],
        prerequisiteCreations: [{ id: prerequisite, creationId: parent.creationId ?? null }],
      });
    },
    reassign: async (id, agentId) => {
      const task = await taskRequests.read(id);
      await updateTask(id, { version: task.version, assignee: agentId ? 'agent:' + agentId : null });
    },
    comment: async (id, note) => {
      const task = await taskRequests.read(id);
      await taskRequests.update(id, { version: task.version, feedback: [...(task.feedback ?? []), { at: Date.now(), by: 'operator', note }] });
      await refetch({ silent: true });
    },
  }), [updateTask, refetch, rows]);
  const nothingMatches = ready && !loading && rows.length === 0 && filtered && !creating;
  // The new-task card belongs to the lane it will land in, and stands above the graph when that is shown.
  const newTaskCard = creating ? <NewTaskCard agents={agents} agentId={getRootAgentId(currentSession)} onAdd={addTask} onClose={closeNewTask} /> : null;

  return (
    <div ref={root} className="task-board" data-open={selectedId ? '' : undefined}>
      <KanbanHeader
        source={source}
        filters={filters}
        onFiltersChange={setFilters}
        onCreateTask={openNewTask}
        covered={Boolean(selectedId)}
        creating={creating}
        proposals={proposals}
        proposalError={proposalError}
        proposalsLoading={proposalsLoading}
        onRetryProposals={() => void retryProposals()}
        // Read again, so the count in the top bar goes along
        onApproveProposal={async (id) => {
          await approveProposal(id);
          await Promise.all([fetchTasks({ silent: true }), retryProposals({ silent: true })]);
        }}
        onRejectProposal={async (id) => {
          await rejectProposal(id);
          await retryProposals({ silent: true });
        }}
        taskTitles={taskTitles}
        graph={graph}
        onGraphChange={setGraph}
        autoLink={autoLink.enabled}
        onAutoLinkChange={autoLink.setEnabled}
        highlightProposalId={graphProposal ?? initialProposalId}
      />
      {error && rows.length > 0 && (
        <p role="alert" className="board-note type-small">
          Showing the last available tasks. {error}{' '}
          <WordButton onClick={() => void fetchTasks({ silent: true })}>Retry</WordButton>
        </p>
      )}
      {!ready && <div className="board-state"><PanelLead load={load} /></div>}
      {nothingMatches && (
        <div className="board-state">
          <PanelLead title="No task matches" note="Nothing fits the search or the priority you set." action={<Button size="row" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>} />
        </div>
      )}
      {ready && graph && autoLink.enabled && (autoLink.error || filtered) && (
        <p className="board-note type-small" role="status">
          {autoLink.error ? `Auto-link failed: ${autoLink.error}` : 'Clear filters to resume saving inferred links.'}
        </p>
      )}
      {ready && graph && creating && <div className="board-newtask">{newTaskCard}</div>}
      {ready && graph && <ReadyPanel tasks={rows} onOpen={(id) => { const task = rows.find((row) => row.id === id); if (task) openLinked(task); }} />}
      {ready && graph && <div className="board-scroll"><WorkboardDag loose cards={dagCards} boardName="Nerve" suggested={autoLink.deps} agents={agents.map(({ id, name }) => ({ id, name: name ?? id }))} actions={dagActions} onOpen={(id) => id.startsWith('proposal:') ? setGraphProposal(id.slice(9)) : setSelection({ id, reveal: true })} /></div>}
      {ready && !graph && !nothingMatches && (
        <KanbanBoard
          board={board}
          onOpen={open}
          selectedId={selectedId}
          reveal={selection?.reveal}
          onCreateTask={openNewTask}
          newTask={creating ? { status: newIn, card: newTaskCard } : null}
        />
      )}
      {selectedId && (
        <aside ref={aside} className="board-aside" aria-label={taskTitles[selectedId] ?? 'Task'}>
          <RuleNode className="left-[-0.5px] top-[-0.5px]" />
          <RuleNode className="left-[-0.5px] top-[calc(100%+0.5px)]" />
          <TaskPage
            id={selectedId}
            board={board}
            onClose={close}
            onOpenTask={openLinked}
            onOpenChat={onOpenRun && ((session) => onOpenRun(selectedId, session, filters))}
          />
        </aside>
      )}
      <Toast control={toast} className="board-toast" />
    </div>
  );
}
