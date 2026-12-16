import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { must } from './test-helpers';

const atelier = vi.hoisted(() => ({ mount: vi.fn(), destroy: vi.fn(), update: vi.fn() }));
vi.mock('./project-atelier', () => ({
  mountProjectAtelier: (host: HTMLElement, options: unknown) => {
    atelier.mount(host, options);
    host.setAttribute('data-test-atelier', '');
    return { destroy: atelier.destroy, update: atelier.update };
  },
}));
vi.mock('./whiteboard-scene', () => ({ openBoardSurface: vi.fn(() => ({ destroy: vi.fn(), refresh: vi.fn() })) }));

const { mountPageWhiteboard } = await import('./page-whiteboard');

function setup(initialView: 'document' | 'atelier' = 'document') {
  const canvas = document.createElement('section');
  const article = document.createElement('article');
  article.setAttribute('data-desktop-document', '');
  const holder = document.createElement('div');
  article.append(holder);
  canvas.append(article);
  const controls = document.createElement('div');
  document.body.append(canvas, controls);
  const onViewChange = vi.fn();
  const view = mountPageWhiteboard({
    holder, controls, getEditor: () => null, initialView, onViewChange,
    atelier: () => ({ link: { root: '/Users/me/code/app' }, api: undefined, onLink: vi.fn(), onUnlink: vi.fn() }),
  });
  return { canvas, holder, controls, view, onViewChange };
}

const pressed = (controls: HTMLElement) =>
  [...controls.querySelectorAll('button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.title);

describe('page workshop view', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('offers the workshop next to document and whiteboard', async () => {
    const { controls } = setup();
    await vi.waitFor(() => expect([...controls.querySelectorAll('button')].map((b) => b.title))
      .toEqual(['Document', 'Tableau blanc', 'Atelier']));
  });

  it('swaps the page body for the workshop and back', async () => {
    const { canvas, holder, controls, onViewChange } = setup();
    const button = await vi.waitFor(() => must(controls.querySelector<HTMLButtonElement>('button[title="Atelier"]')));
    button.click();
    expect(onViewChange).toHaveBeenCalledWith('atelier');
    expect(holder.hidden).toBe(true);
    expect(canvas.hasAttribute('data-desktop-atelier')).toBe(true);
    expect(atelier.mount).toHaveBeenCalledTimes(1);
    expect(canvas.querySelector('[data-test-atelier]')).not.toBeNull();
    await vi.waitFor(() => expect(pressed(controls)).toEqual(['Atelier']));
    must(controls.querySelector<HTMLButtonElement>('button[title="Document"]')).click();
    expect(holder.hidden).toBe(false);
    expect(canvas.hasAttribute('data-desktop-atelier')).toBe(false);
    expect(atelier.destroy).toHaveBeenCalledTimes(1);
    expect(canvas.querySelector('[data-test-atelier]')).toBeNull();
  });

  it('opens straight into the workshop from the URL and cleans up on destroy', () => {
    const { holder, view } = setup('atelier');
    expect(holder.hidden).toBe(true);
    view.destroy();
    expect(holder.hidden).toBe(false);
    expect(atelier.destroy).toHaveBeenCalledTimes(1);
  });
});
