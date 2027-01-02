import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { AgentKey, KeyWordButton } from '@/components/ui/AgentKey';
import { Button } from '@/components/ui/button';
import { ChipButton } from '@/components/ui/Chip';
import { ToolButton } from '@/components/ui/ToolButton';
import type { KnownAgent } from '@/features/sessions/useAgents';
import { useChanges } from '@/features/workspace/panel';
import { assigneeValue, canHoldTasks } from './lib/people';
import { reasonWords } from './lib/moves';
import { bestRoleMatch, recommendedAgents } from './lib/recommendedAgents';
import { fetchRoute, type RouteAnswer } from './lib/routeTask';
import type { CreateTaskPayload } from './lib/taskRequests';
import './board.css';

const LONGEST_TITLE = 500;

/** The route model's pick is only preselected at or above this confidence; a coin-flip preset misleads more than it helps. */
export const ROUTE_PRESELECT_CONFIDENCE = 0.5;
/** Confidence assumed when the server names an agent but sends none (an older server). */
const ROUTE_CONFIDENCE_DEFAULT = 1;

interface Draft {
  title: string;
  /** An assignee as a task keeps it, or nothing for nobody. */
  who: string;
  high: boolean;
  /** Screenshots pasted or dropped on the card, attached once the task exists. */
  images: File[];
  /** True once the user chose who does it; until then the best role match follows the title. */
  picked?: boolean;
}

/** Only images, so pasted text still goes into the title. */
function imagesOf(list: FileList | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((file) => file.type.startsWith('image/'));
}

// What was typed stays for the next look, until it was added or cancelled
let kept: Draft | null = null;

interface NewTaskCardProps {
  agents: readonly KnownAgent[];
  /** The agent whose chat is open is picked at first. */
  agentId?: string | null;
  /** Creates the task, then attaches the images. When it fails, the reason is shown here and the words stay. */
  onAdd: (task: Omit<CreateTaskPayload, 'status'>, images?: readonly File[]) => Promise<void>;
  onClose: () => void;
}

