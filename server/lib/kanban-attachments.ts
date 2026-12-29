/**
 * Kanban task attachments — images the operator attaches to a card so an agent can see them.
 *
 * Bytes live on disk under ${NERVE_DATA_DIR:-~/.nerve}/kanban/attachments/<task id>/; the task
 * record keeps only a descriptor (id, name, mime, size, when). The running agent reads the file by
 * the absolute path the run prompt names, and the task page shows it through the serve route.
 * @module
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

/** A descriptor kept on the task record; the bytes themselves are on disk. */
export interface TaskAttachment {
  id: string;
  /** The file name as the operator's machine had it. */
  name: string;
  mime: string;
  size: number;
  at: number;
}

/** Images only, so a pasted screenshot is what this is for. */
export const ATTACHMENT_MIME = /^image\//;

const LONGEST_NAME = 200;

/** A name safe for a path segment: no separators, quotes or control characters. */
export function safeAttachmentName(requested: string): string {
  const clean = requested
    // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
    .replace(/[\u0000-\u001f\u007f"\\/]/g, '')
    .trim()
    .slice(0, LONGEST_NAME);
  return clean || 'image';
}

/** The directory the kanban data lives in, the same root the task store uses. */
export function kanbanDataDir(): string {
  const dataRoot = process.env.NERVE_DATA_DIR || path.join(os.homedir() || process.cwd(), '.nerve');
  return path.join(dataRoot, 'kanban');
}

/** The directory of one task's attachments. */
export function taskAttachmentDir(taskId: string): string {
  return path.join(kanbanDataDir(), 'attachments', safeAttachmentName(taskId));
}

/** Where one attachment's bytes are stored. The id is generated here, so it needs no cleaning. */
export function attachmentPath(taskId: string, attachment: Pick<TaskAttachment, 'id' | 'name'>): string {
  return path.join(taskAttachmentDir(taskId), `${attachment.id}-${safeAttachmentName(attachment.name)}`);
}

/** Write a new attachment's bytes and describe it. */
export async function saveAttachment(
  taskId: string,
  input: { name: string; mime: string; bytes: Buffer },
): Promise<TaskAttachment> {
  const attachment: TaskAttachment = {
    id: crypto.randomUUID(),
    name: safeAttachmentName(input.name),
    mime: input.mime,
    size: input.bytes.byteLength,
    at: Date.now(),
  };
  const dir = taskAttachmentDir(taskId);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(attachmentPath(taskId, attachment), input.bytes);
  return attachment;
}

/** Remove one attachment's bytes. A file already gone is not an error. */
export async function deleteAttachmentFile(taskId: string, attachment: TaskAttachment): Promise<void> {
  try {
    await fs.promises.unlink(attachmentPath(taskId, attachment));
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** Remove every attachment file of a task that is being deleted. A missing directory is not an error. */
export async function deleteTaskAttachments(taskId: string): Promise<void> {
  await fs.promises.rm(taskAttachmentDir(taskId), { recursive: true, force: true });
}

/** The absolute path of one stored attachment, or null when it is no longer there. */
export async function resolveAttachmentFile(taskId: string, attachment: TaskAttachment): Promise<string | null> {
  const filePath = attachmentPath(taskId, attachment);
  try {
    await fs.promises.access(filePath);
    return filePath;
  } catch {
    return null;
  }
}

