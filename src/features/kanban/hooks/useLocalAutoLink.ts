import { useEffect, useMemo, useRef, useState } from 'react';
import type { KanbanTask } from '../types';
import type { UpdateTaskPayload } from '../lib/taskRequests';
import { localDagCards } from '../lib/localDag';
import { inferDeps, MAX_PARENT_LINKS, type InferredDep } from '../lib/workboardDeps';

const STORE = 'nerve.kanban.autoLink.applied';
const ENABLED = 'nerve.kanban.autoLink.enabled';

function loadApplied(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(STORE) ?? '[]') as string[]); } catch { return new Set(); }
}

/**
 * Infers dependencies between local Nerve tasks from their text. The graph always shows them
 * dashed; while Auto-link is on (the default) they are written as prerequisites on tasks not started yet (backlog or to do).
 * Each pair is written once: if someone removes it later it stays removed.
 */
export function useLocalAutoLink(tasks: readonly KanbanTask[], update: (id: string, payload: UpdateTaskPayload) => Promise<unknown>, partial: boolean) {
  const [enabled, setEnabledState] = useState(() => localStorage.getItem(ENABLED) !== 'off');
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const deps: InferredDep[] = useMemo(() => inferDeps(localDagCards(tasks)), [tasks]);

  useEffect(() => {
    // A filter can make an ambiguous title look unique. Never persist that guess.
    if (!enabled || partial || busy.current || !deps.length) return;
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const applied = loadApplied();
    const patches = new Map<string, { task: KanbanTask; ids: string[]; fresh: string[] }>();
    for (const dep of deps) {
      const task = byId.get(dep.to), parent = byId.get(dep.from);
      if (!task || !parent || (task.status !== 'backlog' && task.status !== 'todo') || task.run?.status === 'running' || parent.status === 'done' || parent.status === 'cancelled') continue;
      if (applied.has(dep.from + '>' + dep.to)) continue;
      const patch = patches.get(task.id) ?? { task, ids: [...(task.prerequisiteIds ?? [])], fresh: [] };
      if (patch.ids.includes(dep.from) || patch.ids.length >= MAX_PARENT_LINKS) continue;
      patch.ids.push(dep.from);
      patch.fresh.push(dep.from);
      patches.set(task.id, patch);
    }
    if (!patches.size) return;
    busy.current = true;
    void (async () => {
      try {
        for (const { task, ids, fresh } of patches.values()) {
          await update(task.id, {
            version: task.version, creationId: task.creationId ?? null, prerequisiteIds: ids,
            prerequisiteCreations: fresh.map((id) => ({ id, creationId: byId.get(id)!.creationId ?? null })),
          });
          for (const from of fresh) applied.add(from + '>' + task.id);
          localStorage.setItem(STORE, JSON.stringify([...applied].slice(-2000)));
        }
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        busy.current = false;
      }
    })();
  }, [enabled, partial, deps, tasks, update]);

  const setEnabled = (on: boolean) => {
    localStorage.setItem(ENABLED, on ? 'on' : 'off');
    setEnabledState(on);
  };
  return { deps, enabled, setEnabled, error };
}
