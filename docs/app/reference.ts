import { readFileSync } from 'node:fs';

export interface Entry {
  name: string;
  declaration: string;
  /** Exported only from `ludic-canvas/core`. */
  core: boolean;
}

// Declarations appear in this order.
const files = [
  'root',
  'browser/shared-host',
  'platform/root-types',
  'platform/tooltip',
  'platform/contracts',
  'context',
  'live-image',
  'stroke-mask',
  'browser/system-text-mask',
  'timeline',
  'browser/motion-compositor',
  'controls',
  'navigation-split',
  'primitives',
  'assets',
  'defaults',
  'runtime/types',
  'runtime/presence/transitions',
  'runtime/motion/transition-spec',
  'runtime/reconciler',
  'runtime/observer',
  'runtime/react-cache',
  'runtime/react-profile',
  'runtime/profile',
  'runtime/text-metrics',
  'scroll',
  'virtual-list',
  'virtual-flow',
  'document',
  'doc-text',
  'text-input',
  'select',
  'virtual/range',
  'gfx/font',
  'resources',
];

const read = (file: string) => readFileSync(`dist/${file}.d.ts`, 'utf8');
const names = (list = '') =>
  list
    .split(',')
    .map((name) => name.trim().replace(/^type\s+/, ''))
    .filter(Boolean);

function declarationAt(source: string, start: number, end: number) {
  // A comment belongs to the declaration after it.
  const nextDoc = source.lastIndexOf('/**', end);
  if (nextDoc > start && /^\/\*\*[\s\S]*?\*\/\s*$/.test(source.slice(nextDoc, end))) end = nextDoc;
  const ownDoc = source.lastIndexOf('/**', start);
  if (ownDoc >= 0 && /^\/\*\*[\s\S]*?\*\/\s*$/.test(source.slice(ownDoc, start))) start = ownDoc;
  return source
    .slice(start, end)
    .trim()
    .replace(/export \{\};\s*$/, '')
    .replace(/^export type \{[^}]*\} from [^;]+;\s*$/gm, '')
    .trim();
}

/** Every public export's declaration, read from the built package. Run `npm run build` first. */
export function readReference(): Entry[] {
  const published = new Set([...read('index').matchAll(/\{([^}]+)\}/g)].flatMap(([, list]) => names(list)));
  // UIRoot inherits methods whose types are exported only from the portable entry point.
  const core = new Set(
    [...read('core').matchAll(/export type \{([^}]+)\} from ['"]\.\/platform\/root-types\.ts['"]/g)]
      .flatMap(([, list]) => names(list))
      .filter((name) => !published.has(name)),
  );
  const entries: Entry[] = [];
  for (const file of files) {
    const source = read(file);
    const found = [...source.matchAll(/^(?:export )?(?:declare )?(?:interface|type|const|function)\s+(\w+)/gm)];
    for (const [index, match] of found.entries()) {
      const [, name = ''] = match;
      if (!published.has(name) && !core.has(name)) continue;
      const declaration = declarationAt(source, match.index, found[index + 1]?.index ?? source.length);
      entries.push({
        name,
        declaration:
          name === 'AtlasJson'
            ? `interface Bounds { left: number; top: number; right: number; bottom: number; }\n\n${declaration}`
            : declaration,
        core: core.has(name),
      });
    }
  }
  const documented = new Set<string>();
  for (const { name } of entries) {
    if (documented.has(name)) throw new Error(`Two declarations of public export: ${name}`);
    documented.add(name);
  }
  for (const name of [...published, ...core])
    if (!documented.has(name)) throw new Error(`Undocumented public export: ${name}`);
  return entries;
}
