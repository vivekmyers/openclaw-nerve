import { describe, it, expect } from 'vitest';
import {
  classifyTaskOutcome, DEFAULT_OUTCOME_HANDLING, DELEGATED_REASON, hasDeliveryEvidence,
  NOT_DEPLOYED_REASON, outcomeStats, pickReassignment, resolveOutcomeHandling, safeToRetry,
} from './kanban-outcome.js';

describe('classifyTaskOutcome', () => {
  it('does not call a parent whose subtasks are still running a success (Pangram refill card)', () => {
    const result = 'Both Pangram subtasks have active runs. I left the parent card open and did not submit a second payment or make overlapping changes. The parent should close only after the refill is confirmed and auto-refill is verified.';
    const got = classifyTaskOutcome({ result });
    expect(got.kind).toBe('partial');
    expect(got.reason.startsWith('handed off to subtasks')).toBe(true);
  });

  it('still calls a plain finished summary a success', () => {
    expect(classifyTaskOutcome({ result: 'Fixed the refill job and verified a top-up went through. The subtask card is closed.' }).kind).toBe('success');
  });

  it('classifies delivered work as success', () => {
    expect(classifyTaskOutcome({ result: 'I added the button and verified the build.' }).kind).toBe('success');
  });
  it('classifies a stored placeholder as no-result', () => {
    expect(classifyTaskOutcome({ result: 'Completed (no result text)' }).kind).toBe('no-result');
    expect(classifyTaskOutcome({ result: '' }).kind).toBe('no-result');
    expect(classifyTaskOutcome({ resultUnavailable: true }).kind).toBe('no-result');
  });
  it('classifies no-action answers as refusal', () => {
    for (const result of [
      'Paperclip Desktop is already set to auto-connect. I made no changes.',
      "I didn't write anything new: the Start button was already built.",
      "Auto-link isn't broken. It had nothing it was allowed to write.",
      'I stopped without doing anything: the subtasks have not run yet.',
      'The $59 DeepSeek top-up is still blocked. I retried the billing page on Voxel, but it remained inaccessible. I didn\u2019t submit a payment or verify a new balance.\n\nOnce you complete DeepSeek\u2019s hCaptcha and have a signed-in billing session, I can resume the $59 top-up.',
    ]) expect(classifyTaskOutcome({ result }).kind).toBe('refusal');
  });
  it('classifies attempted-but-incomplete work as failure', () => {
    for (const result of [
      "I couldn't confirm the work was finished.",
      "I still haven't added the $59.",
      "I didn't fix it yet. The slowness comes from the gateway.",
      'Nine conflicts, so I stopped before building or deploying.',
      'Still hanging — no fix has landed.',
    ]) expect(classifyTaskOutcome({ result }).kind).toBe('failure');
  });
  it('classifies partially delivered work as partial', () => {
    expect(classifyTaskOutcome({ result: 'Installed on two Macs. The three portals weren’t synced.' }).kind).toBe('partial');
    expect(classifyTaskOutcome({ result: 'Board-steward pass complete (partial). Summary follows.' }).kind).toBe('partial');
  });
  it.each([
    'The probe turn is running. Let me await its result.',
    "I'll wait for the watch window to complete.",
    'Done. I am still checking the logs.',
    'Running the probe. Will report back.',
    'Waiting for the worker to finish.',
  ])('does not mistake progress for delivery: %s', result => {
    expect(classifyTaskOutcome({ result }).kind).toBe('partial');
    expect(hasDeliveryEvidence(result)).toBe(false);
  });

  it.each([
    'Model switched to provider/model.',
    'Switched model to provider/model.',
    'Model set to provider/model.',
    'New session started · model: provider/model',
    'Done.',
    'I completed the task successfully.',
    'Looks great to me.',
    'Tests passed.',
    'Verified.',
    'Kanban task foo: done',
    'Verified Kanban task foo: unknown',
  ])('leaves unsupported claims and model notices unverified: %s', result => {
    expect(classifyTaskOutcome({ result }).kind).toBe('no-result');
    expect(hasDeliveryEvidence(result)).toBe(false);
  });

  it.each([
    'Billing error: credit balance is too low.',
    'Payment required.',
    'HTTP 401: Unauthorized',
    'Authentication failed.',
    'I need your approval to proceed.',
    'Waiting on the operator to confirm the change.',
    'Please sign in to complete the payment.',
    'Requires human intervention.',
    'I did not submit a payment.',
  ])('honors gates anywhere in a seemingly successful report: %s', gate => {
    const result = 'Done. 12 tests passed. ' + 'log entry. '.repeat(60) + gate;
    expect(classifyTaskOutcome({ result }).kind).toBe('refusal');
    expect(hasDeliveryEvidence(result)).toBe(false);
  });

  it.each([
    'Done. The graph work was already built in a prior pass; all five follow-ups are queued.',
    'Done. 12 tests passed. The child tasks are still running.',
    'Done. I left the parent open until verification.',
    'Done. I handed off to the specialist.',
    'Done. Created two subtasks to finish the deployment.',
  ])('keeps unfinished handoffs out of delivery: %s', result => {
    expect(classifyTaskOutcome({ result })).toMatchObject({ kind: 'partial', reason: DELEGATED_REASON });
    expect(hasDeliveryEvidence(result)).toBe(false);
  });

  it('distinguishes a checked no-op from a bare claim', () => {
    expect(hasDeliveryEvidence('Already configured. No changes needed.')).toBe(false);
    const result = 'Verified auto-connect is already enabled. No changes needed.';
    expect(classifyTaskOutcome({ result })).toMatchObject({ kind: 'success', reason: expect.stringContaining('existing state') });
    expect(hasDeliveryEvidence(result)).toBe(true);
    expect(hasDeliveryEvidence(result + ' Still needs a manual check.')).toBe(false);
  });

  it.each([
    'Implemented input validation in server/lib/tasks.ts. Verified: 12 tests passed.',
    'Wrote the report to reports/findings.md.',
    'Verified Kanban task foo: done',
    'Verified Kanban task foo: status=in-progress',
    'Verified Kanban task foo: priority=low',
    'Verified Kanban task foo: assignee=agent:worker',
    'Verified Kanban task foo: unresolved prerequisites=2',
    'Checked the gateway logs and found 0 errors.',
    '8/8 checks passed.',
  ])('recognizes a concrete result for review: %s', result => {
    expect(hasDeliveryEvidence(result)).toBe(true);
  });

  it('rejects failed checks alongside delivery claims', () => {
    expect(hasDeliveryEvidence('Updated the parser. 11/12 tests passed.')).toBe(false);
    expect(hasDeliveryEvidence('Implemented the parser in src/input.ts. Tests failed.')).toBe(false);
    expect(hasDeliveryEvidence('Verified: 12 tests passed. The change was not deployed.')).toBe(false);
  });
  it.each([
    'Commit d3d51290 (feat/workboard-integration) adds suggested-vs-final recording, few-shot overrides, and /api/kanban/route/stats, with 455 tests passing. The running Nerve serves server-dist, so this needs a build + coordinated restart to go live.',
    'Implemented the feature in server/lib/route.ts. 12/12 tests passed. Staged only; separate authorization required for live rollout.',
    'Patched the helper and verified it offline. No rollout; separate authorization required.',
    'Fixed the bug and verified 8/8 checks passed. The fix is staged but not deployed yet.',
    'Implemented and verified the change; deployment pending a gateway restart.',
    'Built the feature and all tests pass. It goes live after the next coordinated restart.',
    'The disk patch is applied at the next normal startup.',
    'The change takes effect once the server restarts.',
    'Verified: 12 tests passed. The change was not deployed.',
  ])('classifies an undeployed implementation as partial, never success: %s', result => {
    expect(classifyTaskOutcome({ result })).toMatchObject({ kind: 'partial', reason: NOT_DEPLOYED_REASON });
    expect(hasDeliveryEvidence(result)).toBe(false);
  });
  it.each([
    ['Deployed the fix to the running server; 12 checks passed.', 'success'],
    ['Restarted the gateway and 12 checks passed.', 'success'],
    ['Implemented input validation in server/lib/tasks.ts. Verified: 12 tests passed.', 'success'],
    ['Fixed the refill job and verified a top-up went through. The subtask card is closed.', 'success'],
    ['Done. Created two subtasks to finish the deployment.', 'partial'],
    ['Unable to deploy the build because the billing page was inaccessible.', 'refusal'],
  ])('keeps live work live and gates labeled as gates: %s', (result, expected) => {
    const got = classifyTaskOutcome({ result });
    expect(got.kind).toBe(expected);
    expect(got.reason).not.toBe(NOT_DEPLOYED_REASON);
  });
  it('treats a run error as failure', () => {
    expect(classifyTaskOutcome({ error: 'Agent session failed' }).kind).toBe('failure');
  });
});

