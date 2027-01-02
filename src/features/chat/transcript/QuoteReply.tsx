import { useContext, useEffect, useState, type RefObject } from 'react';
import { Reply } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { replyContext, selectedWords, type MessageAction } from '../messageActions';
import { ComposeLocked } from './env';

/** The whole range must be in one rendered passage, not work, attachments, memories or controls. */
function passage(root: HTMLElement) {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const body = element?.closest('.turn-ask > .markdown-content, .turn-body > .markdown-content, .turn-body > p.whitespace-pre-wrap');
  if (!body || body.closest('.transcript') !== root) return;
  const controls = 'button, input, textarea, [contenteditable], [role="button"], .code-lang';
  if (element?.closest(controls)) return;
  if (common instanceof Element) {
    for (const control of common.querySelectorAll(controls)) if (range.intersectsNode(control)) return;
  }
  const message = body.closest('.turn-head, .turn-answer');
  const tools = message?.querySelector<HTMLElement>(':scope > .turn-message-tools');
  const sender = tools?.dataset.replySender;
  if (sender === undefined) return;
  const text = selectedWords(body);
  if (text) return { body, sender, text, range };
}

interface QuoteReplyProps {
  transcript: RefObject<HTMLDivElement | null>;
  onCompose: (action: MessageAction) => void;
}

export function QuoteReply(props: QuoteReplyProps) {
  // Drop the selection when a question, command or recording takes over the field.
  return useContext(ComposeLocked) ? null : <SelectionAction {...props} />;
}

/** One listener for the transcript. Moving the selection never redraws its turns. */
function SelectionAction({ transcript, onCompose }: QuoteReplyProps) {
  const [picked, setPicked] = useState<{
    body: Element; sender: string; text: string; left: number; top: number; below: boolean;
  }>();
  useEffect(() => {
    const root = transcript.current!;
    const doc = root.ownerDocument;
    const update = () => {
      const current = passage(root);
      if (!current) return setPicked(undefined);
      const { body, sender, text, range } = current;
      const rect = range.getBoundingClientRect?.() ?? body.getBoundingClientRect();
      const bounds = root.getBoundingClientRect();
      const viewport = root.closest('.chat-scroll')?.getBoundingClientRect();
      const below = rect.top < (viewport?.top ?? 0) + 56;
      const top = (below ? Math.min(rect.bottom, (viewport?.bottom ?? window.innerHeight) - 56) : rect.top) - bounds.top;
      setPicked({ body, sender, text, left: rect.left + rect.width / 2 - bounds.left, top, below });
    };
    doc.addEventListener('selectionchange', update);
    return () => doc.removeEventListener('selectionchange', update);
  }, [transcript]);

  const open = Boolean(picked);
  useEffect(() => {
    if (!open) return;
    const doc = transcript.current!.ownerDocument;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault(); // Dismiss the action, don't also stop a running reply.
      setPicked(undefined);
    };
    doc.addEventListener('keydown', dismiss);
    return () => doc.removeEventListener('keydown', dismiss);
  }, [open, transcript]);

  if (!picked) return null;
  return (
    <Button size="small" className="turn-quote-reply" data-below={picked.below || undefined}
      style={{ top: picked.top, left: `clamp(72 * var(--u), ${picked.left}px, 100% - 72 * var(--u))` }}
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        // selectionchange is asynchronous. A stale action must never fall back to a whole message.
        const current = passage(transcript.current!);
        setPicked(undefined);
        if (!current || current.body !== picked.body || current.sender !== picked.sender || current.text !== picked.text) return;
        current.body.ownerDocument.getSelection()?.removeAllRanges();
        onCompose({ kind: 'reply', reply: replyContext(current.sender, current.text, 'selection') });
      }}>
      <Reply aria-hidden="true" /> Quote reply
    </Button>
  );
}
