/** The app's keys: each one does its thing, none of them while typing, on the Desk or under a window. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { G_WINDOW_MS, useAppKeys, type AppKeyContext, type AppKeyHandlers, type AppView } from './useAppKeys';

function setup(view: AppView = 'kanban', context: Partial<AppKeyContext> = {}) {
  const handlers: { [K in keyof AppKeyHandlers]: ReturnType<typeof vi.fn> } = {
    newTask: vi.fn(), newAgent: vi.fn(), search: vi.fn(), goTasks: vi.fn(), goChat: vi.fn(), toggleGraph: vi.fn(), toggleHelp: vi.fn(), newThread: vi.fn(), goDesk: vi.fn(), focusComposer: vi.fn(),
  };
  const hook = renderHook(({ view }) => useKeyboardShortcuts(useAppKeys(handlers, { view, tasks: true, agents: true, ...context })), { initialProps: { view } });
  return { handlers, hook };
}

function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function calls(handlers: Record<string, ReturnType<typeof vi.fn>>) {
  return Object.fromEntries(Object.entries(handlers).map(([name, fn]) => [name, fn.mock.calls.length]).filter(([, n]) => n));
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('useAppKeys', () => {
  it.each([
    ['c', {}, 'newTask'],
    ['K', { metaKey: true, shiftKey: true }, 'newTask'],
    ['K', { ctrlKey: true, shiftKey: true }, 'newTask'],
    ['n', {}, 'newAgent'],
    ['O', { metaKey: true, shiftKey: true }, 'newAgent'],
    ['/', {}, 'search'],
    ['v', {}, 'toggleGraph'],
    ['?', { shiftKey: true }, 'toggleHelp'],
  ] as const)('%s %o fires %s, and only it', (key, init, action) => {
    const { handlers } = setup();
    const event = press(key, init);
    expect(calls(handlers)).toEqual({ [action]: 1 });
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['t', 'goTasks'],
    ['c', 'goChat'],
    ['d', 'goDesk'],
    ['g', 'toggleGraph'],
  ] as const)('g then %s fires %s', (second, action) => {
    const { handlers } = setup();
    press('g');
    press(second);
    expect(calls(handlers)).toEqual({ [action]: 1 });
  });

  it('t and ⇧⌘L start a new thread in Chat only; g t still goes to Tasks', () => {
    const chat = setup('chat');
    press('t');
    press('L', { metaKey: true, shiftKey: true });
    expect(calls(chat.handlers)).toEqual({ newThread: 2 });
    press('g'); press('t');
    expect(calls(chat.handlers)).toEqual({ newThread: 2, goTasks: 1 });
    chat.hook.unmount();
    const board = setup('kanban');
    press('t');
    press('L', { metaKey: true, shiftKey: true });
    expect(calls(board.handlers)).toEqual({});
  });

  it('i writes in the message box in Chat only', () => {
    const chat = setup('chat');
    press('i');
    expect(calls(chat.handlers)).toEqual({ focusComposer: 1 });
    chat.hook.unmount();
    const board = setup('kanban');
    press('i');
    expect(calls(board.handlers)).toEqual({});
  });

  it('g waits only so long for its second key', () => {
    vi.useFakeTimers();
    const { handlers } = setup('chat');
    press('g');
    vi.advanceTimersByTime(G_WINDOW_MS + 1);
    press('t');
    expect(handlers.goTasks).not.toHaveBeenCalled();
  });

  it('search also works in Chat; the graph keys only on Tasks', () => {
    const { handlers } = setup('chat');
    press('/');
    press('v');
    press('g');
    press('g');
    expect(calls(handlers)).toEqual({ search: 1 });
  });

  it.each([
    ['an input', () => Object.assign(document.createElement('input'), { type: 'text' })],
    ['a search field', () => Object.assign(document.createElement('input'), { type: 'search' })],
    ['a textarea', () => document.createElement('textarea')],
    ['a contenteditable', () => {
      const box = document.createElement('div');
      box.setAttribute('contenteditable', 'true');
      const inner = document.createElement('span');
      box.appendChild(inner);
      return inner;
    }],
  ])('no letter key fires while typing in %s; the chords still do', (_name, make) => {
    const { handlers } = setup();
    const field = make();
    document.body.appendChild(field.closest('[contenteditable]') ?? field);
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.focus();
    for (const key of ['c', 'n', '/', 'v', '?', 'g', 't', 'g', 'c', 'g', 'g']) {
      const event = press(key, key === '?' ? { shiftKey: true } : {}, field);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(calls(handlers)).toEqual({});
    press('K', { metaKey: true, shiftKey: true }, field);
    press('O', { metaKey: true, shiftKey: true }, field);
    expect(calls(handlers)).toEqual({ newTask: 1, newAgent: 1 });
  });

  it('leaves the Desk its own letters: there only the chords work', () => {
    const { handlers } = setup('attention');
    for (const key of ['c', 'n', '/', 'v', 'g', 't']) press(key);
    press('?', { shiftKey: true });
    expect(calls(handlers)).toEqual({});
    press('K', { metaKey: true, shiftKey: true });
    expect(calls(handlers)).toEqual({ newTask: 1 });
  });

  it('rests while a window is open over the page', () => {
    const { handlers } = setup();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    for (const key of ['c', 'n', '/', 'v']) press(key);
    press('K', { metaKey: true, shiftKey: true });
    expect(calls(handlers)).toEqual({});
  });

  it('lets a focused control that takes the key keep it', () => {
    const { handlers } = setup();
    const list = document.createElement('div');
    list.tabIndex = 0;
    list.addEventListener('keydown', (event) => event.preventDefault());
    document.body.appendChild(list);
    press('c', {}, list);
    expect(handlers.newTask).not.toHaveBeenCalled();
  });

  it('keeps off the browser and macOS keys: ⌘N, ⌘T, ⌘W, ⌘K-less letters with ⌘', () => {
    const { handlers } = setup();
    for (const key of ['n', 't', 'w', 'c', 'o']) {
      const event = press(key, { metaKey: true });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(calls(handlers)).toEqual({});
  });

  it('skips New task and New agent when they cannot be made', () => {
    const { handlers } = setup('chat', { tasks: false, agents: false });
    press('c');
    press('n');
    press('K', { metaKey: true, shiftKey: true });
    press('O', { metaKey: true, shiftKey: true });
    press('g');
    press('t');
    expect(calls(handlers)).toEqual({});
  });
});
