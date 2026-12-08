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

/** A quoted attribute value, to its own closing quote: an apostrophe inside "…" is text. */
const QUOTED = `(?:"([^"]*)"|'([^']*)')`;
const ATTRIBUTE = `\\s*=\\s*${QUOTED}`;

function escaped(key: string): string {
  return key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The value of a quoted attribute, decoded once, as a browser reads an attribute. */
function quoted(match: RegExpExecArray | null, first: number): string {
  if (match === null) {
    return '';
  }
  return decodeHTMLAttribute((match[first] ?? match[first + 1] ?? '').trim());
}

function metaContent(html: string, key: string, by: 'property' | 'name'): string {
  const named = `${by}\\s*=\\s*(?:"${escaped(key)}"|'${escaped(key)}')`;
  const forward = new RegExp(`<meta\\b[^>]*?\\b${named}[^>]*?\\bcontent${ATTRIBUTE}`, 'i');
  const value = quoted(forward.exec(html), 1);
  if (value !== '') {
    return value;
  }
  const reverse = new RegExp(`<meta\\b[^>]*?\\bcontent${ATTRIBUTE}[^>]*?\\b${named}`, 'i');
  return quoted(reverse.exec(html), 1);
}

function titleTag(html: string): string {
  const match = /<title[^>]*>([^<]*)<\/title>/i.exec(html);
  return decodeHTML(match?.[1] ?? '').trim();
}

/** The href of the first <link> whose own attributes match `attributes`. */
function linkHref(html: string, attributes: RegExp): string {
  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    if (attributes.test(tag[0])) {
      return quoted(new RegExp(`\\bhref${ATTRIBUTE}`, 'i').exec(tag[0]), 1);
    }
  }
  return '';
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
  const title = firstNonEmpty(metaContent(html, 'og:title', 'property'), metaContent(html, 'twitter:title', 'name'), titleTag(html));
  const description = firstNonEmpty(
    metaContent(html, 'og:description', 'property'),
    metaContent(html, 'twitter:description', 'name'),
    metaContent(html, 'description', 'name'),
  );
  const image = firstNonEmpty(metaContent(html, 'og:image', 'property'), metaContent(html, 'twitter:image', 'name'));
  const favicon = linkHref(html, /\brel\s*=\s*["'][^"']*icon[^"']*["']/i);
  const oembed = linkHref(html, /\brel\s*=\s*["']alternate["'][^>]*\btype\s*=\s*["']application\/json\+oembed["']/i);
  return { title, description, image, favicon, domain: host, oembed };
}