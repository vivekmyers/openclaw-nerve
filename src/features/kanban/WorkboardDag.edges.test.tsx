import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkboardDag, edgeLabel, edgeRelation } from './WorkboardDag';
import type { WorkboardCard } from './lib/workboard';

const card = (id: string, extra: Partial<WorkboardCard> = {}) => ({ id, title: 'Task ' + id, status: 'todo', boardId: 'b', updatedAt: 1, parentIds: [], ...extra }) as unknown as WorkboardCard;
const draw = (cards: WorkboardCard[], suggested: { from: string; to: string }[] = []) =>
  render(<WorkboardDag cards={cards} boardName="Nerve" agents={[]} suggested={suggested} />);
const hover = () => {
  const hit = screen.getAllByTestId('workboard-dag-edge-hit')[0];
  fireEvent.mouseEnter(hit);
  return hit;
};

describe('WorkboardDag edge hover', () => {
  it('names a blocks link, in a tooltip and a native title, and clears on leave', () => {
    draw([card('a', { metadata: { links: [{ type: 'blocks', targetCardId: 'b' }] } }), card('b')]);
    const hit = hover();
    expect(screen.getByRole('tooltip').textContent).toBe('Task a blocks Task b');
    expect(hit.querySelector('title')?.textContent).toBe('Task a blocks Task b');
    fireEvent.mouseLeave(hit);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('names a blocked_by link from the other side the same way', () => {
    draw([card('a'), card('b', { metadata: { links: [{ type: 'blocked_by', targetCardId: 'a' }] } })]);
    hover();
    expect(screen.getByRole('tooltip').textContent).toBe('Task a blocks Task b');
  });

  it('names a parent link', () => {
    draw([card('p'), card('c', { metadata: { links: [{ type: 'parent', targetCardId: 'p' }] } })]);
    hover();
    expect(screen.getByRole('tooltip').textContent).toBe('Task p is parent of Task c');
  });

  it('names a guessed link as waits-for', () => {
    draw([card('a'), card('b')], [{ from: 'a', to: 'b' }]);
    hover();
    expect(screen.getByRole('tooltip').textContent).toBe('Task b waits for Task a (guessed)');
  });

  it('falls back to waits-for without a known relation', () => {
    expect(edgeRelation({ from: 'x', to: 'y' }, new Map())).toBeUndefined();
    expect(edgeLabel('X', 'Y', undefined)).toBe('Y waits for X');
  });
});