describe('safeToRetry', () => {
  const request = { title: 'Inspect logs', labels: [] as string[], result: 'I could not read the logs.' };

  it('admits bounded read failures without assuming missing evidence means failure', () => {
    expect(safeToRetry(request)).toBe(true);
    expect(safeToRetry({ ...request, title: 'Summarize findings', result: 'Request timed out.' })).toBe(true);
    expect(safeToRetry({ ...request, title: 'Review the latest gateway logs', description: 'Read-only.', labels: ['audit'] })).toBe(true);
    expect(safeToRetry({ ...request, title: 'Check Kanban task status: release-2', description: 'Reply exactly: Verified Kanban task release-2: <status>' })).toBe(true);
  });

  it.each([
    'Top up the Pangram balance', 'Deploy the gateway', 'Check the logs and restart the gateway',
    'Inspect billing', 'Review logs; send a report', 'Write a report', 'Move storage', 'Run the migration',
    'Read-only: delete the database', 'Fix it', 'Inspect logs indefinitely',
  ])('never replays unsafe or ambiguous scope: %s', title => {
    expect(safeToRetry({ ...request, title })).toBe(false);
  });

  it('checks all instructions even for a read-only title', () => {
    expect(safeToRetry({ ...request, description: 'Also email the report.' })).toBe(false);
    expect(safeToRetry({ ...request, labels: ['read-only', 'payment'] })).toBe(false);
    expect(safeToRetry({ ...request, labels: ['hold'] })).toBe(false);
    expect(safeToRetry({ ...request, labels: ['manual'] })).toBe(false);
  });

  it.each([
    undefined, '', 'Completed (no result text)', 'I think it failed.', 'I need your approval.',
    'The child is still running.', 'Model switched to vendor/model.', 'The request timed out. Payment may have gone through.',
    'I could not read the logs. Sign-in required.', 'I could not read the logs. I delegated to another worker.',
    'I could not read the logs. I restarted the server.', '12 tests passed.',
  ])('never replays an unknown, active, gated or delivered result: %s', result => {
    expect(safeToRetry({ ...request, result })).toBe(false);
  });
});

