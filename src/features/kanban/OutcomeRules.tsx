import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useBackHandler } from '@/hooks/useBackHandler';

export interface OutcomeHandlingSettings {
  enabled: boolean;
  reassign: { refusal: boolean; partial: boolean; failure: boolean };
  nudgeNoResult: boolean;
  maxAttempts: number;
  preferHistory: boolean;
  allowedAgents: string[];
}

const DEFAULTS: OutcomeHandlingSettings = {
  enabled: true,
  reassign: { refusal: true, partial: true, failure: true },
  nudgeNoResult: true,
  maxAttempts: 2,
  preferHistory: true,
  allowedAgents: [],
};

function normalize(value: Partial<OutcomeHandlingSettings> | undefined): OutcomeHandlingSettings {
  return {
    ...DEFAULTS,
    ...value,
    reassign: { ...DEFAULTS.reassign, ...value?.reassign },
    allowedAgents: value?.allowedAgents ?? [],
  };
}

interface Delivery {
  started: number;
  verified: number;
  autonomous: number;
}

function DeliverySummary() {
  const [delivery, setDelivery] = useState<Delivery | 'loading' | 'unavailable'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetch('/api/kanban/delivery', { signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('Delivery unavailable');
        const { started, verified, autonomous }: Delivery = await res.json();
        if (![started, verified, autonomous].every(Number.isSafeInteger) || autonomous < 0 || autonomous > verified || verified > started) {
          throw new Error('Invalid delivery counts');
        }
        if (!signal.aborted) setDelivery({ started, verified, autonomous });
      })
      .catch(() => {
        if (!signal.aborted) setDelivery('unavailable');
      });
    return () => controller.abort();
  }, []);

  return (
    <div className="type-small border-b border-border mb-[0.8rem] py-[0.5rem]" role="status">
      <p className="text-heading">Task delivery</p>
      {delivery === 'loading' ? 'Loading delivery counts…' : delivery === 'unavailable' ? 'Delivery counts unavailable.' : delivery.started === 0 ? (
        'No tasks have started yet.'
      ) : (
        <>
          <p>Verified complete: {delivery.verified} of {delivery.started} started tasks.</p>
          <p>Autonomous: {delivery.autonomous} of {delivery.started} started tasks. These passed automatic verification without corrective intervention.</p>
        </>
      )}
    </div>
  );
}

/** Board settings for what happens after a completed run is classified. */
export function OutcomeRules({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [settings, setSettings] = useState<OutcomeHandlingSettings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useBackHandler(open, onClose);

  useEffect(() => {
    if (!open) return;
    setLoaded(false);
    setError(null);
    setSaved(false);
    void fetch('/api/kanban/config')
      .then((res) => res.json())
      .then((config: { outcomeHandling?: Partial<OutcomeHandlingSettings> }) => setSettings(normalize(config.outcomeHandling)))
      .catch(() => setError('Could not load the outcome settings.'))
      .finally(() => setLoaded(true));
  }, [open]);

  if (!open) return null;

  const set = (patch: Partial<OutcomeHandlingSettings>) => { setSettings((s) => ({ ...s, ...patch })); setSaved(false); };
  const setReassign = (key: 'refusal' | 'partial' | 'failure', value: boolean) => {
    setSettings((s) => ({ ...s, reassign: { ...s.reassign, [key]: value } }));
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/kanban/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outcomeHandling: {
            ...settings,
            maxAttempts: Math.max(0, Math.min(5, Math.round(Number(settings.maxAttempts) || 0))),
            allowedAgents: settings.allowedAgents.map((a) => a.trim()).filter(Boolean),
          },
        }),
      });
      if (!res.ok) throw new Error('save failed');
      setSaved(true);
    } catch {
      setError('Could not save the outcome settings.');
    } finally {
      setSaving(false);
    }
  };

  const row = (label: string, hint: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label className="flex items-start justify-between gap-3 py-[0.5rem]">
      <span className="min-w-0">
        <span className="type-text block text-heading">{label}</span>
        <span className="type-small block">{hint}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Task outcome rules"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-[1rem]"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="surface-plate max-h-[85vh] w-full max-w-[32rem] overflow-auto p-[1.2rem]" data-outcome-rules="">
        <h2 className="type-card mb-[0.2rem]">Task outcome rules</h2>
        <p className="type-small mb-[0.8rem]">
          Each finished run is classified from its result: success, partial, failure, refusal (nothing to do), or no result.
        </p>
        <DeliverySummary />
        {!loaded ? <p className="type-small">Loading…</p> : (
          <>
            {row('Classify and act on outcomes', 'Use the rules below after every completed run.', settings.enabled, (v) => set({ enabled: v }))}
            <div className="border-t border-border my-[0.4rem]" />
            <p className="type-small text-heading mt-[0.4rem]">Only low-risk, read-only tasks can be reassigned automatically, up to the retry limit. Choose which outcomes qualify:</p>
            {row('Refusal', 'Agent took no action: already done, nothing to change, or waiting on you.', settings.reassign.refusal, (v) => setReassign('refusal', v))}
            {row('Partial', 'Some of the requested work is missing.', settings.reassign.partial, (v) => setReassign('partial', v))}
            {row('Failure', 'Agent tried but the work is not done.', settings.reassign.failure, (v) => setReassign('failure', v))}
            <div className="border-t border-border my-[0.4rem]" />
            {row('Recheck missing results', 'Read the original run history again for a missing summary. This does not rerun the task.', settings.nudgeNoResult, (v) => set({ nudgeNoResult: v }))}
            {row('Learn from past outcomes', 'Use past outcomes to help choose an eligible agent.', settings.preferHistory, (v) => set({ preferHistory: v }))}
            <label className="flex items-center justify-between gap-3 py-[0.5rem]">
              <span className="type-text text-heading">Most retries per card</span>
              <Input
                type="number"
                min={0}
                max={5}
                value={String(settings.maxAttempts)}
                onChange={(event) => set({ maxAttempts: Number(event.target.value) })}
                aria-label="Most retries per card"
                className="w-[4.5rem]"
              />
            </label>
            <label className="block py-[0.5rem]">
              <span className="type-text block text-heading">Agents allowed for reassignment</span>
              <span className="type-small block mb-[0.3rem]">Comma-separated ids, for example forge, iris. Leave empty to allow any eligible agent.</span>
              <Input
                type="text"
                value={settings.allowedAgents.join(', ')}
                onChange={(event) => set({ allowedAgents: event.target.value.split(',').map((a) => a.trim()).filter(Boolean) })}
                aria-label="Agents allowed for reassignment"
              />
            </label>
            {error && <p role="alert" className="type-small text-red-text">{error}</p>}
            {saved && <p className="type-small text-live-text">Saved.</p>}
            <div className="flex justify-end gap-[0.5rem] mt-[0.8rem]">
              <Button variant="outline" onClick={onClose}>Close</Button>
              <Button variant="main" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
