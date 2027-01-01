/**
 * Agent proposal guidance rendered from the board config.
 *
 * The OpenClaw agent-guidance plugin injects a file from an operator directory
 * into selected agents' prompts. Nerve owns that file's content: it renders it
 * from `config.agentGuidance` and rewrites it whenever that setting changes, so
 * proposal behaviour is a board setting rather than a hand-edited file.
 *
 * The plugin reads the file once when the gateway starts, so a change reaches
 * agents after the next gateway restart. The plugin refuses an empty file (and
 * then fails to load), so a disabled setting still writes one line.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface KanbanAgentGuidanceConfig {
  /** Ask agents to propose follow-up work. */
  enabled: boolean;
  /** Also propose from chats, cron and heartbeat turns through the HTTP API. */
  outsideKanbanRuns: boolean;
  /** Suggested proposals when a turn surfaces real follow-up work. */
  targetMin: number;
  targetMax: number;
  /** Markers allowed per Kanban run result. */
  maxMarkers: number;
  /** Lean toward proposing (true) or only propose clear, high-value work. */
  encourage: boolean;
  /** Free text appended to the guidance. */
  extraInstructions?: string;
  /** Absolute path of the file the agent-guidance plugin reads. Empty: do not write. */
  file: string;
}

export const DEFAULT_AGENT_GUIDANCE: KanbanAgentGuidanceConfig = {
  enabled: true,
  outsideKanbanRuns: true,
  targetMin: 1,
  targetMax: 3,
  maxMarkers: 5,
  encourage: true,
  file: path.join(os.homedir(), '.openclaw', 'agent-guidance', 'nerve-kanban-proposals.md'),
};

export function resolveAgentGuidance(cfg?: Partial<KanbanAgentGuidanceConfig>): KanbanAgentGuidanceConfig {
  const merged = { ...DEFAULT_AGENT_GUIDANCE, ...(cfg ?? {}) };
  if (merged.targetMax < merged.targetMin) merged.targetMax = merged.targetMin;
  return merged;
}

export function renderAgentGuidance(cfg: KanbanAgentGuidanceConfig, baseUrl = 'http://127.0.0.1:3080'): string {
  if (!cfg.enabled) {
    return '## Nerve Kanban proposals\n\nProposal guidance is turned off on the Nerve board. Do not add proposal markers.\n';
  }
  const range = cfg.targetMin === cfg.targetMax ? `${cfg.targetMin}` : `${cfg.targetMin} to ${cfg.targetMax}`;
  const lines: string[] = ['## Nerve Kanban proposals', ''];
  lines.push(cfg.encourage
    ? 'Vivek wants more proposals on his Nerve Kanban board. Whenever you notice follow-up work you are not doing yourself (a bug, a gap, a next step, a cleanup, a test worth adding, an idea worth trying), propose it instead of only mentioning it.'
    : 'Propose follow-up work on the Nerve Kanban board only when it is clearly worth Vivek\'s attention and you are not doing it yourself.');
  lines.push(cfg.outsideKanbanRuns
    ? 'This applies in every session: Kanban runs, chats, cron and heartbeat turns.'
    : 'This applies only to Nerve Kanban task runs.');
  lines.push('');
  lines.push(`- In a Nerve Kanban task run: end your final message with one marker per item, exactly \`[kanban:create]{"title":"…","description":"…"}[/kanban:create]\` (or \`[kanban:update]{"id":"…",…}[/kanban:update]\`). The closing tag is required; without it Nerve ignores the marker. At most ${cfg.maxMarkers} per message.`);
  if (cfg.outsideKanbanRuns) {
    lines.push(`- Anywhere else: \`curl -s -X POST ${baseUrl}/api/kanban/proposals -H 'Content-Type: application/json' -d '{"type":"create","payload":{"title":"…","description":"…"},"proposedBy":"agent:<your id>"}'\`. Markers outside Kanban runs do nothing.`);
  }
  lines.push('');
  lines.push(`Aim for ${range} proposals when a turn surfaces real follow-up. Each needs a concrete title, a one-paragraph description with the evidence, and a clear outcome.${cfg.encourage ? ' Proposals cost Vivek one click and wait for his approval, so lean toward proposing.' : ''} Skip duplicates of cards already on the board (\`GET /api/kanban/tasks?view=board\`) and pure status chatter. Details: the nerve-kanban skill.`);
  if (cfg.extraInstructions?.trim()) lines.push('', cfg.extraInstructions.trim());
  return lines.join('\n') + '\n';
}

/**
 * Write the guidance file atomically as a fresh regular file (the plugin rejects
 * symlinks and hard links). Returns whether the content changed.
 */
export function writeAgentGuidance(cfg: KanbanAgentGuidanceConfig, baseUrl?: string): { path: string; changed: boolean } | null {
  if (!cfg.file || !path.isAbsolute(cfg.file)) return null;
  const text = renderAgentGuidance(cfg, baseUrl);
  let current: string | undefined;
  try { current = fs.readFileSync(cfg.file, 'utf8'); } catch { /* missing */ }
  if (current === text) return { path: cfg.file, changed: false };
  fs.mkdirSync(path.dirname(cfg.file), { recursive: true, mode: 0o700 });
  const tmp = `${cfg.file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, cfg.file);
  return { path: cfg.file, changed: true };
}
