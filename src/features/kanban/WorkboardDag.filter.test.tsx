import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkboardDag } from './WorkboardDag';
import { filterDagCards, noDagFilter, UNASSIGNED } from './lib/dagFilter';
import type { WorkboardCard } from './lib/workboard';

function card(id: string, extra: Partial<WorkboardCard> = {}): WorkboardCard {
  return { id, boardId: 'b', title: `Task ${id}`, status: 'todo', priority: 'normal', labels: [], createdAt: 1, updatedAt: 1, ...extra };
}

const cards = [
  card('a', { agentId: 'forge', status: 'done' }),
  card('b', { agentId: 'forge', status: 'todo' }),
  card('c', { agentId: 'nexus', status: 'running' }),
  card('d', { status: 'todo' }),
];
const agents = [{ id: 'forge', name: 'Forge' }, { id: 'nexus', name: 'Nexus' }];

describe('filterDagCards', () => {
  it('passes everything through with no filter', () => {
    expect(filterDagCards(cards, noDagFilter).cards).toBe(cards);
  });
  it('filters by owner, unassigned and status', () => {
    expect(filterDagCards(cards, { ...noDagFilter, owner: 'forge' }).cards.map((c) => c.id)).toEqual(['a', 'b']);
    expect(filterDagCards(cards, { ...noDagFilter, owner: UNASSIGNED }).cards.map((c) => c.id)).toEqual(['d']);
    expect(filterDagCards(cards, { ...noDagFilter, status: 'todo' }).cards.map((c) => c.id)).toEqual(['b', 'd']);
  });
  it('collapses Done and counts it, unless Done is the chosen status', () => {
    expect(filterDagCards(cards, { ...noDagFilter, collapseDone: true })).toMatchObject({ doneHidden: 1 });
    expect(filterDagCards(cards, { ...noDagFilter, collapseDone: true, status: 'done' }).cards.map((c) => c.id)).toEqual(['a']);
  });
});

describe('WorkboardDag filters', () => {
  it('owner and status menus change the rendered graph', () => {
    render(<WorkboardDag loose boardName="Nerve" cards={cards} agents={agents} />);
    expect(screen.getByRole('button', { name: /Task b/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter by owner'), { target: { value: 'nexus' } });
    expect(screen.queryByRole('button', { name: /Task b/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Task c/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'todo' } });
    expect(screen.getByText('No cards match this filter.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('button', { name: /Task b/ })).toBeTruthy();
  });

  it('collapse Done toggle hides and restores Done cards', () => {
    const chain = [card('x', { status: 'done' }), card('y', { parents: ['x'] }), card('z', { parents: ['y'] })];
    render(<WorkboardDag loose boardName="Nerve" cards={chain} agents={agents} />);
    const before = screen.queryAllByRole('button', { name: /Task x/ }).length;
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Done' }));
    expect(screen.getByRole('button', { name: 'Show Done (1)' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: /Task x/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Task y/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show Done (1)' }));
    expect(screen.getByRole('button', { name: 'Collapse Done' })).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: /Task x/ }).length).toBe(before);
  });
});
