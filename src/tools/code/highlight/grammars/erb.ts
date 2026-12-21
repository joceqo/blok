import type { Highlighter } from '../engine';

// Generated from Prism 1.30.0 components/prism-erb.js by
// scripts/generate-prism-grammars.mjs. Regex literals stay byte-identical.
/* eslint-disable */
// @ts-nocheck -- a faithful port of Prism's own JavaScript, not Blok code.
export const define = (hl: Highlighter): void => {
  const { languages } = hl;


	languages.erb = {
		'delimiter': {
			pattern: /^(\s*)<%=?|%>(?=\s*$)/,
			lookbehind: true,
			alias: 'punctuation'
		},
		'ruby': {
			pattern: /\s*\S[\s\S]*/,
			alias: 'language-ruby',
			inside: languages.ruby
		}
	};

	hl.hooks.add('before-tokenize', function (env) {
		var erbPattern = /<%=?(?:[^\r\n]|[\r\n](?!=begin)|[\r\n]=begin\s(?:[^\r\n]|[\r\n](?!=end))*[\r\n]=end)+?%>/g;
		languages['markup-templating'].buildPlaceholders(env, 'erb', erbPattern);
	});

	hl.hooks.add('after-tokenize', function (env) {
		languages['markup-templating'].tokenizePlaceholders(env, 'erb');
	});


};
