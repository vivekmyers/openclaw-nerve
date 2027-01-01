import type { WorkboardCard } from './workboard';
import { dagEdges, type DagEdge } from './workboardDag';

/** A dependency read off card text, from the card that must finish first to the one that waits. */
export interface InferredDep extends DagEdge {
  reason: 'mention' | 'sequence' | 'title';
}

const STEP = /\b(?:step|phase|part|stage|pass|milestone|wave)\s*#?(\d{1,2})\b|\((\d{1,2})\s*\/\s*\d{1,2}\)|\b(\d{1,2})\s*\/\s*\d{1,2}\b|^\s*(\d{1,2})[.)]\s/i;
// Capture only the phrases where the referring card must finish first.
const PHRASE = /(?<!-)\b(?:(blocks|before|unblocks|prerequisite (?:for|of))|after|depends on|dependent on|blocked by|wait(?:s|ing)? (?:on|for)|once|requires|needs|following|builds on|follow[- ]?up (?:to|of|on))\b(?!-)/gi;

function stepOf(title: string): number | undefined {
  const m = STEP.exec(title);
  const value = m && (m[1] ?? m[2] ?? m[3] ?? m[4]);
  return value ? Number(value) : undefined;
}

/** "owner/repo#12: ..." or "[Nerve] ..." or "Graph view: ..." groups cards that belong together. */
export function seriesKey(title: string): string | undefined {
  const t = title.trim();
  const m = /^([\w.-]+\/[\w.-]+#\d+)\b/.exec(t) ?? /^\[([^\]]{2,40})\]/.exec(t) ?? /^([^:]{3,48}):\s/.exec(t);
  if (!m) return undefined;
  return m[1].replace(STEP, '').replace(/\s+/g, ' ').trim().toLowerCase() || undefined;
}

export function sameOwner(a: WorkboardCard, b: WorkboardCard): boolean {
  return !a.agentId || !b.agentId || a.agentId === b.agentId;
}

function norm(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}#/]+/gu, ' ').trim();
}

/** Exact ids win (Nerve adds -2, -3, ... on slug collisions). Never guess a shared prefix. */
function idTarget(cards: readonly WorkboardCard[], token: string) {
  let prefix: WorkboardCard | null | undefined;
  for (const card of cards) {
    const id = card.id.toLowerCase();
    if (id === token) return card;
    if (token.length >= 8 && id.startsWith(token)) prefix = prefix === undefined ? card : null;
  }
  return prefix;
}

/**
 * Dependencies implied by card text, in the spirit of planner task lists that set blockedBy
 * from the plan: an explicit id of another card, another card's title after a phrase like
 * "after" or "blocks", or numbered steps in one series ("Graph: step 2" waits on "Graph: step 1").
 * Existing links and anything that would close a loop are left out.
 */
