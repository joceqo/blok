import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-etlua.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;


	languages.etlua = {
		'delimiter': {
			pattern: /^<%[-=]?|-?%>$/,
			alias: 'punctuation'
		},
		'language-lua': {
			pattern: /[\s\S]+/,
			inside: languages.lua
		}
	};

	hl.hooks.add('before-tokenize', function (env) {
		var pattern = /<%[\s\S]+?%>/g;
		languages['markup-templating'].buildPlaceholders(env, 'etlua', pattern);
	});

	hl.hooks.add('after-tokenize', function (env) {
		languages['markup-templating'].tokenizePlaceholders(env, 'etlua');
	});


};
