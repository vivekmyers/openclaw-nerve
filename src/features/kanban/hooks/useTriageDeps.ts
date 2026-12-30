import { useEffect, useMemo, useRef, useState } from 'react';
import { useGatewayOptional } from '@/contexts/GatewayContext';
import type { WorkboardCard } from '../lib/workboard';
import { inferDeps, triagePatches, type InferredDep } from '../lib/workboardDeps';

const UPDATE = 'workboard.cards.update';
const STORE = 'nerve.workboard.triageDeps.applied';
const ENABLED = 'nerve.workboard.triageDeps.enabled';

function loadApplied(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(STORE) ?? '[]') as string[]); } catch { return new Set(); }
}

/**
 * Infers dependencies from card text and, while enabled, writes them as parent links on
 * cards still in triage. Each pair is written once: if someone removes it later it stays removed.
 */
export function useTriageDeps(cards: readonly WorkboardCard[], refresh: () => void) {
  const gateway = useGatewayOptional();
  const rpc = gateway?.rpc;
  const canWrite = !!rpc && !!gateway?.methods?.has(UPDATE);
  const [enabled, setEnabledState] = useState(() => localStorage.getItem(ENABLED) !== 'off');
  const [lastAdded, setLastAdded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const deps: InferredDep[] = useMemo(() => inferDeps(cards), [cards]);

  useEffect(() => {
    if (!enabled || !canWrite || busy.current) return;
    const applied = loadApplied();
    const patches = triagePatches(cards, deps, applied);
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
  }, [enabled, canWrite, cards, deps, rpc, refresh]);

  const setEnabled = (on: boolean) => {
    localStorage.setItem(ENABLED, on ? 'on' : 'off');
    setEnabledState(on);
  };
  return { deps, enabled, setEnabled, canWrite, lastAdded, error };
}
