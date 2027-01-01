import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderAgentGuidance, resolveAgentGuidance, writeAgentGuidance } from './kanban-guidance.js';

describe('kanban agent guidance', () => {
  it('renders closing-tag markers and the API route by default', () => {
    const text = renderAgentGuidance(resolveAgentGuidance());
    expect(text).toContain('[/kanban:create]');
    expect(text).toContain('/api/kanban/proposals');
    expect(text).toContain('Aim for 1 to 3 proposals');
  });

  it('respects settings', () => {
    const text = renderAgentGuidance(resolveAgentGuidance({ outsideKanbanRuns: false, targetMin: 2, targetMax: 2, maxMarkers: 3, encourage: false, extraInstructions: 'Label research cards.' }));
    expect(text).not.toContain('/api/kanban/proposals');
    expect(text).toContain('Aim for 2 proposals');
    expect(text).toContain('At most 3 per message');
    expect(text).not.toContain('lean toward proposing');
    expect(text).toContain('Label research cards.');
  });

  it('writes a nonempty file even when disabled, and is idempotent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guid-'));
    const file = path.join(dir, 'g.md');
    const cfg = resolveAgentGuidance({ enabled: false, file });
    expect(writeAgentGuidance(cfg)?.changed).toBe(true);
    expect(fs.readFileSync(file, 'utf8').trim().length).toBeGreaterThan(0);
    expect(fs.statSync(file).nlink).toBe(1);
    expect(writeAgentGuidance(cfg)?.changed).toBe(false);
  });
});
