import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-gettext.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;
languages.gettext = {
	'comment': [
		{
			pattern: /# .*/,
			greedy: true,
			alias: 'translator-comment'
		},
		{
			pattern: /#\..*/,
			greedy: true,
			alias: 'extracted-comment'
		},
		{
			pattern: /#:.*/,
			greedy: true,
			alias: 'reference-comment'
		},
		{
			pattern: /#,.*/,
			greedy: true,
			alias: 'flag-comment'
		},
		{
			pattern: /#\|.*/,
			greedy: true,
			alias: 'previously-untranslated-comment'
		},
		{
			pattern: /#.*/,
			greedy: true
		},
	],
	'string': {
		pattern: /(^|[^\\])"(?:[^"\\]|\\.)*"/,
		lookbehind: true,
		greedy: true
	},
	'keyword': /^msg(?:ctxt|id|id_plural|str)\b/m,
	'number': /\b\d+\b/,
	'punctuation': /[\[\]]/
};

languages.po = languages.gettext;

};
