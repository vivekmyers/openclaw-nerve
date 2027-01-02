import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getOpenClawMaxConcurrent } from './openclaw-config.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nerve-config-'));
  file = path.join(dir, 'custom.json5');
  vi.stubEnv('OPENCLAW_CONFIG_PATH', file);
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('reads the gateway limit rather than a subagent limit and notices a lower limit', () => {
  fs.writeFileSync(file, '{ agents: { defaults: { maxConcurrent: 3, subagents: { maxConcurrent: 9 } } } }');
  fs.utimesSync(file, 100, 100);
  expect(getOpenClawMaxConcurrent()).toBe(3);
  fs.writeFileSync(file, '{ agents: { defaults: { maxConcurrent: 2 } } }');
  expect(getOpenClawMaxConcurrent()).toBe(2);
  fs.unlinkSync(file);
  expect(getOpenClawMaxConcurrent()).toBe(1);
});

it.each(['{}', '{', 'null', ...['0', '-1', '2.5', 'Infinity', '"4"'].map(value =>
  `{ agents: { defaults: { maxConcurrent: ${value} } } }`,
)])('allows only a single run with unavailable or invalid settings: %s', (raw) => {
  fs.writeFileSync(file, raw);
  expect(getOpenClawMaxConcurrent()).toBe(1);
});
