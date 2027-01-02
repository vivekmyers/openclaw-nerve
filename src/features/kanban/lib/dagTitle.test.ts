import { expect, it } from 'vitest';
import { dagTitle } from './dagTitle';

it('turns a request into a graph heading', () => {
  expect(dagTitle('can we auto title cards? maybe with larger font')).toBe('Auto title cards');
  expect(dagTitle('', 'Please fix OAuth 2.0 redirects. More context')).toBe('Fix OAuth 2.0 redirects');
});

it('keeps names, negation and identifiers intact', () => {
  expect(dagTitle('iOS 18.2 rollout')).toBe('iOS 18.2 rollout');
  expect(dagTitle('Could you not deploy?')).toBe('Not deploy');
  expect(dagTitle('')).toBe('Untitled');
});
