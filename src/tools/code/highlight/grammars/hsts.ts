import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-hsts.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;
/**
 * Original by Scott Helme.
 *
 * Reference: https://scotthelme.co.uk/hsts-cheat-sheet/
 */

languages.hsts = {
	'directive': {
		pattern: /\b(?:includeSubDomains|max-age|preload)(?=[\s;=]|$)/i,
		alias: 'property'
	},
	'operator': /=/,
	'punctuation': /;/
};

};
