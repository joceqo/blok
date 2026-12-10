import path from 'path';
import { scopeCalendarCss } from '../desktop/scripts/scope-calendar-css.mjs';
import { fileURLToPath } from 'url';
import tailwindcss from '@tailwindcss/vite';
import type { StorybookConfig } from '@storybook/html-vite';
import { mergeConfig } from 'vite';
import type { InlineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Names of Vite plugins to remove from Storybook's config.
 *
 * - vite-plugin-css-injected-by-js: incompatible with Storybook builds.
 * - @tailwindcss/vite:*: the instance inherited from vite.config.mjs doesn't
 *   generate utility CSS inside Storybook's Vite context, so we replace it
 *   with a fresh instance below via mergeConfig.
 */
const PLUGINS_TO_REMOVE = new Set([
  'vite-plugin-css-injected-by-js',
  '@tailwindcss/vite:scan',
  '@tailwindcss/vite:generate:serve',
  '@tailwindcss/vite:generate:build',
]);

const config: StorybookConfig = {
  stories: [
    '../src/**/*.stories.@(js|jsx|mjs|ts|tsx)',
    '../desktop/src/sidebar/stories/*.stories.tsx',
    '../desktop/src/top-bar/stories/*.stories.tsx',
    '../desktop/src/components/shell/stories/*.stories.tsx',
    '../desktop/src/calendarcn/components/ui/*.stories.tsx',
  ],
  staticDirs: [{ from: './fonts', to: '/fonts' }],
  addons: [
    '@storybook/addon-a11y',
    '@storybook/addon-vitest',
    'storybook-addon-react-grab',
  ],
  framework: '@storybook/html-vite',
  viteFinal: async (viteConfig) => {
    const updatedConfig: InlineConfig = {
      ...viteConfig,
      css: { ...viteConfig.css, postcss: { plugins: [scopeCalendarCss] } },
      build: {
        ...viteConfig.build,
        // Disable module preload polyfill to prevent CSS preload errors in Chromatic
        modulePreload: { polyfill: false },
        // Disable CSS code splitting to prevent dynamic CSS loading issues
        cssCodeSplit: false,
      },
      resolve: {
        ...viteConfig.resolve,
        dedupe: [...new Set([...(viteConfig.resolve?.dedupe ?? []), 'react', 'react-dom'])],
        alias: {
          ...viteConfig.resolve?.alias,
          '@calendarcn-local': path.resolve(__dirname, '../desktop/src/calendarcn'),
          // The desktop stories import the published subpaths. Without these,
          // tsconfig's paths resolve them to `types/*.d.ts` and the bundler
          // tries to bundle a declaration file: "Could not resolve './index'
          // in types/view.d.ts". desktop/vite.config.mjs carries the same three.
          '@bloklabs/core/full': path.resolve(__dirname, '../src/full.ts'),
          '@bloklabs/core/view': path.resolve(__dirname, '../src/view/index.ts'),
          '@bloklabs/core/tools': path.resolve(__dirname, '../src/tools/index.ts'),
          '@/types': path.resolve(__dirname, '../types'),
          '@blok/sidebar': path.resolve(__dirname, '../src/shell/sidebar.ts'),
          '@blok/page-table': path.resolve(__dirname, '../src/tools/database/page-table.ts'),
          '@blok/page-sheet': path.resolve(__dirname, '../src/tools/database/host-page-sheet.ts'),
          '@blok/modal-dialog': path.resolve(__dirname, '../src/components/utils/modal-dialog.ts'),
          '@blok/popover': path.resolve(__dirname, '../src/components/utils/popover/popover-desktop.ts'),
        },
      },
      // Strip incompatible plugins (nested arrays are flattened first so each
      // sub-plugin is checked individually — @tailwindcss/vite and
      // vite-plugin-css-injected-by-js both return nested arrays).
      plugins: viteConfig.plugins
        ?.flat()
        .filter(
          (plugin) => !(plugin && 'name' in plugin && PLUGINS_TO_REMOVE.has(plugin.name))
        ),
    };

    // Add a fresh @tailwindcss/vite instance that works in Storybook's Vite context
    return mergeConfig(updatedConfig, { plugins: [tailwindcss()] });
  },
};

export default config;