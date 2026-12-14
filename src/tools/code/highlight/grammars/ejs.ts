import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-ejs.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;


	languages.ejs = {
		'delimiter': {
			pattern: /^<%[-_=]?|[-_]?%>$/,
			alias: 'punctuation'
		},
		'comment': /^#[\s\S]*/,
		'language-javascript': {
			pattern: /[\s\S]+/,
			inside: languages.javascript
		}
	};

	hl.hooks.add('before-tokenize', function (env) {
		var ejsPattern = /<%(?!%)[\s\S]+?%>/g;
		languages['markup-templating'].buildPlaceholders(env, 'ejs', ejsPattern);
	});

	hl.hooks.add('after-tokenize', function (env) {
		languages['markup-templating'].tokenizePlaceholders(env, 'ejs');
	});

	languages.eta = languages.ejs;


};
