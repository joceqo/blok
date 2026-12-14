import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-properties.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;
languages.properties = {
	'comment': /^[ \t]*[#!].*$/m,
	'value': {
		pattern: /(^[ \t]*(?:\\(?:\r\n|[\s\S])|[^\\\s:=])+(?: *[=:] *(?! )| ))(?:\\(?:\r\n|[\s\S])|[^\\\r\n])+/m,
		lookbehind: true,
		alias: 'attr-value'
	},
	'key': {
		pattern: /^[ \t]*(?:\\(?:\r\n|[\s\S])|[^\\\s:=])+(?= *[=:]| )/m,
		alias: 'attr-name'
	},
	'punctuation': /[=:]/
};

};
