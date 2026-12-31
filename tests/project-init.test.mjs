import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initProject } from '../cli/init.mjs';
import { generateFontAtlases } from '../cli/fonts.mjs';
import { get, parseJson } from '../tools/lib/json.ts';
import { validateFontMetrics } from '../src/gfx/font.ts';

/** @type {string[]} */
const directories = [];
async function temporary() {
  const path = await mkdtemp(join(tmpdir(), 'ludic-init-test-'));
  directories.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('project initializer', () => {
  it.each(['canvas2d', 'three'])(
    'creates a self-contained %s project with a usable font pipeline',
    async (template) => {
      const directory = join(await temporary(), 'My Game');
      await initProject(directory, { template });
      const pkg = parseJson(await readFile(join(directory, 'package.json'), 'utf8'));
      expect(get(pkg, 'name')).toBe('my-game');
      expect(get(pkg, 'private')).toBe(true);
      expect(get(pkg, 'dependencies', 'ludic-canvas')).toMatch(/^\^0\./);
      expect(get(pkg, 'scripts', 'predev')).toBe('npm run fonts:build');
      expect(get(pkg, 'scripts', 'prebuild')).toBe('npm run fonts:build');
      expect(Boolean(get(pkg, 'dependencies', 'three'))).toBe(template === 'three');
      const config = parseJson(await readFile(join(directory, 'ludic-canvas.fonts.json'), 'utf8'));
      expect(config).toMatchObject({ output: 'src/fonts/generated', fonts: [{ source: 'fonts/Interface.ttf' }] });
      expect((await readFile(join(directory, 'fonts/Interface.ttf'))).length).toBeGreaterThan(10000);
      expect(await readFile(join(directory, 'fonts/OFL.txt'), 'utf8')).toContain('SIL OPEN FONT LICENSE');
      await generateFontAtlases(join(directory, 'ludic-canvas.fonts.json'), { log() {} });
      const metrics = validateFontMetrics(
        parseJson(await readFile(join(directory, 'src/fonts/generated', 'interface.json'), 'utf8')),
      );
      expect(metrics.glyphs.some((glyph) => glyph.unicode === 63)).toBe(true);
      expect(await readdir(directory)).not.toContain('.ludic-init.lock');
    },
  );

  it('preserves an existing project and does not add partial files', async () => {
    const directory = await temporary();
    const original = '{"name":"keep-me"}\n';
    await writeFile(join(directory, 'package.json'), original);
    await expect(initProject(directory)).rejects.toThrow('empty');
    expect(await readFile(join(directory, 'package.json'), 'utf8')).toBe(original);
    expect(await readdir(directory)).toEqual(['package.json']);
  });

  it('validates the template before creating the target or its parents', async () => {
    const base = await temporary();
    await expect(initProject(join(base, 'nested/game'), { template: '../invalid' })).rejects.toThrow('template');
    expect(await readdir(base)).toEqual([]);
  });

  it('accepts an existing empty directory and serializes competing initializers', async () => {
    const directory = join(await temporary(), 'game');
    await mkdir(directory);
    const results = await Promise.allSettled([initProject(directory), initProject(directory)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(get(parseJson(await readFile(join(directory, 'package.json'), 'utf8')), 'private')).toBe(true);
    expect(await readdir(directory)).not.toContain('.ludic-init.lock');
  });

  it.skipIf(process.platform === 'win32')('rejects a symlink destination without writing through it', async () => {
    const base = await temporary();
    const target = join(base, 'real');
    await mkdir(target);
    await symlink(target, join(base, 'linked'));
    await expect(initProject(join(base, 'linked'))).rejects.toThrow('symlink');
    expect(await readdir(target)).toEqual([]);
  });
});
