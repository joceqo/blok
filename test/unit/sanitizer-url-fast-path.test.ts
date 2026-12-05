import { afterEach, expect, it, vi } from 'vitest';
import { stripUnsafeUrls } from '../../src/components/utils/sanitizer';

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Stripping unsafe URLs parses the value into a throwaway document and walks every
 * attribute of every element. It only ever removes href/src, so markup carrying
 * neither cannot change — and rendering a page runs this over every rich text.
 */
it('does not parse markup that carries no href or src', () => {
  const parse = vi.spyOn(document.implementation, 'createHTMLDocument');
  const value = '<b>gras</b> et <i>italique</i>, <span class="x">du texte</span>';

  expect(stripUnsafeUrls(value)).toBe(value);
  expect(parse).not.toHaveBeenCalled();
});

it('still strips a dangerous href, whatever the case of the attribute', () => {
  expect(stripUnsafeUrls('<a href="javascript:alert(1)">x</a>')).not.toContain('javascript:');
  expect(stripUnsafeUrls('<a HREF="javascript:alert(1)">x</a>')).not.toContain('javascript:');
  expect(stripUnsafeUrls('<img src="javascript:alert(1)">')).not.toContain('javascript:');
});
