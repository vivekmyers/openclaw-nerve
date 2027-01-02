import { useEffect, useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { SettingRow, SettingsPart, SwitchRow } from './parts';

interface RunConfig { maxConcurrentRuns?: number; perAgentFreeRun?: boolean }

/** Settings > App: how many board cards the auto-starter may run at once. */
export function BoardRunSettings() {
  const id = useId();
  const [cfg, setCfg] = useState<RunConfig | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/kanban/config').then(r => r.json()).then((c: RunConfig) => {
      setCfg(c);
      setDraft(String(c.maxConcurrentRuns ?? 6));
    }).catch(() => setError('Could not load board settings.'));
  }, []);

  const save = async (patch: RunConfig) => {
    setError('');
    try {
      const r = await fetch('/api/kanban/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      if (!r.ok) throw new Error();
      setCfg(await r.json());
    } catch { setError('Could not save.'); }
  };

  if (!cfg) return error ? <SettingsPart name="Board runs"><p className="type-small text-red-text">{error}</p></SettingsPart> : null;
  return (
    <SettingsPart name="Board runs">
      <SettingRow label="Cards running at once" hint="The auto-starter fills up to this many." htmlFor={id}>
        <Input id={id} type="number" min={1} max={50} className="w-20" value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={() => { const n = Math.round(Number(draft)); if (n >= 1 && n <= 50 && n !== cfg.maxConcurrentRuns) void save({ maxConcurrentRuns: n }); else setDraft(String(cfg.maxConcurrentRuns ?? 6)); }} />
      </SettingRow>
      <SwitchRow label="One extra card per agent" hint="Each agent's first running card doesn't count toward the limit."
        checked={cfg.perAgentFreeRun ?? true} onChange={() => void save({ perAgentFreeRun: !(cfg.perAgentFreeRun ?? true) })} />
      {error && <p className="type-small text-red-text">{error}</p>}
    </SettingsPart>
  );
}
