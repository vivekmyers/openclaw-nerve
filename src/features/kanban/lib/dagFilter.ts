import type { WorkboardCard, WorkboardStatus } from './workboard';

/** What the graph is narrowed to. Empty owner/status means "any". */
export interface DagFilter {
  /** Agent id, '' for any, or UNASSIGNED for cards with no owner. */
  owner: string;
  status: WorkboardStatus | '';
  collapseDone: boolean;
}

export const UNASSIGNED = '__unassigned__';
export const noDagFilter: DagFilter = { owner: '', status: '', collapseDone: false };

export function dagFilterActive(filter: DagFilter): boolean {
  return !!filter.owner || !!filter.status || filter.collapseDone;
}

/** Cards left after the filter, and how many Done cards the collapse hid. */
export function filterDagCards(cards: readonly WorkboardCard[], filter: DagFilter): { cards: readonly WorkboardCard[]; doneHidden: number } {
  if (!dagFilterActive(filter)) return { cards, doneHidden: 0 };
  let doneHidden = 0;
  const kept = cards.filter((card) => {
    if (filter.owner && (filter.owner === UNASSIGNED ? !!card.agentId : card.agentId !== filter.owner)) return false;
    if (filter.status && card.status !== filter.status) return false;
    if (filter.collapseDone && card.status === 'done' && filter.status !== 'done') { doneHidden += 1; return false; }
    return true;
  });
  return { cards: kept, doneHidden };
}

/** Owners and statuses present on the board, for the filter menus. */
export function dagFilterChoices(cards: readonly WorkboardCard[]): { owners: string[]; unassigned: boolean; statuses: WorkboardStatus[] } {
  const owners = new Set<string>();
  const statuses = new Set<WorkboardStatus>();
  let unassigned = false;
  for (const card of cards) {
    if (card.agentId) owners.add(card.agentId); else unassigned = true;
    statuses.add(card.status);
  }
  return { owners: [...owners].sort(), unassigned, statuses: [...statuses] };
}
