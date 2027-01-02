import { describe, expect, it } from 'vitest';
import { automaticEvidence, deliveryMetrics, triageProposals } from './kanban-review.js';
import type { KanbanProposal, KanbanTask } from './kanban-store.js';

function lookup(overrides: Partial<KanbanTask> = {}): KanbanTask {
  return {
    id: 'lookup', title: 'Check Kanban task status: release-2',
    description: 'Reply exactly: Verified Kanban task release-2: <status>',
    createdBy: 'operator', createdAt: 5, updatedAt: 10, version: 3, columnOrder: 0,
    priority: 'normal', status: 'review', assignee: 'agent:worker', labels: ['read-only'], feedback: [],
    run: { sessionKey: 'session', startedAt: 6, endedAt: 10, status: 'done', phase: 'executing' },
    result: 'Verified Kanban task release-2: done', resultAt: 10,
    ...overrides,
  };
}

const target = lookup({ id: 'release-2', title: 'Prepare release', createdAt: 1, status: 'done' });

describe('automaticEvidence', () => {
  it('checks a specific current board fact, not a plausible report', () => {
    expect(automaticEvidence(lookup(), [target])).toContain('release-2');
    expect(automaticEvidence(lookup({ description: undefined, result: 'Verified Kanban task release-2: in-progress' }),
      [{ ...target, status: 'in-progress' }])).toContain('in-progress');
    expect(automaticEvidence(lookup(), [])).toBeUndefined();
    expect(automaticEvidence(lookup(), [{ ...target, status: 'review' }])).toBeUndefined();
    expect(automaticEvidence(lookup(), [target, { ...target, status: 'todo' }])).toBeUndefined();
    expect(automaticEvidence(lookup(), [{ ...target, createdAt: 9 }])).toBeUndefined();
    expect(automaticEvidence(lookup({ id: target.id }), [target])).toBeUndefined();
  });

  it.each([
    ['Report', 'priority', 'normal'],
    ['Verify', 'assignee', 'agent:worker'],
    ['Check', 'status', 'done'],
    ['Check', 'unresolved prerequisites', '1'],
  ])('matches %s %s with the actual board value', (verb, field, value) => {
    const request = lookup({
      title: `${verb} Kanban task ${field}: release-2`,
      description: `Reply exactly: Verified Kanban task release-2: ${field}=<value>`,
      result: `Verified Kanban task release-2: ${field}=${value}`,
    });
    const board = [
      { ...target, prerequisiteIds: ['other', 'complete'] },
      lookup({ id: 'other' }), lookup({ id: 'complete', status: 'done' }),
    ];
    expect(automaticEvidence(request, board)).toContain(`${field}=${value}`);
    expect(automaticEvidence({ ...request, result: request.result + '0' }, board)).toBeUndefined();
  });

  it('never counts a missing or ambiguous prerequisite as settled', () => {
    const request = lookup({
      title: 'Check Kanban task unresolved prerequisites: release-2',
      description: undefined, result: 'Verified Kanban task release-2: unresolved prerequisites=0',
    });
    const dependent = { ...target, prerequisiteIds: ['other'] };
    const other = lookup({ id: 'other', status: 'done' });
    expect(automaticEvidence(request, [dependent])).toBeUndefined();
    expect(automaticEvidence(request, [dependent, other, other])).toBeUndefined();
  });

  it.each<Partial<KanbanTask>>([
    { title: 'Run tests; Check Kanban task status: release-2' },
    { title: 'Check Kanban task status: release-2 and deploy' },
    { description: 'Also email the report' },
    { description: 'Reply exactly: Verified Kanban task other: <status>' },
    { result: 'Verified Kanban task release-2: done\nWaiting for approval' },
    { result: 'Verified Kanban task release-20: done' },
    { result: 'Verified: 5 tests passed' },
    { labels: ['read-only', 'unpaid'] }, { labels: ['manual'] }, { labels: ['hold'] },
    { createdBy: 'agent:worker' }, { priority: 'critical' }, { status: 'todo' },
    { feedback: [{ at: 6, by: 'operator', note: 'Stop' }] },
    { run: { sessionKey: 'a', startedAt: 6, status: 'running' } },
    { run: { sessionKey: 'a', startedAt: 6, status: 'done', resultUnavailable: true } },
    { resultAt: 4 },
  ])('leaves extra scope, gates and unsupported evidence in review: %j', overrides => {
    expect(automaticEvidence(lookup(overrides), [target])).toBeUndefined();
  });
});

