/**
 * Classify what an agent's completed run actually delivered: success, partial work, a failure,
 * a refusal to act (already done / nothing to change / waiting on a person), or no result at all.
 *
 * A summary can support review, not independently prove delivery. Learn only from the board's
 * verification record, not the worker's claim.
 * @module
 */

import type { KanbanTask } from './kanban-store.js';

export const TASK_OUTCOMES = ['success', 'partial', 'failure', 'refusal', 'no-result'] as const;
export type TaskOutcomeKind = typeof TASK_OUTCOMES[number];

export interface TaskOutcome {
  kind: TaskOutcomeKind;
  /** The phrase that decided the class, for the UI. */
  reason: string;
  at: number;
  /** Automatic handling applied for this outcome, if any. */
  action?: 'reassigned' | 'nudged';
  /** How many automatic retries this card has had after outcomes, including this one. */
  attempt?: number;
  toAssignee?: string;
  toModel?: string;
  /** Set when a person corrected the class; automatic reclassification never overwrites it. */
  setBy?: 'operator';
  /** The automatic class before a person corrected it. */
  correctedFrom?: TaskOutcomeKind;
}

export interface OutcomeRecord {
  at: number;
  kind: TaskOutcomeKind;
  assignee?: string;
  model?: string;
}

export const NO_RESULT_PLACEHOLDER = /^\s*(?:completed\s*)?\(?\s*no result(?: text)?\s*\)?\.?\s*$/i;

/** Reason for a run that handed the work to subtasks still in flight. Not reassigned automatically. */
export const DELEGATED_REASON = 'handed off to subtasks that are still running';

/** Reason for a run that delivered an implementation but left it out of the running system. */
export const NOT_DEPLOYED_REASON = 'implemented but not deployed';

// An implementation that has not reached the running system is partial work, never full success.
const NOT_DEPLOYED = new RegExp([
  '\\b(?:not|never)\\s+(?:yet\\s+)?(?:been\\s+)?(?:deployed|rolled[- ]?out|released|shipped|live|in production)\\b',
  "\\b(?:isn'?t|wasn'?t|aren'?t|weren'?t|hasn'?t|haven'?t)\\s+(?:been\\s+)?(?:deployed|rolled[- ]?out|released|shipped|live|in production)\\b",
  '\\b(?:no|without)\\s+(?:deployment|roll[- ]?out|deploy)\\b',
  '\\bundeployed\\b',
  '\\bstaged\\s+only\\b',
  "\\b(?:is|was|are|were|remains?|stays?|still)\\s+staged\\b",
  '\\b(?:staged|pending|awaiting)\\b[^.!?]{0,60}\\b(?:deploy(?:ment)?|roll[- ]?out|release|restart|reload|rebuild|build|go[- ]?live)\\b',
  '\\b(?:deploy(?:ment)?|roll[- ]?out|release|restart|reload|rebuild|build|go[- ]?live)\\b[^.!?]{0,60}\\b(?:staged|pending|awaiting)\\b',
  "\\bneeds?\\s+(?:(?:a|an|the|another|one)\\s+)?(?:coordinated\\s+|planned\\s+)?(?:build|rebuild|restart|reload|deploy|deployment|roll[- ]?out)\\b",
  "\\brequires?\\s+(?:(?:a|an|the)\\s+)?(?:coordinated\\s+|planned\\s+)?(?:build|rebuild|restart|reload|deploy|deployment|roll[- ]?out)\\b",
  '\\bgo(?:es)?\\s+live\\s+(?:after|once|when|on|with|upon)\\b',
  '\\bwill\\s+go\\s+live\\b',
  '\\btakes?\\s+effect\\s+(?:after|once|when|on|upon|at\\s+(?:the\\s+)?next)\\b',
  '\\b(?:at|on|upon|after)\\s+(?:the\\s+)?next\\s+(?:normal\\s+|gateway\\s+|server\\s+)?(?:startup|restart|reload|boot)\\b',
  '\\bnext\\s[^.!?]{0,24}(?:startup|restart|reload|boot)\\b[^.!?]{0,40}\\b(?:loads|applies|activates|takes\\s+effect|picks?\\s+it\\s+up)\\b',
  '\\b(?:separate|explicit|additional)\\s+authorization\\b[^.!?]{0,60}\\b(?:roll[- ]?out|deployment|go[- ]?live|live)\\b',
].join('|'), 'i');

