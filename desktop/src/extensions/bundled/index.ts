import type { ExtensionContribution } from '../registry';
import themePreview from './theme-preview';

/**
 * The extensions Blok ships with.
 *
 * They are ordinary extensions: same contribution shape, same slots, same
 * registry. Nothing here can do what an installed one cannot — which is the
 * only way "the core has no private API" means anything.
 */
export const BUNDLED: readonly { id: string; name: string; contribute(): ExtensionContribution }[] = [
  { id: 'theme-preview', name: 'Aperçu du thème', contribute: themePreview },
];
