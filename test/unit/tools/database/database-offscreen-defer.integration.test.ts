import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Core } from '../../../../src/components/core';
import { Paragraph } from '../../../../src/tools/paragraph';
import { DatabaseTool } from '../../../../src/tools/database';
import { DatabaseRowTool } from '../../../../src/tools/database-row';
import type { DatabaseViewConfig, PropertyDefinition } from '../../../../src/tools/database/types';
import type { OutputBlockData } from '../../../../types';

type Entry = Pick<IntersectionObserverEntry, 'isIntersecting'>;

const observers: Array<{ fire(entries: Entry[]): void; observed: Element[] }> = [];

/** Un IntersectionObserver qui ne signale rien tant que le test ne le demande pas. */
class FakeObserver {
  public readonly observed: Element[] = [];

  public constructor(private readonly callback: (entries: Entry[]) => void) {
    observers.push(this);
  }

  public observe(el: Element): void {
    this.observed.push(el);
  }

  public disconnect(): void { /* no-op */ }

  public unobserve(): void { /* no-op */ }

  public fire(entries: Entry[]): void {
    this.callback(entries);
  }
}

let holder: HTMLDivElement | undefined;
let core: Core | undefined;

const quiet = async (): Promise<void> => {
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
  for (let frame = 0; frame < 3; frame++) {
    await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });
  }
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
};

const view: DatabaseViewConfig = { id: 'v1', name: 'Table', type: 'table', position: 'a0', filters: [], sorts: [], visibleProperties: [] };
const schema: PropertyDefinition[] = [{ id: 't', name: 'Name', type: 'title', position: 'a0' }];

const doc = (): OutputBlockData[] => [
  { id: 'p0', type: 'paragraph', data: { text: 'before' } },
  { id: 'db', type: 'database', content: ['r1', 'r2'], data: { title: 'Projects', schema, views: [view], activeViewId: 'v1' } },
  { id: 'r1', type: 'database-row', parent: 'db', data: { properties: { t: 'Alpha' }, position: 'a0' } },
  { id: 'r2', type: 'database-row', parent: 'db', data: { properties: { t: 'Bravo' }, position: 'a1' } },
];

const boot = async (): Promise<Core> => {
  holder = document.createElement('div');
  document.body.appendChild(holder);
  const instance = new Core({
    holder, tabSync: false, dataModel: 'hierarchical', i18n: { locale: 'en' },
    tools: { paragraph: Paragraph, database: DatabaseTool, 'database-row': DatabaseRowTool },
    data: { blocks: doc() },
  });

  core = instance;
  await instance.isReady;
  await quiet();

  return instance;
};

const databaseHolder = (instance: Core): HTMLElement => {
  const found = instance.moduleInstances.BlockManager.getBlockById('db');

  if (found === undefined) throw new Error('missing database block');

  return found.holder;
};

const hasMarkDestroyed = (value: unknown): value is { markDestroyed(): void } =>
  typeof value === 'object' && value !== null && 'markDestroyed' in value && typeof value.markDestroyed === 'function';
const hasDestroy = (value: unknown): value is { destroy(): void | Promise<void> } =>
  typeof value === 'object' && value !== null && 'destroy' in value && typeof value.destroy === 'function';

const destroyCore = async (instance: Core): Promise<void> => {
  const modules: unknown[] = Object.values(instance.moduleInstances);

  modules.filter(hasMarkDestroyed).forEach((module) => module.markDestroyed());
  await Promise.all(modules.filter(hasDestroy).map((module) => module.destroy()));
};

describe('a database view below the fold', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    observers.length = 0;
    vi.stubGlobal('IntersectionObserver', FakeObserver);
  });

  afterEach(async () => {
    if (core !== undefined) await destroyCore(core);
    core = undefined;
    holder?.remove();
    holder = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not build its rows until it nears the viewport', async () => {
    const instance = await boot();
    const element = databaseHolder(instance);

    // The chrome (title, toolbar) is there; the rows are not.
    expect(element.textContent).toContain('Projects');
    expect(element.textContent).not.toContain('Alpha');
    expect(element.textContent).not.toContain('Bravo');
  });

  it('builds its rows once it nears the viewport', async () => {
    const instance = await boot();
    const element = databaseHolder(instance);

    observers.forEach((observer) => observer.fire([{ isIntersecting: true }]));
    await quiet();

    expect(element.textContent).toContain('Alpha');
    expect(element.textContent).toContain('Bravo');
  });

  it('reserves room while deferred, so the page does not jump when it fills', async () => {
    const instance = await boot();
    const container = databaseHolder(instance).querySelector('[data-blok-database-board-container]');

    expect(container?.hasAttribute('data-blok-database-deferred')).toBe(true);

    observers.forEach((observer) => observer.fire([{ isIntersecting: true }]));
    await quiet();

    expect(container?.hasAttribute('data-blok-database-deferred')).toBe(false);
  });
});
