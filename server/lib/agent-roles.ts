/**
 * Who should do a task, chosen from the agents' real role descriptions.
 * @module
 *
 * An agent's role is read from its own workspace: the `Role`, `Creature`, `Theme` and `Squad`
 * lines of IDENTITY.md, plus the `## Purpose` section of AGENTS.md when it has one. Nothing is
 * hardcoded, so a role edited in the workspace is what routing sees on the next call (files are
 * re-read when their mtime changes).
 *
 * Routing asks a small model first (one-shot `agent` run, no session left behind) and falls back
 * to word overlap between the task and each role when the model is unavailable, slow, or answers
 * with an id that is not on the list.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolveAgentWorkspace } from './agent-workspace.js';
import { runModel } from './attention-summaries.js';

type RpcCall = Parameters<typeof runModel>[0];

export interface AgentRole {
  id: string;
  /** One paragraph, at most {@link ROLE_MAX_CHARS}. Empty when the workspace says nothing. */
  role: string;
}

/** A runner-up the router also weighed, with the same short reason the pick carries. */
export interface RouteAlternative {
  agentId: string;
  reason?: string;
}

export interface RouteResult {
  agentId: string | null;
  source: 'model' | 'keywords' | 'none';
  reason?: string;
  /** How sure the router is of `agentId`, from 0 (a guess) to 1 (certain). The picker preselects only at or above its threshold. */
  confidence: number;
  /** The runner-up ("top two"), best first, never repeating `agentId`. The picker shows the first one. */
  alternatives: RouteAlternative[];
}

/** Confidence a role-word fallback carries: a real match, but not a model's judgement. */
export const KEYWORD_CONFIDENCE = 0.5;

/** Confidence assumed when the model names an agent but writes no CONFIDENCE line. */
export const MODEL_CONFIDENCE_DEFAULT = 1;

/** An attachment on the card, named for the route model; only the name and type are routed, not the bytes. */
export interface RouteAttachment {
  name: string;
  mime?: string;
}

export const ROLE_MAX_CHARS = 600;
const IDENTITY_FIELDS = ['role', 'creature', 'theme', 'squad', 'purpose', 'domain', 'specialty'];

const cache = new Map<string, { key: string; role: string }>();

function fileStamp(file: string): string {
  try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; }
}

