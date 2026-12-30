import { useEffect, useMemo, useRef, useState } from 'react';
import { useGatewayOptional } from '@/contexts/GatewayContext';
import type { WorkboardCard } from '../lib/workboard';
import { inferDeps, triagePatches, type InferredDep } from '../lib/workboardDeps';

const UPDATE = 'workboard.cards.update';
const STORE = 'nerve.workboard.triageDeps.applied';
/** Legacy single switch for every board; still read as the default for boards without their own. */
const ENABLED = 'nerve.workboard.triageDeps.enabled';
const boardKey = (boardId: string) => `${ENABLED}:${boardId}`;

function loadApplied(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(STORE) ?? '[]') as string[]); } catch { return new Set(); }
}

/** Auto-link is on for a board unless it (or, before per-board switches, every board) was turned off. */
export function boardAutoLinkOn(boardId: string): boolean {
  const own = localStorage.getItem(boardKey(boardId));
  if (own) return own !== 'off';
  return localStorage.getItem(ENABLED) !== 'off';
}

/** Infers dependencies within each board only, so a card never gains a parent on another board. */
export function inferPerBoard(cards: readonly WorkboardCard[]): InferredDep[] {
  const groups = new Map<string, WorkboardCard[]>();
  for (const card of cards) (groups.get(card.boardId) ?? groups.set(card.boardId, []).get(card.boardId)!).push(card);
  return [...groups.values()].flatMap((group) => inferDeps(group));
}

/**
 * Infers dependencies from card text and, while Auto-link is on for that card's board, writes
 * them as parent links on cards still in triage. Each board has its own switch; with all boards
 * shown, the switch covers every board in view. Each pair is written once: if someone removes it
 * later it stays removed.
 */
export function useTriageDeps(cards: readonly WorkboardCard[], refresh: () => void, boardId: string | null = null) {
  const gateway = useGatewayOptional();
  const rpc = gateway?.rpc;
  const canWrite = !!rpc && !!gateway?.methods?.has(UPDATE);
  const [version, setVersion] = useState(0);
  const [lastAdded, setLastAdded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const deps: InferredDep[] = useMemo(() => inferPerBoard(cards), [cards]);
  const inView = useMemo(() => (boardId ? [boardId] : [...new Set(cards.map((card) => card.boardId))]), [boardId, cards]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const enabled = useMemo(() => inView.length > 0 && inView.some(boardAutoLinkOn), [inView, version]);

  useEffect(() => {
    if (!canWrite || busy.current) return;
    const applied = loadApplied();
    const patches = triagePatches(cards, deps, applied).filter(({ card }) => boardAutoLinkOn(card.boardId));
    if (!patches.length) return;
    busy.current = true;
    void (async () => {
      let added = 0;
      try {
        for (const { card, parents, added: fresh } of patches) {
          await rpc!(UPDATE, { id: card.id, expectedUpdatedAt: card.updatedAt, patch: { parents } });
          for (const from of fresh) applied.add(from + '>' + card.id);
          added += fresh.length;
          localStorage.setItem(STORE, JSON.stringify([...applied].slice(-2000)));
        }
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        busy.current = false;
        setLastAdded(added);
        if (added) refresh();
      }
    })();
  }, [canWrite, cards, deps, rpc, refresh, version]);

  const setEnabled = (on: boolean) => {
    for (const id of inView) localStorage.setItem(boardKey(id), on ? 'on' : 'off');
    setVersion((v) => v + 1);
  };
  return { deps, enabled, setEnabled, canWrite, lastAdded, error };
}
