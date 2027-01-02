import { useCallback, useEffect, useState } from 'react';
import { Input, TextBox } from '@/components/ui/input';
import { SettingNote, SettingRow, SettingsPart, SwitchRow } from './parts';

interface GuidanceSettings {
  enabled: boolean;
  outsideKanbanRuns: boolean;
  targetMin: number;
  targetMax: number;
  maxMarkers: number;
  encourage: boolean;
  extraInstructions?: string;
}

interface GuidanceResponse {
  settings: GuidanceSettings;
  text: string;
  note: string;
}

const RANGE_MIN = 0;
const RANGE_MAX = 10;
const MARKERS_MIN = 1;
const MARKERS_MAX = 20;

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Settings > App: the guidance agents get about proposing follow-up work on the board.
 * Shows the exact text the agent-guidance plugin will read, and that a change lands
 * after the next gateway restart.
 */
export function AgentGuidanceSettings() {
  const [data, setData] = useState<GuidanceResponse | null>(null);
  const [minDraft, setMinDraft] = useState('');
  const [maxDraft, setMaxDraft] = useState('');
  const [markersDraft, setMarkersDraft] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/kanban/config/agent-guidance');
      const next = await res.json() as GuidanceResponse;
      setData(next);
      setMinDraft(String(next.settings.targetMin));
      setMaxDraft(String(next.settings.targetMax));
      setMarkersDraft(String(next.settings.maxMarkers));
      setError('');
    } catch {
      setError('Could not load the proposal guidance.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Partial<GuidanceSettings>) => {
    setError('');
    setSaved(false);
    try {
      const res = await fetch('/api/kanban/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentGuidance: patch }),
      });
      if (!res.ok) throw new Error('bad status');
      await load();
      setSaved(true);
    } catch {
      setError('Could not save.');
    }
  };

  if (!data) {
    return error
      ? <SettingsPart name="Follow-up proposals"><p className="type-small text-red-text">{error}</p></SettingsPart>
      : null;
  }

  const s = data.settings;
  const commitRange = () => {
    const min = clampInt(minDraft, RANGE_MIN, RANGE_MAX, s.targetMin);
    const max = Math.max(min, clampInt(maxDraft, RANGE_MIN, RANGE_MAX, s.targetMax));
    if (min === s.targetMin && max === s.targetMax) {
      setMinDraft(String(min));
      setMaxDraft(String(max));
      return;
    }
    void save({ targetMin: min, targetMax: max });
  };
  const commitMarkers = () => {
    const value = clampInt(markersDraft, MARKERS_MIN, MARKERS_MAX, s.maxMarkers);
    if (value === s.maxMarkers) {
      setMarkersDraft(String(value));
      return;
    }
    void save({ maxMarkers: value });
  };

  return (
    <SettingsPart name="Follow-up proposals" side={saved ? <span className="type-small">Saved</span> : undefined}>
      <SwitchRow
        label="Ask agents to propose follow-up work"
        hint="Agents add proposal cards for odds and ends instead of only mentioning them."
        checked={s.enabled}
        onChange={() => void save({ enabled: !s.enabled })}
      />
      {s.enabled && (
        <>
          <SwitchRow
            label="Also in chats, cron and heartbeat turns"
            hint="Otherwise proposals come only from inside a Kanban task run."
            checked={s.outsideKanbanRuns}
            onChange={() => void save({ outsideKanbanRuns: !s.outsideKanbanRuns })}
          />
          <SettingRow label="Proposals per result" hint="How many to aim for when a turn surfaces real follow-up work.">
            <div className="flex items-center gap-2">
              <Input
                aria-label="Fewest proposals"
                type="number"
                min={RANGE_MIN}
                max={RANGE_MAX}
                className="w-16"
                value={minDraft}
                onChange={(e) => setMinDraft(e.target.value)}
                onBlur={commitRange}
              />
              <span className="type-small">to</span>
              <Input
                aria-label="Most proposals"
                type="number"
                min={RANGE_MIN}
                max={RANGE_MAX}
                className="w-16"
                value={maxDraft}
                onChange={(e) => setMaxDraft(e.target.value)}
                onBlur={commitRange}
              />
            </div>
          </SettingRow>
          <SettingRow label="Markers per message" hint="The most one Kanban result may carry.">
            <Input
              aria-label="Markers per message"
              type="number"
              min={MARKERS_MIN}
              max={MARKERS_MAX}
              className="w-16"
              value={markersDraft}
              onChange={(e) => setMarkersDraft(e.target.value)}
              onBlur={commitMarkers}
            />
          </SettingRow>
          <SwitchRow
            label="Lean toward proposing"
            hint="Off: propose only clear, high-value work."
            checked={s.encourage}
            onChange={() => void save({ encourage: !s.encourage })}
          />
          <SettingRow label="Extra instructions" hint="Appended to the guidance agents get." stacked>
            <TextBox
              aria-label="Extra instructions"
              rows={3}
              value={s.extraInstructions ?? ''}
              onChange={(e) => setData({ ...data, settings: { ...s, extraInstructions: e.target.value } })}
              onBlur={() => void save({ extraInstructions: data.settings.extraInstructions ?? '' })}
            />
          </SettingRow>
        </>
      )}
      <SettingRow label="Guidance agents will get" hint="Rendered from these settings." stacked>
        <TextBox readOnly aria-label="Guidance agents will get" className="type-mono" rows={16} value={data.text} />
      </SettingRow>
      <SettingNote state="ran" role="status">{data.note}</SettingNote>
      {error && <p className="type-small text-red-text">{error}</p>}
    </SettingsPart>
  );
}
