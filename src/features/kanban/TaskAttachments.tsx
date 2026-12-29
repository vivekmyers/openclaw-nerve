import { useCallback, useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ToolButton } from '@/components/ui/ToolButton';
import { PanelPart, useChanges } from '@/features/workspace/panel';
import type { KanbanTask } from './types';
import { attachmentUrl } from './lib/taskRequests';
import './board.css';

interface TaskAttachmentsProps {
  task: KanbanTask;
  /** Uploads the picked images and saves them on the task. */
  onAttach: (files: File[]) => Promise<void>;
  onRemove: (attachmentId: string) => Promise<void>;
}

/** Only images, so a pasted screenshot lands here and a copied cell of text does not. */
function imagesOf(list: FileList | File[] | null | undefined): File[] {
  if (!list) return [];
  return Array.from(list).filter((file) => file.type.startsWith('image/'));
}

/**
 * The images attached to a task. A screenshot is added by picker, by dropping it on the strip, or by
 * pasting it while the strip has the focus. The agent the task runs on reads them by their paths.
 */
export function TaskAttachments({ task, onAttach, onRemove }: TaskAttachmentsProps) {
  const changes = useChanges();
  const attachments = task.attachments ?? [];
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const picker = useRef<HTMLInputElement>(null);

  const take = useCallback(async (files: File[]) => {
    if (files.length === 0 || busy) return;
    setBusy(true);
    setFailed('');
    try {
      await onAttach(files);
    } catch (err) {
      setFailed(err instanceof Error ? err.message : 'The image was not attached.');
    } finally {
      setBusy(false);
    }
  }, [busy, onAttach]);

  const takeFrom = useCallback((list: FileList | File[] | null | undefined) => {
    void take(imagesOf(list));
  }, [take]);

  return (
    <PanelPart name="Images">
      <div
        className="task-attachments flex flex-wrap items-center gap-[0.6667rem] outline-none focus-visible:ring-[0.1333rem]"
        tabIndex={0}
        aria-label="Images attached to this task"
        onPaste={(event) => {
          const files = imagesOf(event.clipboardData?.files);
          if (files.length === 0) return;
          event.preventDefault();
          takeFrom(files);
        }}
        onDragOver={(event) => { event.preventDefault(); }}
        onDrop={(event) => {
          event.preventDefault();
          takeFrom(event.dataTransfer?.files);
        }}
      >
        {attachments.map((attachment) => (
          <figure key={attachment.id} className="relative">
            <img
              src={attachmentUrl(task.id, attachment.id)}
              alt={attachment.name}
              className="max-h-[6rem] max-w-[12rem] rounded-[0.4rem] border border-border"
            />
            <ToolButton
              icon={X}
              label={`Remove ${attachment.name}`}
              className="absolute -right-[0.5333rem] -top-[0.5333rem]"
              onClick={() => { void onRemove(attachment.id); }}
            />
          </figure>
        ))}
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            takeFrom(event.target.files);
            if (picker.current) picker.current.value = '';
          }}
        />
        <Button {...changes} variant="outline" size="row" busy={busy} onClick={() => picker.current?.click()}>
          <ImagePlus aria-hidden="true" />
          Add image
        </Button>
      </div>
      {failed && <p role="alert" className="type-small mt-[0.5333rem] text-red-text">{failed}</p>}
      {attachments.length === 0 && !failed && (
        <p className="type-small mt-[0.5333rem] text-muted-foreground">Drop or paste a screenshot here, or add one with the button.</p>
      )}
    </PanelPart>
  );
}

