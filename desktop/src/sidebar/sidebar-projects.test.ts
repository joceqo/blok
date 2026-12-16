import { afterEach, expect, it, vi } from 'vitest';
import { flushSync } from 'react-dom';
import { createReactPageFrame } from './sidebar-frame';

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
});

it('lists project pages in their own “Projets” section and opens them in the workshop', () => {
  const onOpen = vi.fn();
  const frame = createReactPageFrame({
    pages: [
      { id: 'assistant', parentId: null, section: 'Privé', title: 'assistant', project: true },
      { id: 'notes', parentId: null, section: 'Privé', title: 'Notes' },
    ],
    activeId: '',
    preferenceKey: 'projects-test',
    onOpen,
    onCreate: vi.fn(),
  });
  document.body.append(frame.element);
  const section = frame.element.querySelector<HTMLElement>('[data-blok-sidebar-section="projects"]');
  expect(section?.textContent).toContain('Projets');
  const rows = [...(section?.querySelectorAll<HTMLElement>('[data-blok-sidebar-row]') ?? [])];
  expect(rows.map((row) => row.textContent?.trim())).toEqual(['assistant']);
  flushSync(() => rows[0]?.querySelector<HTMLElement>('a, button')?.click());
  expect(onOpen).toHaveBeenCalledWith('assistant');
});

it('shows no “Projets” section when no page is linked to a folder', () => {
  const frame = createReactPageFrame({
    pages: [{ id: 'notes', parentId: null, section: 'Privé', title: 'Notes' }],
    activeId: '',
    preferenceKey: 'projects-test-empty',
    onOpen: vi.fn(),
    onCreate: vi.fn(),
  });
  document.body.append(frame.element);
  expect(frame.element.querySelector('[data-blok-sidebar-section="projects"]')).toBeNull();
});
