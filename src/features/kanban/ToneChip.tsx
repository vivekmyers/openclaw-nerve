import type { ReactNode } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Ban, CheckCircle2, CircleDashed, CircleSlash, Flame, XCircle, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { TaskOutcomeKind, TaskPriority } from './types';
import './tone-chip.css';

export type Tone = 'good' | 'warn' | 'bad' | 'hot' | 'quiet';
type Look = { tone: Tone; icon: LucideIcon };

const OUTCOME_LOOK: Record<TaskOutcomeKind, Look> = {
  success: { tone: 'good', icon: CheckCircle2 },
  partial: { tone: 'warn', icon: CircleDashed },
  failure: { tone: 'bad', icon: XCircle },
  refusal: { tone: 'bad', icon: Ban },
  'no-result': { tone: 'quiet', icon: CircleSlash },
};

const PRIORITY_LOOK: Record<TaskPriority, Look | null> = {
  critical: { tone: 'bad', icon: Flame },
  high: { tone: 'hot', icon: ArrowUp },
  normal: null,
  low: { tone: 'quiet', icon: ArrowDown },
};

export function WorkboardPriorityChip({ priority }: { priority: string }) {
  const normalized = priority === 'urgent' ? 'critical' : priority;
  const look = PRIORITY_LOOK[normalized as TaskPriority];
  const label = priority.charAt(0).toUpperCase() + priority.slice(1);
  if (!look) return <span>{label}</span>;
  return <ToneChip {...look} data={{ 'data-priority': priority }}>{label}</ToneChip>;
}

export function outcomeLook(kind: TaskOutcomeKind): Look {
  return OUTCOME_LOOK[kind] ?? { tone: 'quiet', icon: AlertTriangle };
}

export function priorityLook(priority: TaskPriority): Look | null {
  return PRIORITY_LOOK[priority];
}

/** A status word with its icon and colour, so Success / High / Failed read at a glance. */
export function ToneChip({ tone, icon: Icon, children, className, title, data }: {
  tone: Tone; icon: LucideIcon; children: ReactNode; className?: string; title?: string; data?: Record<string, string>;
}) {
  return (
    <span className={cn('tone-chip shrink-0', className)} data-tone={tone} title={title} {...data}>
      <Icon aria-hidden="true" className="tone-chip-icon" strokeWidth={2.25} />
      <span>{children}</span>
    </span>
  );
}