function readText(file: string): string {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

/** The role lines of an IDENTITY.md (`- Role: ...`), in file order. */
export function identityRole(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*[-*]\s*\**([A-Za-z ]+?)\**\s*:\s*(.+)$/.exec(line);
    if (m && IDENTITY_FIELDS.includes(m[1].trim().toLowerCase())) out.push(m[2].trim().replace(/`/g, ''));
  }
  return out;
}

/** The body of the first `## Purpose` (or `## Role`) section of an AGENTS.md. */
export function purposeSection(text: string): string {
  const cleaned = text.replace(/<!--[\s\S]*?-->/g, '');
  const m = /^##\s+(?:Purpose|Role|Mission|What I do)\b[^\n]*\n([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/im.exec(cleaned);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

export function composeRole(identity: string, agents: string): string {
  const parts = [...identityRole(identity), purposeSection(agents)]
    .join('. ').replace(/\*\*/g, '').split(/\.\s+/).map((p) => p.trim().replace(/\.$/, '')).filter(Boolean);
  const unique = parts.filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i);
  const joined = unique.join('. ').replace(/\s+/g, ' ').trim();
  return joined.length > ROLE_MAX_CHARS ? `${joined.slice(0, ROLE_MAX_CHARS - 1)}…` : joined;
}

/** One agent's role, from its workspace; cached until a source file changes. */
export function readAgentRole(agentId: string, resolve = resolveAgentWorkspace): AgentRole {
  let root: string;
  try { root = resolve(agentId).workspaceRoot; } catch { return { id: agentId, role: '' }; }
  const identityFile = path.join(root, 'IDENTITY.md');
  const agentsFile = path.join(root, 'AGENTS.md');
  const key = `${root}|${fileStamp(identityFile)}|${fileStamp(agentsFile)}`;
  const hit = cache.get(agentId);
  if (hit?.key === key) return { id: agentId, role: hit.role };
  const role = composeRole(readText(identityFile), readText(agentsFile));
  cache.set(agentId, { key, role });
  return { id: agentId, role };
}

const STOP = new Set(('a an and are as at be by for from has have in into is it its of on or that the this to was were will with '
  + 'should would could can not no do does did all any auto based new make use using via per up out so than then also only '
  + 'agent agents openclaw specialist vivek work task tasks s1 s2 s3 s4 s5').split(' '));

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}

/** How many roles use each word, so a word a role shares with every other role counts little. */
function documentFrequency(roles: readonly AgentRole[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const { role } of roles) {
    for (const w of new Set(words(role))) df.set(w, (df.get(w) ?? 0) + 1);
  }
  return df;
}

/**
 * Word overlap between the task and each role; the agent's own id or name in the task counts most.
 * A word only a few roles use is worth more than one they all share, so a role that names the
 * task's specific system beats one that matches only generic words. A coordinator (coordinatorIds)
 * is chosen only when no specialist scores at all, so routing does not fall back to the door while
 * a fitting specialist exists.
 */
export function keywordRoute(task: string, roles: readonly AgentRole[], coordinatorIds: readonly string[] = []): RouteResult {
  const taskWords = new Set(words(task));
  const df = documentFrequency(roles);
  const coordinators = new Set(coordinatorIds.map((id) => id.toLowerCase()));
  type Scored = { id: string; score: number; hits: string[] };
  const scored: Scored[] = [];
  for (const { id, role } of roles) {
    const hits = [...new Set(words(role))].filter((w) => taskWords.has(w));
    const overlap = hits.reduce((sum, w) => sum + 1 / Math.sqrt(df.get(w) ?? 1), 0);
    const score = overlap + (taskWords.has(id.toLowerCase()) ? 10 : 0);
    if (score > 0) scored.push({ id, score, hits });
  }
  // Highest score first; a stable sort keeps the roster's order on a tie.
  scored.sort((a, b) => b.score - a.score);
  const isCoordinator = (id: string) => coordinators.has(id.toLowerCase());
  const best = scored[0];
  const chosen = best && isCoordinator(best.id) ? scored.find((c) => !isCoordinator(c.id)) ?? best : best;
  if (!chosen) return { agentId: null, source: 'none', confidence: 0, alternatives: [] };
  const reasonOf = (c: Scored) => (c.hits.length ? `role mentions ${c.hits.slice(0, 4).join(', ')}` : 'named in the task');
  return {
    agentId: chosen.id,
    source: 'keywords',
    reason: reasonOf(chosen),
    confidence: KEYWORD_CONFIDENCE,
    alternatives: scored.filter((c) => c.id !== chosen.id).slice(0, 1).map((c) => ({ agentId: c.id, reason: reasonOf(c) })),
  };
}

/** The text inside parentheses in the task, e.g. a "(Nerve UI bug)" hint the operator added. */
export function parentheticalHints(...texts: readonly string[]): string[] {
  const out: string[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(/\(([^()]+)\)/g)) {
      const hint = m[1].replace(/\s+/g, ' ').trim();
      if (hint && !out.includes(hint)) out.push(hint);
    }
  }
  return out;
}

/** The parts of a card the route model sees besides the title and each role. */
export interface RoutePromptContext {
  attachments?: readonly RouteAttachment[];
  /** The coordinator(s) that answer only when no specialist fits. */
  coordinatorIds?: readonly string[];
}

export function buildRoutePrompt(title: string, description: string, roles: readonly AgentRole[], context: RoutePromptContext = {}): string {
  const list = roles.map(({ id, role }) => `- ${id}: ${role || '(no role description)'}`).join('\n');
  const hints = parentheticalHints(title, description);
  const attachments = (context.attachments ?? []).map((a) => (a.mime ? `${a.name} (${a.mime})` : a.name));
  const coordinators = (context.coordinatorIds ?? []).map((id) => id.toLowerCase());
  const rules = [
    'Prefer the specialist whose role names the specific system, product or file the task is about.',
  ];
  if (coordinators.length) {
    rules.push(`Choose a coordinator (${coordinators.join(', ')}) only when no specialist fits.`);
  }
  return [
    'You route a task to the one agent whose role fits it best.',
    ...rules,
    'Agents (id: role):',
    list,
    '',
    `Task title: ${title}`,
    description ? `Task description: ${description.slice(0, 1500)}` : '',
    hints.length ? `Task hints: ${hints.join('; ')}` : '',
    attachments.length ? `Task attachments: ${attachments.join('; ')}` : '',
    '',
    'Answer with exactly four lines:',
    'AGENT: <the best id from the list, or none>',
    'ALT: <the next best id from the list, or none>',
    'CONFIDENCE: <how sure you are of AGENT, a whole number from 0 to 100>',
    'WHY: <under 15 words>',
  ].filter((l) => l !== '').join('\n');
}

/** What the model answered: the pick, an optional runner-up and confidence, and its short reason. */
export interface ParsedRoute {
  agentId: string | null;
  alternative?: string;
  confidence?: number;
  reason?: string;
}

export function parseRouteAnswer(text: string, ids: readonly string[]): ParsedRoute | null {
  const agent = /AGENT\s*:\s*\**\s*`?([a-z0-9_-]+)/i.exec(text)?.[1]?.toLowerCase();
  if (!agent) return null;
  const reason = /WHY\s*:\s*(.+)/i.exec(text)?.[1]?.trim();
  const altRaw = /ALT\s*:\s*\**\s*`?([a-z0-9_-]+)/i.exec(text)?.[1]?.toLowerCase();
  const alternative = altRaw ? ids.find((x) => x.toLowerCase() === altRaw) : undefined;
  const confRaw = /CONFIDENCE\s*:\s*\**\s*`?(\d{1,3})/i.exec(text)?.[1];
  const confidence = confRaw === undefined ? undefined : Math.min(100, Number(confRaw)) / 100;
  if (agent === 'none') return { agentId: null, alternative, confidence, reason };
  const id = ids.find((x) => x.toLowerCase() === agent);
  return id ? { agentId: id, alternative: alternative && alternative !== id ? alternative : undefined, confidence, reason } : null;
}

export interface RouteOptions {
  title: string;
  description?: string;
  /** Attachment names (and, when known, types) shown to the route model. */
  attachments?: readonly RouteAttachment[];
  agentIds: readonly string[];
  rpc?: RpcCall;
  /** `provider/model`; empty uses the routing agent's default model. */
  modelRef?: string;
  /** The agent whose one-shot run does the routing. */
  routerAgent?: string;
  /** Agents used only when no specialist fits; the goal coordinator by default. */
  coordinatorIds?: readonly string[];
  timeoutMs?: number;
  readRole?: (id: string) => AgentRole;
}

/**
 * The single runner-up to sit beside the pick: the model's own ALT when it named one, else the
 * best role-word match that is not the pick.
 */
function runnerUp(pick: string, modelAlt: string | undefined, keyword: RouteResult): RouteAlternative[] {
  if (modelAlt && modelAlt !== pick) return [{ agentId: modelAlt }];
  const next = keyword.agentId && keyword.agentId !== pick
    ? { agentId: keyword.agentId, reason: keyword.reason }
    : keyword.alternatives.find((a) => a.agentId !== pick);
  return next ? [next] : [];
}

export async function routeTask({
  title, description = '', attachments = [], agentIds, rpc, modelRef, routerAgent = 'main',
  coordinatorIds = ['nexus'], timeoutMs = 12_000, readRole = readAgentRole,
}: RouteOptions): Promise<RouteResult & { roles: AgentRole[] }> {
  const roles = agentIds.map((id) => readRole(id));
  const coordinators = new Set(coordinatorIds.map((id) => id.toLowerCase()));
  const task = [title, description, ...attachments.map((a) => a.name)].join('\n');
  if (!title.trim() || !roles.length) return { agentId: null, source: 'none', confidence: 0, alternatives: [], roles };
  if (rpc) {
    try {
      const raw = await runModel(rpc, {
        sessionKey: `agent:${routerAgent}:kanban-route`,
        prompt: buildRoutePrompt(title, description, roles, { attachments, coordinatorIds }),
        modelRef, timeoutMs, what: 'Routing',
      });
      const parsed = parseRouteAnswer(raw, agentIds);
      if (parsed?.agentId) {
        // A coordinator answer loses to a specialist when the task names one, so the model cannot
        // fall back to the door while the role it should have picked is on the list.
        if (coordinators.has(parsed.agentId.toLowerCase())) {
          const specialist = keywordRoute(task, roles, coordinatorIds);
          if (specialist.agentId && !coordinators.has(specialist.agentId.toLowerCase())) {
            return {
              agentId: specialist.agentId, source: 'keywords', reason: `coordinator ${parsed.agentId} demoted; ${specialist.reason}`,
              confidence: specialist.confidence, alternatives: specialist.alternatives, roles,
            };
          }
        }
        const keyword = keywordRoute(task, roles, coordinatorIds);
        return {
          agentId: parsed.agentId, source: 'model', reason: parsed.reason,
          confidence: parsed.confidence ?? MODEL_CONFIDENCE_DEFAULT,
          alternatives: runnerUp(parsed.agentId, parsed.alternative, keyword), roles,
        };
      }
    } catch (err) { console.warn('[kanban-route] model unavailable, using role keywords:', (err as Error)?.message ?? err); }
  }
  return { ...keywordRoute(task, roles, coordinatorIds), roles };
}
