// Converts every Prism 1.30.0 language component into one of Blok's grammar
// modules. Blok ports Prism rather than depending on it (see
// src/tools/code/highlight/engine.ts): components are scripts that mutate a
// `Prism` global, which cannot be lazily imported one language at a time.
//
// Hand-written grammars already in the tree are LEFT ALONE: they were reviewed
// against Prism's own test cases, and some carry local fixes.
//
// Usage: node scripts/generate-prism-grammars.mjs
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRISM = join(ROOT, 'node_modules/prismjs');
const OUT = join(ROOT, 'src/tools/code/highlight/grammars');

const manifest = JSON.parse(readFileSync(join(PRISM, 'components.json'), 'utf8')).languages;

delete manifest.meta;

/** Grammars already in the tree, hand-converted and reviewed. Never overwritten. */
const handWritten = new Set(
  readdirSync(OUT).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3))
);

/** `Prism.x` references a converted grammar reaches for, mapped to the Highlighter. */
const rewrites = [
  [/\bPrism\.languages\b/g, 'languages'],
  [/\bPrism\.hooks\b/g, 'hl.hooks'],
  [/\bPrism\.util\b/g, 'hl.util'],
  [/\bPrism\.tokenize\b/g, 'hl.tokenize'],
  [/\bPrism\.highlight\b/g, 'hl.highlight'],
  [/\bPrism\.Token\b/g, 'Token'],
];

/** Strips the `(function (Prism) { … })(Prism);` wrapper a component ships in. */
const unwrap = (source) => {
  const open = source.match(/^\s*\(function\s*\(\s*(\w+)\s*\)\s*\{/);

  if (open === null) return { body: source, param: 'Prism' };

  const close = source.lastIndexOf('}');

  return { body: source.slice(open[0].length, close), param: open[1] };
};

const convert = (id, source) => {
  const { body, param } = unwrap(source);
  let out = body;

  if (param !== 'Prism') out = out.replace(new RegExp(`\\b${param}\\.`, 'g'), 'Prism.');
  for (const [pattern, to] of rewrites) out = out.replace(pattern, to);

  const usesToken = /\bToken\b/.test(out);
  const imports = usesToken
    ? "import { Token, type Highlighter } from '../engine';"
    : "import type { Highlighter } from '../engine';";

  return `${imports}

// Generated from Prism 1.30.0 components/prism-${id}.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;
${out}
};
`;
};

const written = [];
const skipped = [];

for (const id of Object.keys(manifest)) {
  const file = join(PRISM, 'components', `prism-${id}.js`);

  if (!existsSync(file)) { skipped.push([id, 'no component file']); continue; }
  if (handWritten.has(id)) { skipped.push([id, 'hand-written']); continue; }

  writeFileSync(join(OUT, `${id}.ts`), convert(id, readFileSync(file, 'utf8')), 'utf8');
  written.push(id);
}

const requires = Object.fromEntries(
  Object.entries(manifest).map(([id, entry]) => [id, [].concat(entry.require ?? [])])
);
const aliases = Object.fromEntries(
  Object.entries(manifest).flatMap(([id, entry]) => [].concat(entry.alias ?? []).map((a) => [a, id]))
);

writeFileSync(
  join(OUT, 'manifest.json'),
  `${JSON.stringify({ requires, aliases }, null, 2)}\n`,
  'utf8'
);

console.log(`généré ${written.length} grammaires, ${skipped.length} ignorées`);
console.log('ignorées :', skipped.map(([id, why]) => `${id} (${why})`).join(', '));