export function inferDeps(cards: readonly WorkboardCard[]): InferredDep[] {
  const out: InferredDep[] = [];
  const byId = new Map(cards.map((c) => [c.id, c]));
  const seen = new Set(dagEdges(cards).map((e) => e.from + '\n' + e.to));
  const add = (from: string, to: string, reason: InferredDep['reason']) => {
    if (from === to) return;
    const a = byId.get(from), b = byId.get(to);
    // A prerequisite between two owners asserts that one agent's work blocks another's. That is
    // a delegation/handoff decision, not a text inference, so never guess one across owners.
    if (a && b && !sameOwner(a, b)) return;
    const key = from + '\n' + to;
    if (seen.has(key) || seen.has(to + '\n' + from)) return;
    seen.add(key);
    out.push({ from, to, reason });
  };

  // Index by the first word: even a two-word title may have trailing prose after it.
  const titled = new Map<string, { card: WorkboardCard; key: string }[]>();
  for (const card of cards) {
    const key = norm(card.title).replace(/^the\s+/, '');
    if (key.length < 2) continue;
    const head = key.split(' ', 1)[0];
    (titled.get(head) ?? titled.set(head, []).get(head)!).push({ card, key });
  }

  for (const card of cards) {
    for (const text of [card.title, card.notes?.slice(0, 6000)]) {
      if (!text) continue;
      for (const phrase of text.matchAll(PHRASE)) {
        if (/(?:\bnot|\bnever|\bno longer|n['’]t)\s+$/i.test(text.slice(0, phrase.index))) continue;
        const rest = text.slice(phrase.index + phrase[0].length).replace(/^[\s:–—"'“‘`*[(]+(?:the\s+)?/i, '');
        // Match only a direct reference. An ordinary word isn't an id just because
        // it's the first eight characters of a local slug.
        const id = /^((?:(?:card|task)\s+)?#?)([a-z0-9]+(?:-[a-z0-9]+)*)(?![\p{L}\p{N}_/-])/iu.exec(rest);
        let target: WorkboardCard | null | undefined;
        if (id && (id[1] || id[2].includes('-') || /^[a-f0-9]{8,}$/i.test(id[2]))) {
          target = idTarget(cards, id[2].toLowerCase());
        }
        let reason: InferredDep['reason'] = 'mention';
        if (target === undefined) {
          reason = 'title';
          const words = norm(rest);
          let longest = 0;
          for (const other of titled.get(words.split(' ', 1)[0]) ?? []) {
            const { key } = other;
            if (key.length < longest || !(words === key || words.startsWith(key + ' '))) continue;
            // "after review of ..." does not name a card called "Review".
            if (!key.includes(' ') && words !== key && !/^[^\s]+(?:[.,;!?"'”’`)]|\s+(?:lands|finishes|completes|passes)\b)/i.test(rest)) continue;
            // Prefer the longest full title, but not if two cards share it.
            target = key.length === longest ? null : other.card;
            longest = key.length;
          }
        }
        if (!target) continue;
        if (phrase[1]) add(card.id, target.id, reason);
        else add(target.id, card.id, reason);
      }
    }
  }

  // Numbered steps inside one series: each step waits on the nearest lower step.
  const series = new Map<string, { card: WorkboardCard; step: number }[]>();
  for (const card of cards) {
    const key = seriesKey(card.title);
    const step = stepOf(card.title);
    if (!key || step === undefined) continue;
    (series.get(key) ?? series.set(key, []).get(key)!).push({ card, step });
  }
  for (const list of series.values()) {
    list.sort((a, b) => a.step - b.step || a.card.createdAt - b.card.createdAt);
    for (let i = 1; i < list.length; i++) {
      const prev = list.slice(0, i).reverse().find((item) => item.step < list[i].step);
      if (prev) add(prev.card.id, list[i].card.id, 'sequence');
    }
  }
  return dropLoops(cards, out);
}

function dropLoops(cards: readonly WorkboardCard[], deps: InferredDep[]): InferredDep[] {
  const next = new Map<string, string[]>();
  const link = (a: string, b: string) => (next.get(a) ?? next.set(a, []).get(a)!).push(b);
  for (const e of dagEdges(cards)) link(e.from, e.to);
  const reaches = (from: string, to: string) => {
    const stack = [from];
    const seen = new Set<string>();
    while (stack.length) {
      const at = stack.pop()!;
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(next.get(at) ?? []));
    }
    return false;
  };
  const kept: InferredDep[] = [];
  for (const dep of deps) {
    if (reaches(dep.to, dep.from)) continue;
    link(dep.from, dep.to);
    kept.push(dep);
  }
  return kept;
}

/** Most upstream links Auto-link attaches to one card, so a broad text match cannot bury it. */
export const MAX_PARENT_LINKS = 8;

/**
 * Parent patches to write for cards still awaiting triage: an unowned triage card gains the
 * inferred upstream cards that are not done. A card that already has an owner is being triaged
 * or delegated by someone, so it is left alone rather than silently re-parented. Pairs written
 * once before (and perhaps removed by a person since) are skipped via `applied`, and no card
 * gains more than `MAX_PARENT_LINKS` inferred parents.
 */
export function triagePatches(cards: readonly WorkboardCard[], deps: readonly InferredDep[], applied: ReadonlySet<string> = new Set()) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const patches = new Map<string, { card: WorkboardCard; parents: string[]; added: string[] }>();
  for (const dep of deps) {
    const card = byId.get(dep.to);
    const parent = byId.get(dep.from);
    if (!card || !parent || card.status !== 'triage' || parent.status === 'done') continue;
    // Sensible about triage: only a card nobody has picked up is a candidate for a new parent.
    if (card.agentId) continue;
    if (applied.has(dep.from + '>' + dep.to)) continue;
    const patch = patches.get(card.id) ?? { card, parents: [...(card.parents ?? [])], added: [] };
    if (patch.parents.includes(dep.from)) continue;
    if (patch.parents.length >= MAX_PARENT_LINKS) continue;
    patch.parents.push(dep.from);
    patch.added.push(dep.from);
    patches.set(card.id, patch);
  }
  return [...patches.values()];
}