/** A new task starts as a card on top of To do: a title, who does it, and whether it is urgent. */
export function NewTaskCard({ agents, onAdd, onClose }: NewTaskCardProps) {
  const changes = useChanges();
  const holders = agents.filter(canHoldTasks);
  const [draft, setDraft] = useState<Draft>(() => kept ?? {
    // Nobody until the words say who fits; the open chat never decides
    title: '', who: '', high: false, images: [],
  });
  const images = useMemo(() => draft.images ?? [], [draft.images]);
  const previews = useMemo(() => images.map((file) => URL.createObjectURL(file)), [images]);
  useEffect(() => () => { previews.forEach((url) => URL.revokeObjectURL(url)); }, [previews]);
  const [showAllAgents, setShowAllAgents] = useState(false);
  // The server's role-based pick for the current words; the local guess stands in until it comes
  const [routed, setRouted] = useState<(RouteAnswer & { title: string }) | null>(null);
  const routedCurrent = routed?.title === draft.title ? routed : undefined;
  const routedAgent = routedCurrent?.agentId ? holders.find((a) => a.id === routedCurrent.agentId) : undefined;
  // The model's runner-up ("top two"), kept only when it is a real holder other than the pick.
  const routedAlternates = (routedCurrent?.alternatives ?? [])
    .map((alt) => holders.find((a) => a.id === alt.agentId))
    .filter((a): a is KnownAgent => !!a && a.id !== routedAgent?.id);
  // What to say on hover for the pick and its runner-up, from the router's own reasons.
  const routedNotes = new Map<string, string>();
  if (routedCurrent?.reason && routedAgent) routedNotes.set(routedAgent.id, `Fits the role: ${routedCurrent.reason}`);
  for (const alt of routedCurrent?.alternatives ?? []) {
    const holder = holders.find((a) => a.id === alt.agentId);
    if (holder && alt.reason) routedNotes.set(holder.id, `Also fits: ${alt.reason}`);
  }
  const suggestedLabel = routedCurrent && routedCurrent.confidence !== undefined ? `Suggested ${Math.round(routedCurrent.confidence * 100)}%` : 'Suggested';
  const local = recommendedAgents(holders, draft.title, draft.who);
  // The pick and its alternative lead the local guesses, so the model's top two are always visible.
  const suggestions = ((): KnownAgent[] => {
    const ordered = [...(routedAgent ? [routedAgent] : []), ...routedAlternates, ...local];
    const seen = new Set<string>();
    const unique = ordered.filter((a) => !seen.has(a.id) && (seen.add(a.id), true));
    return routedAgent || routedAlternates.length ? unique.slice(0, Math.max(3, local.length)) : local;
  })();
  const shownAgents = showAllAgents ? holders : suggestions;
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const open = useRef(true);

  useEffect(() => {
    open.current = true;
    field.current?.focus({ preventScroll: true });
    // The whole card, with its buttons
    card.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return () => { open.current = false; };
  }, []);

  const holderIds = holders.map((a) => a.id).join(',');
  useEffect(() => {
    const title = draft.title.trim();
    if (!title || draft.picked || !holderIds) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const attachments = images.map((file) => ({ name: file.name, mime: file.type }));
      void fetchRoute(title, holderIds.split(','), { attachments, signal: abort.signal }).then((answer) => {
        if (!answer || abort.signal.aborted) return;
        setRouted({ ...answer, title: draft.title });
        if (!answer.agentId) return;
        const sure = (answer.confidence ?? ROUTE_CONFIDENCE_DEFAULT) >= ROUTE_PRESELECT_CONFIDENCE;
        setDraft((now) => {
          if (now.picked || now.title !== draft.title) return now;
          // Below the threshold the pick is shown but not assigned; the assignee stays empty.
          const next = { ...now, who: sure ? assigneeValue(answer.agentId!) : '' };
          if (next.who === now.who) return now;
          kept = next;
          return next;
        });
      });
    }, 500);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [draft.title, draft.picked, holderIds, images]);

  const change = (next: Partial<Draft>) => {
    const changed = { ...draft, ...next };
    if ('who' in next) changed.picked = true;
    else if (!changed.picked && 'title' in next) {
      // Role only: with no fitting role nobody is picked until the server answers
      const match = bestRoleMatch(holders, changed.title);
      changed.who = match ? assigneeValue(match.id) : '';
    }
    kept = changed;
    setDraft(changed);
  };
  const cancel = () => {
    kept = null;
    onClose();
  };
  const add = async () => {
    const title = draft.title.trim();
    if (adding) return;
    if (!title) {
      setFailed('Say what needs doing first.');
      field.current?.focus();
      return;
    }
    // Enter in the field comes here past the button, which is dimmed then
    if (changes['aria-disabled']) {
      setFailed('Not connected, so the task was not added. Your words stay here.');
      return;
    }
    setAdding(true);
    setFailed('');
    try {
      await onAdd({ title, ...(draft.who ? { assignee: draft.who } : {}), ...(draft.high ? { priority: 'high' as const } : {}) }, images);
      kept = null;
      if (open.current) onClose();
    } catch (err) {
      if (!open.current) return;
      setFailed(`The task was not added. ${reasonWords(err)}`);
      setAdding(false);
    }
  };
  const takeImages = (files: File[]) => {
    if (files.length === 0) return false;
    setFailed('');
    change({ images: [...images, ...files] });
    return true;
  };
  const onPaste = (event: ClipboardEvent) => {
    if (takeImages(imagesOf(event.clipboardData?.files))) event.preventDefault();
  };
  const onDrop = (event: DragEvent) => {
    if (takeImages(imagesOf(event.dataTransfer?.files))) event.preventDefault();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault();
      void add();
    }
  };

  return (
    <div ref={card} className="new-task surface-plate" role="group" aria-label="New task" data-owns-escape="" onKeyDown={onKeyDown} onPaste={onPaste} onDragOver={(event) => { if (event.dataTransfer?.types?.includes('Files')) event.preventDefault(); }} onDrop={onDrop}>
      <input
        ref={field}
        className="new-task-title"
        aria-label="What needs doing?"
        placeholder="What needs doing?"
        aria-invalid={failed ? true : undefined}
        aria-describedby={failed ? 'new-task-failed' : undefined}
        maxLength={LONGEST_TITLE}
        autoComplete="off"
        value={draft.title}
        onChange={(event) => { setFailed(''); change({ title: event.target.value }); }}
      />
      {images.length > 0 && (
        <div className="new-task-images" role="group" aria-label="Images for this task">
          {images.map((file, index) => (
            <figure key={previews[index]} className="relative">
              <img src={previews[index]} alt={file.name || 'Pasted image'} className="max-h-[4.8rem] max-w-[9.6rem] rounded-[0.4rem] border border-border" />
              <ToolButton
                icon={X}
                label={`Remove ${file.name || 'image'}`}
                className="absolute -right-[0.5333rem] -top-[0.5333rem]"
                onClick={() => change({ images: images.filter((_, at) => at !== index) })}
              />
            </figure>
          ))}
        </div>
      )}
      {failed && <p id="new-task-failed" role="alert" className="type-small text-red-text">{failed}</p>}
      <div className="new-task-bar">
        <div role="group" aria-label="Who does it" className="flex flex-wrap gap-[0.2667rem]">
          <span className="type-small text-muted-foreground self-center">{showAllAgents ? 'All agents' : draft.title.trim() ? suggestedLabel : 'Assign to'}</span>
          {shownAgents.map((agent) => {
            const value = assigneeValue(agent.id);
            return <ChipButton key={agent.id} picked={draft.who === value} title={routedNotes.get(agent.id)} onClick={() => change({ who: draft.who === value ? '' : value })}><AgentKey name={agent.name} letters={agent.letters} agentId={agent.id} size={22} decorative />{agent.name}</ChipButton>;
          })}
          {holders.length > suggestions.length && <KeyWordButton picked={showAllAgents} aria-expanded={showAllAgents} onClick={() => setShowAllAgents(!showAllAgents)}>{showAllAgents ? 'Fewer agents' : 'All agents'}</KeyWordButton>}
          <KeyWordButton picked={draft.who === 'operator'} onClick={() => change({ who: draft.who === 'operator' ? '' : 'operator' })}>You</KeyWordButton>
        </div>
        <ChipButton picked={draft.high} aria-label="High priority" onClick={() => change({ high: !draft.high })}>High</ChipButton>
        <span className="ms-auto flex items-center gap-[0.5333rem]">
          <ToolButton label="Cancel" word onClick={cancel} />
          <Button {...changes} variant="main" size="row" keycap="↵" busy={adding} onClick={() => void add()}>Add</Button>
        </span>
      </div>
    </div>
  );
}
