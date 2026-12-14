import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-cilkcpp.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;
languages.cilkcpp = languages.insertBefore('cpp', 'function', {
	'parallel-keyword': {
		pattern: /\bcilk_(?:for|reducer|s(?:cope|pawn|ync))\b/,
		alias: 'keyword'
	}
});

languages['cilk-cpp'] = languages['cilkcpp'];
languages['cilk'] = languages['cilkcpp'];

};
