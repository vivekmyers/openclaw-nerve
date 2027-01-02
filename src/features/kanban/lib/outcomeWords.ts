import type { TaskOutcome, TaskOutcomeKind } from '../types';

export const OUTCOME_LABEL: Record<TaskOutcomeKind, string> = {
  success: 'Success',
  partial: 'Partial',
  failure: 'Failed',
  refusal: 'Refusal',
  'no-result': 'No result',
};

/** One short line for a card badge: the class plus what was done about it. */
export function outcomeBadge(outcome: TaskOutcome): string {
  const label = OUTCOME_LABEL[outcome.kind];
  if (outcome.action === 'reassigned') return `${label} · reassigned`;
  if (outcome.action === 'nudged') return `${label} · nudged`;
  return label;
}

export function outcomeDetail(outcome: TaskOutcome): string {
  if (outcome.setBy === 'operator') {
    const was = outcome.correctedFrom ? ` (was ${OUTCOME_LABEL[outcome.correctedFrom].toLowerCase()})` : '';
    const why = outcome.reason.replace(/^corrected by you:?\s*/, '');
    return `You set this to ${OUTCOME_LABEL[outcome.kind].toLowerCase()}${was}.${why ? ` ${why}` : ''}`;
  }
  const parts = [`Classified as ${OUTCOME_LABEL[outcome.kind].toLowerCase()}: ${outcome.reason}`];
  if (outcome.action === 'reassigned' && outcome.toAssignee) {
    parts.push(`Reassigned to ${outcome.toAssignee.replace(/^agent:/, '')}${outcome.toModel ? ` (${outcome.toModel})` : ''} — attempt ${outcome.attempt ?? 1}.`);
  } else if (outcome.action === 'nudged') {
    parts.push(`Agent asked again for a result — attempt ${outcome.attempt ?? 1}.`);
  }
  return parts.join(' ');
}
