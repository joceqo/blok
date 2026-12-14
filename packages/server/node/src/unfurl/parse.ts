/** Link-preview metadata (conformance fixtures; Open Graph precedence). */

import { decodeHTML, decodeHTMLAttribute } from 'entities';

export interface UnfurlMetadata {
  title: string;
  description: string;
  image: string;
  favicon: string;
  domain: string;
  oembed: string;
}

interface Tag {
  name: string;
  attributes: Map<string, string>;
  /** Where the text after the tag's `>` starts. */
  end: number;
}

const NAME_END = new Set([' ', '\t', '\n', '\r', '\f', '/', '>']);

/**
 * The page's tags, read once, left to right, the way a browser tokenizes them.
 *
 * No regex: the page is anyone's, up to 2 MB, and the server has one thread. A
 * backtracking pattern over an unclosed `<meta …` froze it for minutes. Every
 * character here is read a bounded number of times, and a tag that never
 * closes ends the scan, as end-of-file does in a browser.
 */
function* tags(html: string): Generator<Tag> {
  const lower = html.toLowerCase();
  let at = html.indexOf('<');
  while (at !== -1 && at < html.length) {
    const first = html[at + 1] ?? '';
    if (!/[a-z]/i.test(first)) {
      at = html.indexOf('<', at + 1);
      continue;
    }
    let cursor = at + 1;
    while (cursor < html.length && !NAME_END.has(html[cursor] ?? '')) cursor += 1;
    const name = html.slice(at + 1, cursor).toLowerCase();
    const attributes = new Map<string, string>();
    let closed = false;
    while (cursor < html.length) {
      const char = html[cursor] ?? '';
      if (char === '>') {
        closed = true;
        cursor += 1;
        break;
      }
      if (char === '/' || char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f') {
        cursor += 1;
        continue;
      }
      const nameStart = cursor;
      while (cursor < html.length && !NAME_END.has(html[cursor] ?? '') && html[cursor] !== '=') cursor += 1;
      const attribute = html.slice(nameStart, cursor).toLowerCase();
      while (cursor < html.length && /\s/.test(html[cursor] ?? '')) cursor += 1;
      let value = '';
      if (html[cursor] === '=') {
        cursor += 1;
        while (cursor < html.length && /\s/.test(html[cursor] ?? '')) cursor += 1;
        const quote = html[cursor];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, cursor + 1);
          if (close === -1) return;
          value = html.slice(cursor + 1, close);
          cursor = close + 1;
        } else {
          const valueStart = cursor;
          while (cursor < html.length && !/[\s>]/.test(html[cursor] ?? '')) cursor += 1;
          value = html.slice(valueStart, cursor);
        }
      }
      if (attribute !== '' && !attributes.has(attribute)) attributes.set(attribute, value);
    }
    if (!closed) return;
    yield { name, attributes, end: cursor };
    if (name === 'script' || name === 'style') {
      // Raw text: a `<` in a script is not a tag, and a stray quote there must not end the scan.
      const close = lower.indexOf(`</${name}`, cursor);
      if (close === -1) return;
      cursor = close;
    }
    at = html.indexOf('<', cursor);
  }
}

/** An attribute value, decoded once, as a browser reads an attribute. */
function attributeValue(tag: Tag, name: string): string {
  return decodeHTMLAttribute(tag.attributes.get(name) ?? '').trim();
}

interface Scan {
  meta: Map<string, string>;
  title: string;
  favicon: string;
  oembed: string;
}

function scan(html: string): Scan {
  const result: Scan = { meta: new Map(), title: '', favicon: '', oembed: '' };
  const lower = html.toLowerCase();
  let titleSeen = false;
  for (const tag of tags(html)) {
    if (tag.name === 'meta') {
      const content = attributeValue(tag, 'content');
      for (const by of ['property', 'name'] as const) {
        const key = (tag.attributes.get(by) ?? '').trim().toLowerCase();
        const slot = `${by}:${key}`;
        if (key !== '' && content !== '' && !result.meta.has(slot)) result.meta.set(slot, content);
      }
    } else if (tag.name === 'link') {
      const rel = (tag.attributes.get('rel') ?? '').toLowerCase();
      const type = (tag.attributes.get('type') ?? '').toLowerCase();
      const href = attributeValue(tag, 'href');
      if (result.favicon === '' && rel.includes('icon') && href !== '') result.favicon = href;
      if (result.oembed === '' && rel.trim() === 'alternate' && type.trim() === 'application/json+oembed' && href !== '') {
        result.oembed = href;
      }
    } else if (tag.name === 'title' && !titleSeen) {
      // Only the first <title>: one search for its end, never one per tag.
      titleSeen = true;
      const close = lower.indexOf('</title', tag.end);
      const text = close === -1 ? '' : html.slice(tag.end, close);
      if (!text.includes('<')) result.title = decodeHTML(text).trim();
    }
  }
  return result;
}

function firstNonEmpty(...values: string[]): string {
  for (const value of values) {
    if (value !== '') {
      return value;
    }
  }
  return '';
}

export function parseUnfurlMetadata(body: Uint8Array, finalUrl: string): UnfurlMetadata {
  let host = '';
  try {
    const parsed = new URL(finalUrl);
    host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    host = '';
  }
  const html = new TextDecoder('utf-8', { fatal: false }).decode(body);
  const { meta, title: titleText, favicon, oembed } = scan(html);
  const read = (key: string) => meta.get(key) ?? '';
  const title = firstNonEmpty(read('property:og:title'), read('name:twitter:title'), titleText);
  const description = firstNonEmpty(read('property:og:description'), read('name:twitter:description'), read('name:description'));
  const image = firstNonEmpty(read('property:og:image'), read('name:twitter:image'));
  return { title, description, image, favicon, domain: host, oembed };
}