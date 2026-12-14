import { expect, it } from 'vitest';
import { isHighlightable, tokenizePrism } from '../../../../src/tools/code/prism-loader';

it('colore un langage absent du sélecteur', async () => {
  expect(isHighlightable('nginx')).toBe(true);
  const html = await tokenizePrism('location /carbs {\n    alias /var/www/fruits;\n}', 'nginx');
  expect(html).toContain('token');
  expect(html).toContain('alias');
});

it('suit les alias de Prism', async () => {
  expect(isHighlightable('yml')).toBe(true);
  expect(await tokenizePrism('a: 1', 'yml')).toContain('token');
});

it('refuse encore un langage inconnu', async () => {
  expect(isHighlightable('pas-un-langage')).toBe(false);
  expect(await tokenizePrism('x', 'pas-un-langage')).toBeNull();
});
