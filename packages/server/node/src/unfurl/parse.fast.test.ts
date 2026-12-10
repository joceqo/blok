import { describe, expect, it } from 'vitest';

import { parseUnfurlMetadata } from './parse.ts';

function parse(head: string) {
  return parseUnfurlMetadata(new TextEncoder().encode(`<html><head>${head}</head></html>`), 'https://example.com/page');
}

describe('parseUnfurlMetadata decodes what the page escaped, once, as a browser does', () => {
  it('decodes a named entity in a meta title', () => {
    expect(parse('<meta property="og:title" content="UI &amp; UX design inspiration">').title).toBe('UI & UX design inspiration');
  });

  it('decodes an image URL query, so the preview loads the real image', () => {
    expect(parse('<meta property="og:image" content="https://linear.app/api/og/main?title=Linear&amp;v=4">').image)
      .toBe('https://linear.app/api/og/main?title=Linear&v=4');
  });

  it('decodes decimal, hex and accented named entities', () => {
    expect(parse('<meta name="description" content="L&#39;&eacute;t&#xE9; &mdash; ok">').description).toBe('L\'été — ok');
  });

  it('decodes only once: a literal &amp;amp; stays &amp;', () => {
    expect(parse('<meta property="og:title" content="Write &amp;amp; in HTML">').title).toBe('Write &amp; in HTML');
  });

  it('leaves a bare &name= in a URL alone, as attribute decoding does', () => {
    expect(parse('<meta property="og:image" content="https://cdn.example.com/a.png?x=1&copy=2">').image)
      .toBe('https://cdn.example.com/a.png?x=1&copy=2');
  });

  it('decodes the <title> text and the favicon and oEmbed hrefs', () => {
    const meta = parse(
      '<title>Tom &amp; Jerry</title>'
      + '<link rel="icon" href="/icon.png?a=1&amp;b=2">'
      + '<link rel="alternate" type="application/json+oembed" href="https://example.com/oembed?url=x&amp;format=json">',
    );
    expect(meta.title).toBe('Tom & Jerry');
    expect(meta.favicon).toBe('/icon.png?a=1&b=2');
    expect(meta.oembed).toBe('https://example.com/oembed?url=x&format=json');
  });
});

describe('parseUnfurlMetadata reads a hostile page in linear time', () => {
  // /unfurl reads up to 2 MB of a page anyone can host. A backtracking regex
  // over it froze the whole single-threaded server for minutes.
  it.each([
    ['unclosed meta tags', '<meta property="og:title" '],
    ['unclosed title tags', '<title'],
    ['unclosed link tags', '<link rel="icon" '],
    ['quotes that never close', '<meta content="'],
  ])('parses 2 MB of %s in well under a second', (_label, unit) => {
    const html = unit.repeat(Math.ceil((2 << 20) / unit.length));
    const started = performance.now();
    parseUnfurlMetadata(new TextEncoder().encode(html), 'https://example.com/');
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('parseUnfurlMetadata reads a quoted value to its own closing quote', () => {
  it('keeps an apostrophe inside a double-quoted content', () => {
    expect(parse('<meta property="og:title" content="L\'Équipe — l\'actualité du sport">').title).toBe('L\'Équipe — l\'actualité du sport');
  });

  it('keeps a double quote inside a single-quoted content', () => {
    expect(parse('<meta property=\'og:description\' content=\'Il a dit "bonjour"\'>').description).toBe('Il a dit "bonjour"');
  });

  it('reads past an inline script whose `<` and stray quote are not markup', () => {
    expect(parse('<script>if (a<b && c == "x) { d = \'</script><meta property="og:title" content="After">').title).toBe('After');
  });

  it('still reads content written before property', () => {
    expect(parse('<meta content="L\'été" property="og:title">').title).toBe('L\'été');
  });
});