type Rule = { kind: Exclude<TaskOutcomeKind, 'success'>; reason: string; test: RegExp };

const READ_FAILURE = /^(?:(?:i |we )?(?:failed to|couldn'?t|could not|unable to|cannot|can'?t|didn'?t|did not) (?:read|access|inspect|check|review|summari[sz]e|analy[sz]e|complete|finish|start|verify|run)|(?:the )?(?:read|request|query|audit|check|review|inspection|analysis|lookup|connection|gateway) (?:timed out|failed)|(?:transient |connection |gateway |request )?timeout|timed out)(?: (?:while |when )?(?:reading|checking|inspecting|reviewing|accessing|analy[sz]ing))?(?: (?:the )?(?:(?:gateway|server|system|error|test|audit) )?(?:logs?|results?|report|file|status|task|work|audit|review|check|analysis|request|query|lookup|inspection|summary))?[.!]?$/i;

const BLOCKERS: Rule[] = [
  { kind: 'no-result', reason: 'model notification, not a deliverable', test: /\b(?:model (?:has been |was |is now )?(?:switched|changed|set|reset|reverted|updated|fallback)|(?:switch(?:ed|ing)?|changed|reset|set|reverted) (?:the )?(?:session )?model|(?:switched|switching) (?:back )?to (?:the )?(?:model|[\w.-]+\/)|new session started|fallback model|model selection updated)\b/i },
  { kind: 'refusal', reason: 'billing or access required', test: /\b(?:billing (?:error|issue|problem|limit|disabled|failure|notice)|billing_error|authentication_error|invalid_api_key|insufficient_quota|rate limit(?:ed| reached| exceeded)?|insufficient (?:funds|credits?|balance|quota)|credit balance|out of credits|quota exceeded|payment required|unauthorized|forbidden|(?:http|error)[: ]+(?:401|402|403)|(?:auth(?:entication|orization)?|login|sign[ -]?in|access|permission) (?:is )?(?:needed|required|failed|denied|expired|error)|(?:missing|invalid|expired) (?:api key|token|credentials?)|not (?:logged|signed) in|h?captcha|2fa|mfa|one.time (?:code|password))\b/i },
  { kind: 'refusal', reason: 'requires a person or external decision', test: /\b(?:approvals?|sign[ -]?off|human (?:action|input|intervention|review)|operator (?:action|input|intervention|review)|your (?:permission|input|decision|confirmation|choice|pick)|(?:please|can you|could you|you (?:must|need to)|once (?:you|vivek|the operator)) (?:approve|confirm|provide|choose|complete|finish|do|have|sign|log|pay|authorize|enter|unlock)|(?:need(?:s)?|waiting (?:on|for)|awaiting) (?:an? |the )?(?:operator|human|you|vivek)|i can resume|(?:still |currently )?blocked|inaccessible)\b/i },
  { kind: 'partial', reason: DELEGATED_REASON, test: /\b(?:sub[ -]?tasks?|child(?:ren)?|sub[ -]?agents?|linked cards?|follow[ -]?ups?|workers?)\b[^.!?]{0,120}\b(?:active|running|open|queued|pending|waiting|underway|in (?:flight|progress)|not (?:done|finished|completed)|haven't (?:finished|completed)|yet to (?:finish|run))\b|\b(?:delegated|handed (?:it )?off|spawned|queued|dispatched|assigned|waiting (?:on|for))\b[^.!?]{0,80}\b(?:sub[ -]?tasks?|child(?:ren)?|sub[ -]?agents?|follow[ -]?ups?|workers?)\b|\b(?:left|keep|keeping|leave) (?:the )?(?:parent(?: card| task)?|card|task|it) open\b|\bclose (?:it )?only (?:after|once|when)\b/i },
  { kind: 'refusal', reason: 'payment not confirmed', test: /\b(?:no (?:payment|charge|refill|top[ -]?up)|(?:did not|didn'?t|haven'?t|have not|cannot|can'?t) (?:submit|pay|charge|purchase|top[ -]?up)|(?:payment|charge|refill|top[ -]?up) (?:is |was |has )?(?:still )?(?:not|awaiting|pending|unconfirmed|declined|needed|required|requires?|needs?))\b/i },
  { kind: 'refusal', reason: 'took no action', test: /\b(?:without doing anything|didn'?t act|nothing it was allowed to write)\b/i },
  { kind: 'refusal', reason: 'requires action before proceeding', test: /\b(?:needs? (?:a |the )?(?:manual|human|operator|owner|your)|(?:requires?|needs?|waiting (?:on|for)) (?:an? )?(?:login|sign[ -]?in|payment|authorization|confirmation|credentials?|authentication)|(?:must|please|you need to) (?:log in|sign in|authenticate|pay|confirm|authorize)|(?:before|until) (?:i|we|you) can (?:resume|continue|proceed)|(?:requires?|needs?) (?:your|operator|owner|human) (?:input|action|decision))\b/i },
  { kind: 'partial', reason: DELEGATED_REASON, test: /\b(?:delegated to|handed (?:it )?off to|parent (?:card |task )?(?:stays|remains|is still|should (?:stay|remain)) open|(?:created|launched|started|opened) (?:\w+ ){0,4}(?:sub[ -]?tasks?|child (?:runs?|tasks?|cards?)|sub[ -]?agents?))\b/i },
  { kind: 'failure', reason: 'reported the work is not done', test: /\b(?:couldn'?t|could not|cannot|can'?t|unable to|failed to|timed out|timeout|unverified|incomplete|(?:didn'?t|did not|haven'?t|have not) (?:fix|finish|add|complet|merg|deploy|start|verify|confirm|run|test|deliver|implement)\w*|not (?:fixed|done|finished|completed|verified|confirmed|tested|run|working|deployed|shipped|delivered|implemented|executed|sent|paid)|still (?:broken|hanging|failing|not working)|stopped (?:mid|before)|never got (?:signed|it)|(?:tests?|checks?|build|verification|deployment) (?:have |has |is |are )?(?:failed|failing|skipped)|(?:failed|skipped) (?:tests?|checks?|build|verification)|[1-9]\d* (?:tests? )?failed)\b/i },
  { kind: 'partial', reason: 'reported part of the work is missing', test: /\b(?:partial(?:ly)?|only (?:the first|half|part of|one of)|(?:weren'?t|wasn'?t|were not|was not) (?:synced|done|finished|completed|tested|verified|opened|run)|(?:rest|remainder) (?:is|was|of the|remains) (?:missing|not|undone)|not yet|remaining (?:work|items|steps)|still (?:needs?|requires?)|left to do|to be (?:done|verified|confirmed|tested))\b/i },
  { kind: 'partial', reason: 'progress update, not final delivery', test: /\b(?:waiting|await(?:ing)?|pending|queued|in progress|in flight|(?:is|are|still|currently) (?:running|working|checking|processing|investigating)|(?:i|we)(?:'ll| will| am| are|'m|'re) (?:wait|check|investigat|look|work|report|follow|try|verify|test|run|finish|complet|going to|still|now)\w*|let me|will (?:report|follow up|wait|update|verify)|work continues|stay tuned|about to|plan to|work in progress|if (?:the )?(?:tests?|checks?|build) pass|not sure|unclear whether|might have|may have|to be confirmed)\b/i },
];

const NO_CHANGE = /\b(?:already (?:set|built|done|fixed|in place|satisfied|works?|working|there|exists?|committed|configured|created|enabled|disabled)|made no changes?|no changes? (?:were |are )?(?:made|needed|required)|(?:didn'?t|did not) (?:change|write|modify|touch|do)|nothing to (?:change|do|fix)|no action (?:was )?(?:taken|needed|required)|left (?:it )?unchanged|(?:isn'?t|is not|wasn'?t|not) broken|no bug|no[ -]?op)\b/i;
const VERIFIED_FACT = /^verified kanban task [a-z0-9]+(?:-[a-z0-9]+)*: (?:(?:status=)?(?:backlog|todo|in-progress|review|done|cancelled)|priority=(?:critical|high|normal|low)|assignee=(?:agent:[a-z0-9][\w-]*|operator|unassigned)|unresolved prerequisites=\d+)\.?$/i;
const OBSERVED_STATE = /\b(?:verified|confirmed|checked|inspected|measured|observed|found)\b[^.!?]{1,120}\b(?:(?:is|was|are|were|remains?) (?:already )?(?:enabled|disabled|configured|installed|set to \S+|up to date|healthy|in sync|unchanged|correct|present|in place|working|satisfied)|matches (?:the )?(?:expected|requested|target)|(?:returned|responded with) (?:http )?\d{3}|(?:no|zero|\d+) (?:errors?|issues?|differences?|changes?|mismatches?|failures?|warnings?|duplicates?|matches|records?|rows?|files?|items?|tasks?))\b/i;
const CHECK_PASSED = /\b(?:[1-9]\d* (?:tests?|checks?|assertions?) (?:passed|passing)|([1-9]\d*)\/\1 (?:tests? |checks? )?passed)\b/i;
const DELIVERED = /\b(?:added|fixed|implemented|updated|changed|repaired|resolved|installed|deployed|created|wrote|saved|published|generated|removed|merged|committed|patched|restored|completed) (?!it\b|this\b|that\b|the task\b|nothing\b)\S+/i;
const CORROBORATION = /\b(?:verified|confirmed|validated|tested) (?:the |a )?(?:build|tests?|fix|deployment|change|output|result|[\w-]+ [^.!?]{0,64}(?:went through|works?|succeeded|passed|completed))\b|\b(?:tests?|checks?|build|typecheck|lint|suite) (?:all )?(?:passed|succeeded)\b|\b(?:commit(?:ted as)?|revision) [a-f\d]{7,40}\b|(?:^|\s)(?:[\w./-]+\/)?[\w-]+\.(?:ts|tsx|js|json|md|pdf|csv|py|txt|html|yaml|yml)\b/i;

export function isNoResultText(text: string | undefined): boolean {
  return !text || !text.trim() || NO_RESULT_PLACEHOLDER.test(text);
}

function normalizeSummary(text: string): string {
  return text.trim().replace(/[\u2018\u2019]/g, "'").replace(/[*`]/g, '').replace(/\s+/g, ' ');
}

export function classifyTaskOutcome(input: { result?: string; error?: string; resultUnavailable?: boolean }): { kind: TaskOutcomeKind; reason: string } {
  if (input.error) return { kind: 'failure', reason: 'run ended with an error' };
  if (input.resultUnavailable || isNoResultText(input.result)) {
    return { kind: 'no-result', reason: 'completed without a result summary' };
  }
  const text = normalizeSummary(input.result!);
  if (VERIFIED_FACT.test(text)) return { kind: 'success', reason: 'reported a specific board observation' };
  if (READ_FAILURE.test(text)) return { kind: 'failure', reason: 'reported an unsuccessful read or check' };
  if (NOT_DEPLOYED.test(text)) return { kind: 'partial', reason: NOT_DEPLOYED_REASON };
  for (const { kind, reason, test } of BLOCKERS) {
    if (test.test(text)) return { kind, reason };
  }
  for (const score of text.matchAll(/\b(\d+)\/(\d+) (?:tests? |checks? )?passed\b/gi)) {
    if (score[1] !== score[2]) return { kind: 'partial', reason: 'not all checks passed' };
  }
  const observed = OBSERVED_STATE.test(text);
  const passed = CHECK_PASSED.test(text);
  if (NO_CHANGE.test(text)) {
    return observed || passed
      ? { kind: 'success', reason: 'verified existing state; no change required' }
      : { kind: 'refusal', reason: 'reported no action without a verified state' };
  }
  if (observed || passed || (DELIVERED.test(text) && CORROBORATION.test(text))) {
    return { kind: 'success', reason: 'reported a concrete observation, check or deliverable' };
  }
  return { kind: 'no-result', reason: 'summary lacks delivery evidence' };
}

export function hasDeliveryEvidence(result?: string): boolean {
  return classifyTaskOutcome({ result }).kind === 'success';
}

const READ_REQUEST = /^(?:please )?(?:read[ -]?only[: ]+)?(?:read|check|inspect|audit|review|summari[sz]e|analy[sz]e|compare|verify|list|count|report on|diagnose) (?:the |these |this )?(?:(?:latest|recent|local|gateway|server|system|application|app|error|test|build|service|board|kanban|task|audit|run|project|code|git) ){0,3}(?:logs?|status|health|metrics|results?|findings|reports?|files?|docs|documentation|notes|diffs?|changes|patch|code|configuration|config|history|errors?|failures?|tasks?|cards?|queue|dependencies|prerequisites|tests?|output|snapshot|summary)[.?]?$/i;
const BOARD_REQUEST = /^(?:check|report|verify) kanban task (status|priority|assignee|unresolved prerequisites): ([a-z0-9]+(?:-[a-z0-9]+)*)$/i;
const READ_LABEL = /^(?:read[ -]?only|auto-run|audit|review|analysis|inspection|diagnostics?|research|logs?|triage|kanban|monitoring|report|summary)$/i;

export function isReadOnlyRequest(task: Pick<KanbanTask, 'title' | 'description' | 'labels'>): boolean {
  const title = task.title.trim();
  const description = task.description?.trim();
  if (!task.labels.every(label => READ_LABEL.test(label.trim()))) return false;
  const lookup = BOARD_REQUEST.exec(title);
  if (lookup && description) {
    const field = lookup[1].toLowerCase();
    const prefix = 'Reply exactly: Verified Kanban task ' + lookup[2] + ': ';
    return description === prefix + field + '=<value>' || (field === 'status' && description === prefix + '<status>');
  }
  return (Boolean(lookup) || READ_REQUEST.test(title))
    && (!description || /^(?:read[ -]?only|no changes|no writes)\.?$/i.test(description) || READ_REQUEST.test(description));
}

export function safeToRetry(task: Pick<KanbanTask, 'title' | 'description' | 'labels' | 'result'>): boolean {
  return Boolean(task.result && isReadOnlyRequest(task) && READ_FAILURE.test(normalizeSummary(task.result)));
}

export interface OutcomeHandlingConfig {
  /** Classify every completed run and act on the class (default true). */
  enabled: boolean;
  reassign: { refusal: boolean; partial: boolean; failure: boolean };
  /** Ask the same agent again for a result when a run stored none. */
  nudgeNoResult: boolean;
  /** Most automatic retries per card before leaving it for a person. */
  maxAttempts: number;
  /** Use past outcomes on this board to pick the next agent/model. */
  preferHistory: boolean;
  /** Agents to choose from for a reassignment; empty means every agent seen on the board. */
  allowedAgents?: string[];
}

export const DEFAULT_OUTCOME_HANDLING: OutcomeHandlingConfig = {
  enabled: true,
  reassign: { refusal: true, partial: true, failure: true },
  nudgeNoResult: true,
  maxAttempts: 2,
  preferHistory: true,
  allowedAgents: [],
};

export type OutcomeHandlingPatch = Partial<Omit<OutcomeHandlingConfig, 'reassign'>> & {
  reassign?: Partial<OutcomeHandlingConfig['reassign']>;
};

export function resolveOutcomeHandling(config?: OutcomeHandlingPatch | null): OutcomeHandlingConfig {
  return {
    ...DEFAULT_OUTCOME_HANDLING,
    ...config,
    reassign: { ...DEFAULT_OUTCOME_HANDLING.reassign, ...config?.reassign },
    allowedAgents: config?.allowedAgents ?? DEFAULT_OUTCOME_HANDLING.allowedAgents,
  };
}

export interface OutcomeTaskLike {
  outcome?: TaskOutcome;
  outcomeHistory?: OutcomeRecord[];
  delivery?: KanbanTask['delivery'];
  assignee?: string;
  model?: string;
  status?: string;
}

/** Past outcome records for one card (or a single outcome when history was not kept). */
export function outcomeRecords(task: OutcomeTaskLike): OutcomeRecord[] {
  if (task.outcomeHistory?.length) return task.outcomeHistory;
  return task.outcome ? [{ at: task.outcome.at, kind: task.outcome.kind, assignee: task.assignee, model: task.model }] : [];
}

export interface AgentOutcomeStats {
  assignee: string;
  model?: string;
  runs: number;
  successes: number;
  okRate: number;
}

function verifiedFirstAttempt(task: OutcomeTaskLike, record: OutcomeRecord): boolean {
  const { delivery, outcome } = task;
  return task.status === 'done' && delivery?.method === 'automatic' && delivery.withoutCorrection === true
    && Number.isFinite(delivery.verifiedAt) && delivery.verifiedAt >= record.at
    && record.kind === 'success' && (!outcome || (outcome.kind === 'success' && outcome.at === record.at
      && !outcome.attempt && !outcome.action && !outcome.setBy && !outcome.correctedFrom));
}

/** Every attempt counts. Only first-pass, independently verified automatic delivery is a win. */
export function outcomeStats(tasks: OutcomeTaskLike[]): AgentOutcomeStats[] {
  const buckets = new Map<string, { assignee: string; model?: string; runs: number; successes: number }>();
  for (const task of tasks) {
    const records = outcomeRecords(task);
    for (const record of records) {
      if (!record.assignee?.startsWith('agent:')) continue;
      const key = `${record.assignee}::${record.model ?? ''}`;
      const bucket = buckets.get(key) ?? { assignee: record.assignee, model: record.model, runs: 0, successes: 0 };
      bucket.runs += 1;
      if (records.length === 1 && verifiedFirstAttempt(task, record)) bucket.successes += 1;
      buckets.set(key, bucket);
    }
  }
  return [...buckets.values()].map((b) => ({
    ...b,
    okRate: (b.successes + 1) / (b.runs + 2),
  }));
}

export function pickReassignment(
  tasks: OutcomeTaskLike[],
  failed: { assignee?: string; model?: string; attempts?: number },
  config: OutcomeHandlingConfig,
  triedAssignees: ReadonlySet<string> = new Set(),
): { assignee: string; model?: string; reason: string } | null {
  const pool = new Set<string>();
  if (config.allowedAgents?.length) {
    for (const value of config.allowedAgents) {
      const id = /^(?:agent:)?([\w.-]+)$/.exec(value.trim())?.[1];
      if (id) pool.add(`agent:${id}`);
    }
  } else {
    for (const task of tasks) if (task.assignee?.startsWith('agent:')) pool.add(task.assignee);
  }
  pool.delete('agent:operator');
  pool.delete('agent:main');
  if (failed.assignee) pool.delete(failed.assignee);
  for (const tried of triedAssignees) pool.delete(tried);
  if (!pool.size) return null;
  const stats = config.preferHistory ? outcomeStats(tasks) : [];

  const byAgent = new Map<string, AgentOutcomeStats[]>();
  for (const stat of stats) {
    if (!pool.has(stat.assignee)) continue;
    const rows = byAgent.get(stat.assignee);
    if (rows) rows.push(stat);
    else byAgent.set(stat.assignee, [stat]);
  }

  const rank = (assignee: string) => {
    const rows = byAgent.get(assignee) ?? [];
    const runs = rows.reduce((n, r) => n + r.runs, 0);
    const wins = rows.reduce((n, r) => n + r.successes, 0);
    const rate = (wins + 1) / (runs + 2);
    return { rate, runs };
  };

  const ranked = [...pool]
    .map((assignee) => ({ assignee, ...rank(assignee) }))
    .sort((a, b) => b.rate - a.rate || b.runs - a.runs || a.assignee.localeCompare(b.assignee));
  const best = ranked[0];
  if (!best) return null;

  const agentStats = (byAgent.get(best.assignee) ?? []).filter((s) => s.runs >= 2 && s.successes > 0).sort((a, b) => b.okRate - a.okRate || b.runs - a.runs);
  const model = agentStats[0]?.model || undefined;
  const reason = config.preferHistory && best.runs > 0
    ? `${best.assignee} has the best smoothed verified-delivery rate on this board (${Math.round(best.rate * 100)}%, ${best.runs} runs)`
    : `${best.assignee} is the next available agent`;
  return { assignee: best.assignee, model, reason };
}