const verified = {
  assignee: 'agent:iris', model: 'm2', status: 'done',
  delivery: { method: 'automatic' as const, withoutCorrection: true, verifiedAt: 5 },
  outcome: { at: 3, kind: 'success' as const, reason: 'observed' },
};

describe('outcomeStats', () => {
  it('learns only from uncorrected automatic delivery on the first attempt', () => {
    const { delivery, outcome } = verified;
    const stats = outcomeStats([
      verified,
      { ...verified, delivery: undefined },
      { ...verified, delivery: { ...delivery, method: 'operator' } },
      { ...verified, delivery: { ...delivery, withoutCorrection: false } },
      { ...verified, delivery: { ...delivery, verifiedAt: 2 } },
      { ...verified, status: 'review' },
      { ...verified, outcome: { ...outcome, kind: 'partial' } },
      { ...verified, outcome: { ...outcome, kind: 'no-result' } },
      { ...verified, outcome: { ...outcome, attempt: 1 } },
      { ...verified, outcome: { ...outcome, setBy: 'operator', correctedFrom: 'failure' } },
    ]);
    expect(stats).toEqual([{ assignee: 'agent:iris', model: 'm2', runs: 10, successes: 1, okRate: 2 / 12 }]);
  });

  it('never assigns a later delivery to earlier or retried runs', () => {
    const history = [
      { at: 1, kind: 'success' as const, assignee: 'agent:forge', model: 'm1' },
      { at: 3, kind: 'success' as const, assignee: 'agent:iris', model: 'm2' },
    ];
    expect(outcomeStats([{ ...verified, outcomeHistory: history }])).toMatchObject([
      { assignee: 'agent:forge', runs: 1, successes: 0 },
      { assignee: 'agent:iris', runs: 1, successes: 0 },
    ]);
    expect(outcomeStats([{ ...verified, outcomeHistory: [history[0]] }])[0].successes).toBe(0);
  });
});

describe('pickReassignment', () => {
  const tasks = [
    { assignee: 'agent:forge', outcomeHistory: [{ at: 1, kind: 'failure' as const, assignee: 'agent:forge', model: 'm1' }] },
    { assignee: 'agent:atlas', outcomeHistory: [{ at: 2, kind: 'success' as const, assignee: 'agent:atlas', model: 'm3' }] },
    verified,
    { ...verified, outcomeHistory: [{ at: 3, kind: 'success' as const, assignee: 'agent:iris', model: 'm2' }] },
  ];
  it('picks the agent with the better past success rate', () => {
    const pick = pickReassignment(tasks, { assignee: 'agent:forge', model: 'm1' }, require_default());
    expect(pick?.assignee).toBe('agent:iris');
    expect(pick?.model).toBe('m2');
  });
  it('skips agents already tried on this card', () => {
    const pick = pickReassignment(tasks, { assignee: 'agent:forge' }, require_default(), new Set(['agent:iris', 'agent:atlas']));
    expect(pick).toBeNull();
  });
  it('does not fall back to disallowed agents, even if they outperform the allowed list', () => {
    const config = resolveOutcomeHandling({ allowedAgents: ['forge', 'atlas'] });
    expect(pickReassignment(tasks, { assignee: 'agent:forge' }, config)?.assignee).toBe('agent:atlas');
    expect(pickReassignment(tasks, { assignee: 'agent:forge' }, config, new Set(['agent:atlas']))).toBeNull();
  });

  it('fails closed for a nonempty list of invalid agents', () => {
    const config = resolveOutcomeHandling({ allowedAgents: ['agent:main', 'operator', ' ', 'agent:iris:session'] });
    expect(pickReassignment(tasks, { assignee: 'agent:forge' }, config)).toBeNull();
  });
});

function require_default() { return { ...DEFAULT_OUTCOME_HANDLING }; }
