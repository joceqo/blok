import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-t4-cs.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;
languages.t4 = languages['t4-cs'] = languages['t4-templating'].createT4('csharp');

};