describe('deliveryMetrics', () => {
  it('counts tasks once across retries and keeps failed, rejected and unverified work in the denominator', () => {
    const automatic = { method: 'automatic', verifiedAt: 11, withoutCorrection: true } as const;
    const manual = { ...automatic, method: 'operator' } as const;
    expect(deliveryMetrics([
      lookup({ status: 'done', delivery: automatic }),
      lookup({ id: 'manual', status: 'done', delivery: manual }),
      lookup({ id: 'corrected', status: 'done', delivery: { ...manual, withoutCorrection: false } }),
      lookup({ id: 'retried', status: 'done', delivery: { ...automatic, withoutCorrection: false } }),
      lookup({ id: 'legacy', status: 'done' }),
      lookup({ id: 'reopened', delivery: automatic }),
      lookup({ id: 'failed', run: { status: 'error', sessionKey: 'failed', startedAt: 2 } }),
      lookup({ id: 'rejected', status: 'todo', run: undefined, outcomeHistory: [
        { at: 1, kind: 'failure' }, { at: 2, kind: 'partial' },
      ] }),
    ])).toMatchObject({ started: 8, verified: 4, manual: 2, corrected: 2, autonomous: 1, autonomousRate: 1 / 8 });
  });

  it('does not mistake a reservation or failed launch for work started', () => {
    expect(deliveryMetrics([
      lookup({ status: 'todo', run: undefined }),
      lookup({ run: { status: 'running', phase: 'queued', sessionKey: 'queued', startedAt: 2 } }),
      lookup({ run: { status: 'error', sessionKey: 'kanban-not-started:lookup:2', startedAt: 2 } }),
    ])).toMatchObject({ started: 0, verified: 0, autonomousRate: null });
  });
});

function proposal(id: string, title: string, overrides: Partial<KanbanProposal> = {}): KanbanProposal {
  return {
    id, type: 'create', payload: { title }, proposedBy: 'agent:worker', proposedAt: 1,
    status: 'pending', version: 1, ...overrides,
  };
}

it('prioritizes decisions and flags open and pending duplicates without resolving anything', () => {
  const approved = proposal('approved', 'Inspect logs', { status: 'approved' });
  const rejected = proposal('rejected', 'Inspect logs', { status: 'rejected' });
  const proposals = [
    proposal('duplicate', 'PREPARE release!'),
    proposal('repeat', 'Inspect logs', { proposedAt: 2 }),
    proposal('first', 'Inspect logs'),
    proposal('paid', 'Inspect billing', { payload: { title: 'Inspect billing', description: 'Pay the invoice' } }),
    proposal('change', 'Edit status', { type: 'update', payload: { id: target.id, status: 'done' } }),
    approved, rejected,
  ];
  const before = structuredClone(proposals);
  const result = triageProposals(proposals, [{ ...target, status: 'review' }]);
  expect(result.map(p => [p.id, p.triage?.kind])).toEqual([
    ['paid', 'decision'], ['change', 'decision'], ['first', 'ready'], ['duplicate', 'duplicate'],
    ['repeat', 'duplicate'], ['approved', undefined], ['rejected', undefined],
  ]);
  expect(result[3].triage?.reason).toContain(target.id);
  expect(result[4].triage?.reason).toContain('first');
  expect(result.slice(0, 5).every(p => p.status === 'pending')).toBe(true);
  expect(result.slice(5)).toEqual([approved, rejected]);
  expect(proposals).toEqual(before);
});
