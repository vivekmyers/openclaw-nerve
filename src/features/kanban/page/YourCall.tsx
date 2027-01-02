import type { TaskFollowUp } from '../types';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Keycap } from '@/components/ui/Keycap';
import { TextBox } from '@/components/ui/input';
import { PanelPart, useChanges } from '@/features/workspace/panel';

const LONGEST_NOTE = 5000;

interface YourCallProps {
  /** Who gets the note, when an agent does. */
  agentName: string | null;
  /** One of its buttons is the blue one. */
  main: boolean;
  note: string;
  onNote: (note: string) => void;
  onAttachImages: (files: File[]) => Promise<void>;
  onApprove?: (followUp?: TaskFollowUp) => void | Promise<void>;
  onSendBack: (note: string) => void;
}

/** Approve the result, or send it back with what to change. The one you are about to press is blue. */
export function YourCall({ agentName, main, note, onNote, onAttachImages, onApprove, onSendBack }: YourCallProps) {
  const changes = useChanges();
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [asked, setAsked] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const written = note.trim().length > 0;
  const missing = asked && !written;
  const hint = agentName ? `Tell ${agentName} what to change` : 'Say what to change';
  const latest = useRef({ note, onSendBack });
  useEffect(() => {
    latest.current = { note, onSendBack };
  });
  const sendBack = () => {
    const said = latest.current.note.trim();
    if (said) return latest.current.onSendBack(said);
    setAsked(true);
    box.current?.focus();
  };
  // ⌘↵ pressed while images were still going up sends once they are attached, and once the page
  // has the version of the task they made, or the board would turn the note down as out of date
  const sendAfterUpload = useRef<false | 'asked' | 'ready'>(false);
  // Read through a call: a key press can change it while the paste waits for the upload
  const queued = () => sendAfterUpload.current;
  useEffect(() => {
    if (uploading || sendAfterUpload.current !== 'ready') return;
    sendAfterUpload.current = false;
    sendBack();
  });
  return (
    <PanelPart name="Your call" data-stands="review">
      <TextBox
        ref={box}
        rows={2}
        className="your-call"
        aria-label={hint}
        aria-describedby={missing ? 'your-call-missing' : undefined}
        placeholder={hint}
        invalid={missing}
        maxLength={LONGEST_NOTE}
        value={note}
        onPaste={async (event) => {
          const data = event.clipboardData;
          const files = Array.from(data.files ?? []).filter(file => file.type.startsWith('image/'));
          if (!files.length) {
            for (const item of Array.from(data.items ?? [])) {
              if (!item.type.startsWith('image/')) continue;
              const file = item.getAsFile();
              if (file) files.push(file);
            }
          }
          if (!files.length) return;
          event.preventDefault();
          if (uploading || saving || changes['aria-disabled']) return;
          sendAfterUpload.current = false;
          setUploading(true);
          setFailed(false);
          setMessage('Attaching images…');
          try {
            await onAttachImages(files);
            setMessage(files.length === 1 ? 'Image attached to task.' : 'Images attached to task.');
            if (queued() === 'asked') sendAfterUpload.current = 'ready';
          } catch (error) {
            setFailed(true);
            setMessage(error instanceof Error ? error.message : 'Could not attach the image.');
          } finally {
            if (queued() === 'asked') sendAfterUpload.current = false;
            setUploading(false);
          }
        }}
        onKeyDown={(event) => {
          // ⌘↵ or Ctrl+↵ sends back from the note; a plain ↵ stays a new line
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          if (saving || changes['aria-disabled']) return;
          if (uploading) sendAfterUpload.current = 'asked';
          else sendBack();
        }}
        onChange={(event) => onNote(event.target.value)}
      />
      {message && <p role={failed ? 'alert' : 'status'} className="type-text">{message}</p>}
      {missing && <p id="your-call-missing" role="alert" className="type-text mt-[0.5333rem] text-red-text">Say what to change first.</p>}
      <div className="mt-[0.8rem] flex gap-[0.5333rem]">
        {onApprove &&         <Button {...changes} disabled={uploading || saving} variant={main && !written ? 'main' : 'outline'} onClick={() => onApprove()}>Approve</Button>}
        {onApprove &&         <Button {...changes} disabled={uploading || saving} variant="outline" aria-expanded={adding} onClick={() => setAdding(!adding)}>Add follow-up</Button>}
        <Button
          {...changes}
          disabled={uploading || saving}
          variant={main && (written || !onApprove) ? 'main' : 'outline'}
          title="Send back (⌘↵ in the note)"
          aria-keyshortcuts="Meta+Enter"
          onClick={sendBack}
        >
          Send back
          <Keycap>⌘↵</Keycap>
        </Button>
      </div>
      {onApprove && adding && <div className="mt-3 grid gap-2">
        <TextBox rows={1} autoFocus aria-label="Follow-up title" placeholder="Follow-up title" maxLength={500} value={title} onChange={(event) => setTitle(event.target.value)} />
        <TextBox rows={2} aria-label="Follow-up description" placeholder="Description (optional)" maxLength={10000} value={description} onChange={(event) => setDescription(event.target.value)} />
        <Button {...changes} variant="main" disabled={uploading || saving || !title.trim()} onClick={async () => {
          setSaving(true);
          try { await onApprove({ title: title.trim(), description: description.trim() || undefined }); }
          finally { setSaving(false); }
        }}>Approve &amp; add follow-up</Button>
      </div>}
    </PanelPart>
  );
}
