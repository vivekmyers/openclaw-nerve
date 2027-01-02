import type { KanbanProposal } from '../hooks/useProposals';
import { describe, expect, it } from 'vitest';
import type { KanbanTask } from '../types';
import { localDagCards } from './localDag';
import { inferDeps } from './workboardDeps';
import { dagEdges } from './workboardDag';

const task = (id: string, status: string, prerequisiteIds?: string[]) => ({
  id, title: id, status, priority: 'normal', createdBy: 'operator', createdAt: 1, updatedAt: 1, version: 1,
  labels: [], columnOrder: 0, feedback: [], prerequisiteIds, assignee: 'agent:forge',
}) as unknown as KanbanTask;

describe('localDagCards', () => {
  it('resolves stable slug ids after renames, using full descriptions when present', () => {
    const cards = localDagCards([
      { ...task('api-fix', 'todo'), title: 'Renamed task' },
      { ...task('api-fix-2', 'todo'), title: 'Another renamed task' },
      { ...task('docs', 'todo'), descriptionPreview: 'Details', description: 'Details: depends on #api-fix.' },
      { ...task('release', 'todo'), summary: true, descriptionPreview: 'Blocked by api-fix-2.' },
    ]);
    expect(inferDeps(cards)).toEqual([
      { from: 'api-fix', to: 'docs', reason: 'mention' },
      { from: 'api-fix-2', to: 'release', reason: 'mention' },
    ]);
  });

  it('resolves only unique, sufficiently long slug prefixes after dependency phrases', () => {
    const cards = localDagCards([
      task('build-release-notes', 'todo'), task('build-release-bundle', 'todo'),
      { ...task('publish', 'todo'), description: 'After #build-release. Before build-release-bu. See build-release-notes.' },
      { ...task('tag', 'todo'), description: 'Needs #publ.' },
    ]);
    expect(inferDeps(cards)).toEqual([{ from: 'publish', to: 'build-release-bundle', reason: 'mention' }]);
  });

  it('turns prerequisites into upstream edges and maps local statuses', () => {
    const cards = localDagCards([task('a', 'done'), task('b', 'in-progress', ['a']), task('c', 'todo', ['b', 'missing'])]);
    expect(cards.map((card) => card.status)).toEqual(['done', 'running', 'todo']);
    expect(cards[1].agentId).toBe('forge');
    expect(dagEdges(cards)).toEqual([{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }]);
  });
});

import { layoutDag } from './workboardDag';

describe('loose graph', () => {
  it('shows open cards without links, after the linked ones, and leaves out done ones', () => {
    const cards = localDagCards([task('a', 'todo'), task('b', 'todo', ['a']), task('c', 'review'), task('d', 'done'), task('e', 'in-progress')]);
    const layout = layoutDag(cards, undefined, [], { loose: true });
    expect(layout.nodes.map((node) => node.card.id)).toEqual(['a', 'b', 'e', 'c']);
    expect(layout.unlinked.map((card) => card.id)).toEqual(['d']);
    const boxes = layout.nodes.map((n) => [n.x, n.y].join());
    expect(new Set(boxes).size).toBe(boxes.length);
    expect(layoutDag(cards).nodes).toHaveLength(2);
  });
});

const proposal: KanbanProposal = {
  id: 'p', sourceTaskId: 'r', type: 'create', payload: { title: 'Verify rollout' },
  proposedAt: 10, proposedBy: 'agent:ada', status: 'pending', version: 1,
};

it('draws a pending proposal downstream even when the originating task is done', () => {
  const cards = localDagCards([task('r', 'done')], [proposal]);
  expect(cards[1]).toMatchObject({ proposalId: 'p', title: 'Verify rollout' });
  expect(dagEdges(cards)).toEqual([{ from: 'r', to: 'proposal:p' }]);
  expect(layoutDag(cards, undefined, [], { loose: true }).nodes).toHaveLength(2);
});

it('does not invent nodes for resolved or originless proposals', () => {
  expect(localDagCards([task('r', 'todo')], [{ ...proposal, status: 'approved' }, { ...proposal, sourceTaskId: undefined }])).toHaveLength(1);
});
