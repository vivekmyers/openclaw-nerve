import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { themeGallery } from './themeGallery';

const directory = resolve('public/themes');

describe('bundled theme gallery', () => {
  it('lists each bundled theme exactly once', () => {
    const files = readdirSync(directory).filter((file) => file.endsWith('.json')).sort();
    expect(themeGallery.map(({ id }) => id + '.json').sort()).toEqual(files);
  });

  it.each(themeGallery)('$name has an editor download matching its preview', (entry) => {
    expect(entry.id).toMatch(/^[a-z0-9-]{1,72}$/);
    const file = JSON.parse(readFileSync(resolve(directory, entry.id + '.json'), 'utf8'));
    expect(file).toMatchObject({
      name: entry.name,
      type: entry.type,
      colors: {
        'editor.background': entry.background,
        'editor.foreground': entry.foreground,
        focusBorder: entry.accent,
      },
    });
    expect(file.tokenColors.length).toBeGreaterThan(0);
  });
});
