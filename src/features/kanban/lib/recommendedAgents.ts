import type { KnownAgent } from '@/features/sessions/useAgents';
import { assigneeValue, canHoldTasks } from './people';

const SPECIALTIES: Record<string, string> = {
  forge: 'code coding software bug fix implement test typescript react frontend backend api programming regression feature build nerve kanban menu button upload paste broken error crash',
  designer: 'design ui ux visual layout typography style icon dashboard interface',
  iris: 'figure plot chart matplotlib visualization experiment table',
  daedalus: 'infrastructure gateway runtime server deployment cron automation repair',
  aegis: 'security audit vulnerability permission authentication',
  ledger: 'finance expense receipt invoice reimbursement payment budget',
  mint: 'investing stock portfolio trading market finance',
  halcyon: 'schedule calendar appointment reminder email inbox travel meeting',
  chronos: 'schedule calendar appointment reminder time',
  shopping: 'shop buy purchase product order shipping price',
  autoresearch: 'research paper experiment benchmark scientific study',
  bench: 'experiment benchmark evaluate reproduce measurement',
  virgil: 'paper writing manuscript latex prose edit',
  advocate: 'paper review critique argument proof',
  compass: 'research literature search discover survey',
  tether: 'connect integration oauth signin login account mcp',
  nexus: 'coordinate plan task agent fleet organize assign assignment triage route',
};

/** With no role match, the coordinator routes the task; never alphabetical order. */
const FALLBACK_ORDER = ['nexus', 'forge', 'compass'];

const stem = (word: string) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

function rank(agents: readonly KnownAgent[], title: string) {
  const words = [...new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((word) => word.length > 1);
  const ranked = agents.filter(canHoldTasks).map((agent, index) => {
    const identity = (agent.id + ' ' + agent.name).toLowerCase().split(/[^\p{L}\p{N}]+/u);
    const specialties = (SPECIALTIES[agent.id] ?? '').split(' ');
    const score = words.reduce((sum, word) => sum + (identity.includes(word) ? 10 : (specialties.includes(word) || specialties.includes(stem(word))) ? 2 : 0), 0);
    const fallback = FALLBACK_ORDER.indexOf(agent.id);
    return { agent, score, index, fallback: fallback < 0 ? FALLBACK_ORDER.length : fallback };
  }).sort((a, b) => b.score - a.score || a.fallback - b.fallback || a.index - b.index);
  return ranked;
}

/** The agent whose role best fits the title, or undefined when nothing matches. */
export function bestRoleMatch(agents: readonly KnownAgent[], title: string): KnownAgent | undefined {
  const top = rank(agents, title)[0];
  return top && top.score > 0 ? top.agent : undefined;
}

/** Instant, local suggestions; never assign on the user's behalf. */
export function recommendedAgents(agents: readonly KnownAgent[], title: string, selected = '', limit = 3): KnownAgent[] {
  const ranked = rank(agents, title);
  const matches = ranked.filter(({ score }) => score > 0);
  const selectedAgent = ranked.find(({ agent }) => assigneeValue(agent.id) === selected)?.agent;
  const suggestions = (matches.length ? matches : ranked).slice(0, limit).map(({ agent }) => agent);
  if (selectedAgent && !suggestions.some(({ id }) => id === selectedAgent.id)) suggestions.unshift(selectedAgent);
  return suggestions;
}
