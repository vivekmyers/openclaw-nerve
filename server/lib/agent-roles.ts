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

export interface RouteResult {
  agentId: string | null;
  source: 'model' | 'keywords' | 'none';
  reason?: string;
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

/** Word overlap between the task and each role; the agent's own id or name in the task counts most. */
export function keywordRoute(task: string, roles: readonly AgentRole[]): RouteResult {
  const taskWords = new Set(words(task));
  let best: { id: string; score: number; hits: string[] } | null = null;
  for (const { id, role } of roles) {
    const hits = [...new Set(words(role))].filter((w) => taskWords.has(w));
    const score = hits.length + (taskWords.has(id.toLowerCase()) ? 10 : 0);
    if (score > 0 && (!best || score > best.score)) best = { id, score, hits };
  }
  return best
    ? { agentId: best.id, source: 'keywords', reason: best.hits.length ? `role mentions ${best.hits.slice(0, 4).join(', ')}` : 'named in the task' }
    : { agentId: null, source: 'none' };
}

export function buildRoutePrompt(title: string, description: string, roles: readonly AgentRole[]): string {
  const list = roles.map(({ id, role }) => `- ${id}: ${role || '(no role description)'}`).join('\n');
  return [
    'You route a task to the one agent whose role fits it best.',
    'Agents (id: role):',
    list,
    '',
    `Task title: ${title}`,
    description ? `Task description: ${description.slice(0, 1500)}` : '',
    '',
    'Answer with exactly two lines:',
    'AGENT: <one id from the list, or none>',
    'WHY: <under 15 words>',
  ].filter((l) => l !== '').join('\n');
}

export function parseRouteAnswer(text: string, ids: readonly string[]): { agentId: string | null; reason?: string } | null {
  const agent = /AGENT\s*:\s*\**\s*`?([a-z0-9_-]+)/i.exec(text)?.[1]?.toLowerCase();
  const reason = /WHY\s*:\s*(.+)/i.exec(text)?.[1]?.trim();
  if (!agent) return null;
  if (agent === 'none') return { agentId: null, reason };
  const id = ids.find((x) => x.toLowerCase() === agent);
  return id ? { agentId: id, reason } : null;
}

export interface RouteOptions {
  title: string;
  description?: string;
  agentIds: readonly string[];
  rpc?: RpcCall;
  /** `provider/model`; empty uses the routing agent's default model. */
  modelRef?: string;
  /** The agent whose one-shot run does the routing. */
  routerAgent?: string;
  timeoutMs?: number;
  readRole?: (id: string) => AgentRole;
}

export async function routeTask({
  title, description = '', agentIds, rpc, modelRef, routerAgent = 'main', timeoutMs = 12_000, readRole = readAgentRole,
}: RouteOptions): Promise<RouteResult & { roles: AgentRole[] }> {
  const roles = agentIds.map((id) => readRole(id));
  const task = `${title}\n${description}`;
  if (!title.trim() || !roles.length) return { agentId: null, source: 'none', roles };
  if (rpc) {
    try {
      const raw = await runModel(rpc, {
        sessionKey: `agent:${routerAgent}:kanban-route`, prompt: buildRoutePrompt(title, description, roles),
        modelRef, timeoutMs, what: 'Routing',
      });
      const parsed = parseRouteAnswer(raw, agentIds);
      if (parsed?.agentId) return { agentId: parsed.agentId, source: 'model', reason: parsed.reason, roles };
    } catch (err) { console.warn('[kanban-route] model unavailable, using role keywords:', (err as Error)?.message ?? err); }
  }
  return { ...keywordRoute(task, roles), roles };
}
