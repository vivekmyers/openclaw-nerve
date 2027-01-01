import { describe, expect, it, vi } from 'vitest';
import { parsePlanAnswer, planNewTask } from './task-plan.js';

const base = { status: 'todo', priority: 'normal', createdBy: 'operator', feedback: [], labels: [], version: 1, updatedAt: 1 } as never as Record<string, unknown>;
const mk = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ ...base, id, title, ...extra }) as never;

describe('parsePlanAnswer', () => {
  it('keeps only known ids and needs 2+ split parts', () => {
    expect(parsePlanAnswer('DEPS: a, zz, #b\nSPLIT: only one\nWHY: x', ['a', 'b'])).toEqual({ deps: ['a', 'b'], split: [], why: 'x' });
    expect(parsePlanAnswer('DEPS: none\nSPLIT: 1. upload | 2. paste\nWHY: two', ['a']).split).toEqual(['upload', 'paste']);
    expect(parsePlanAnswer('nonsense', ['a'])).toBeNull();
  });
});

describe('planNewTask', () => {
  it('links deps, chains subtasks, and makes the card run last', async () => {
    const tasks = new Map<string, any>([['p', mk('p', 'prep')], ['n', mk('n', 'new')]]);
    let next = 0;
    const store = {
      getTask: async (id: string) => tasks.get(id),
      createTask: vi.fn(async (input: any) => { const t = mk('s' + next++, input.title, input); tasks.set(t.id, t); return t; }),
      updateTask: vi.fn(async (id: string, _v: number, patch: any) => { const t = { ...tasks.get(id), ...patch }; tasks.set(id, t); return t; }),
    };
    const rpc = vi.fn(async () => ({ result: { payloads: [{ text: 'DEPS: p\nSPLIT: 1. upload part | 2) paste part\nWHY: w' }] } }));
    const plan = await planNewTask(store as never, tasks.get('n'), [...tasks.values()], { rpc: rpc as never }); expect(plan?.split).toEqual(['upload part', 'paste part']);
    expect(store.createTask.mock.calls.map((c: any) => c[0].prerequisiteIds)).toEqual([['p'], ['s0']]);
    expect(tasks.get('n').prerequisiteIds).toEqual(['p', 's1']);
  });
});
