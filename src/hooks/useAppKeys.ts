/**
 * The app's own keys outside the Desk: new task, new agent, search, going to Tasks or Chat, the
 * graph of the task board and the keys window. They are entries for `useKeyboardShortcuts`, so
 * one listener keeps every key of the app.
 *
 * Letter keys rest while somebody types (a field, a text area, anything editable), while a window
 * or a menu is open, and on the Desk, whose own letter keys (`c`, `n`, `v`, `/`, `?`, `g t`) mean
 * other things there. They also wait for the page: a focused control that takes a key keeps it.
 * The chords (⇧⌘K, ⇧⌘O) work while typing too; neither is one the browser or macOS keeps.
 */

import { useState } from 'react';
import { hasBlockingOverlay, isTypingTarget } from '@/features/attention/useBoardKeys';
import type { ShortcutConfig } from './useKeyboardShortcuts';

/** How long `g` waits for its second key. */
export const G_WINDOW_MS = 1500;

/** Sent on window: the task board on screen shows its graph, or its lanes again. */
export const TOGGLE_GRAPH_EVENT = 'nerve:toggle-graph';

/** The hints the app shows on buttons and in the command palette. */
export const APP_KEY_HINTS = {
  newTask: '⇧⌘K',
  newAgent: '⇧⌘O',
  newThread: '⇧⌘L',
  goTasks: 'G T',
  goChat: 'G C',
  graph: 'V',
  search: '/',
} as const;

/** `then` marks a sequence (g then t); other key pairs are alternatives. */
export const APP_SHORTCUTS: Array<{ keys: string[]; label: string; then?: boolean }> = [
  { keys: ['c', '⇧⌘K'], label: 'New task' },
  { keys: ['n', '⇧⌘O'], label: 'New agent or chat' },
  { keys: ['t', '⇧⌘L'], label: 'In Chat: a new thread with this agent' },
  { keys: ['/'], label: 'Search: the tasks on Tasks, the messages in Chat' },
  { keys: ['g', 't'], label: 'Go to Tasks', then: true },
  { keys: ['g', 'c'], label: 'Go to Chat', then: true },
  { keys: ['g', 'd'], label: 'Go to the Desk', then: true },
  { keys: ['i'], label: 'In Chat: write in the message box' },
  { keys: ['v'], label: 'On Tasks: the graph, or the lanes again. Also g then g' },
  { keys: ['Esc'], label: 'Close the task page, the new task or the panel' },
  { keys: ['⌘↵'], label: 'In the note of a task to review: Send back' },
  { keys: ['⌘ K'], label: 'Commands' },
  { keys: ['?'], label: 'Open or close this window' },
];

export type AppView = 'attention' | 'chat' | 'kanban';

export interface AppKeyHandlers {
  newTask: () => void;
  newAgent: () => void;
  /** A fresh thread in the chat on screen (the reset, with its confirm). */
  newThread?: () => void;
  search: () => void;
  goTasks: () => void;
  goChat: () => void;
  /** The Desk (attention view). */
  goDesk?: () => void;
  /** Put the caret in the chat's message box. */
  focusComposer?: () => void;
  toggleGraph: () => void;
  toggleHelp: () => void;
}

export interface AppKeyContext {
  view: AppView;
  /** Tasks can be shown. */
  tasks: boolean;
  /** A new agent can be made. */
  agents: boolean;
}

/** The key went to no field and to no window or menu, and is not a held one. */
function free(event: KeyboardEvent): boolean {
  if (event.repeat || event.isComposing) return false;
  const target = event.target instanceof Element ? event.target : null;
  if (isTypingTarget(target) || isTypingTarget(typeof document === 'undefined' ? null : document.activeElement)) return false;
  return !hasBlockingOverlay();
}

/** When `g` was pressed: for a moment after it, the next key is its second. */
class GSequence {
  private at = 0;
  start() { this.at = Date.now(); }
  end() { this.at = 0; }
  waits() { return this.at > 0 && Date.now() - this.at < G_WINDOW_MS; }
}

export function useAppKeys(handlers: AppKeyHandlers, context: AppKeyContext): ShortcutConfig[] {
  const [g] = useState(() => new GSequence());
  const { view, tasks, agents } = context;
  if (view === 'attention') return chords(handlers, context);

  const pending = () => g.waits();
  const letter = (key: string, handler: () => void, when: () => boolean = () => true, shift = false): ShortcutConfig => ({
    key,
    shift,
    yieldToSurfaces: true,
    when: (event) => free(event) && when(),
    handler: () => {
      g.end();
      handler();
    },
  });
  const then = (key: string, handler: () => void) => letter(key, handler, pending);

  return [
    // The second key of g comes first, so `g c` is not `c`
    ...(tasks ? [then('t', handlers.goTasks)] : []),
    then('c', handlers.goChat),
    ...(handlers.goDesk ? [then('d', handlers.goDesk)] : []),
    ...(view === 'kanban' ? [then('g', handlers.toggleGraph)] : []),
    {
      key: 'g',
      yieldToSurfaces: true,
      when: free,
      handler: () => g.start(),
    },
    ...(tasks ? [letter('c', handlers.newTask)] : []),
    ...(agents ? [letter('n', handlers.newAgent)] : []),
    // After `then('t')`, so `g t` still goes to Tasks
    ...(view === 'chat' && handlers.newThread ? [letter('t', handlers.newThread, () => !pending())] : []),
    ...(view === 'chat' && handlers.focusComposer ? [letter('i', handlers.focusComposer, () => !pending())] : []),
    letter('/', handlers.search),
    ...(view === 'kanban' ? [letter('v', handlers.toggleGraph)] : []),
    letter('?', handlers.toggleHelp, undefined, true),
    // `?` without Shift, on layouts that have it so
    letter('?', handlers.toggleHelp),
    ...chords(handlers, context),
  ];
}

function chords(handlers: AppKeyHandlers, { tasks, agents, view }: AppKeyContext): ShortcutConfig[] {
  const open = (event: KeyboardEvent) => !event.repeat && !hasBlockingOverlay();
  return [
    ...(tasks ? [{ key: 'k', meta: true, shift: true, when: open, handler: handlers.newTask }] : []),
    ...(agents ? [{ key: 'o', meta: true, shift: true, when: open, handler: handlers.newAgent }] : []),
    ...(view === 'chat' && handlers.newThread ? [{ key: 'l', meta: true, shift: true, when: open, handler: handlers.newThread }] : []),
  ];
}
