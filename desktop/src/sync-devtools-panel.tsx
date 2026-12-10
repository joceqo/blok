/**
 * Mounts the `react-websocket` devtools panel on Blok's own sync state.
 *
 * It is an island: the shell is plain DOM, so this creates its own React root
 * rather than asking the shell to become React. Development only — the import
 * sits behind `import.meta.env.DEV` so the panel never reaches a build.
 */
import { createElement, lazy, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { DevtoolsSource } from './sync-devtools';

// Only Blok's own panel now. The third-party one reported the connection and
// little else: six of its ten columns describe concepts of that library which
// are always empty here. `react-websocket` stays for its fault injector.
const Own = lazy(() => import('./sync-panel').then((module) => ({ default: module.SyncPanel })));

let root: Root | undefined;

/**
 * Show the panel for one document. Calling it again swaps the source, so
 * navigating between pages keeps a single root instead of stacking them.
 */
export function mountSyncDevtools(source: DevtoolsSource): void {
  if (!import.meta.env.DEV) return;

  if (!root) {
    const host = document.createElement('div');
    host.dataset.blokSyncDevtools = '';
    document.body.append(host);
    root = createRoot(host);
  }

  root.render(
    createElement(
      Suspense,
      null,
      createElement(Own, { state: source.state, message: source.message ?? (() => ''), queued: source.queued })
    )
  );
}
