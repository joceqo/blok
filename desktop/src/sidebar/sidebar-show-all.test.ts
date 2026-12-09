import { afterEach, expect, it, vi } from 'vitest';
import { flushSync } from 'react-dom';
import { createReactPageFrame } from './sidebar-frame';

const privatePages = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: `p${i}`, parentId: null, section: 'Privé', title: `Page ${i}` }));

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
});

function mount(pages: ReturnType<typeof privatePages>) {
  const onOpen = vi.fn();
  const onOpenLibrarySection = vi.fn();
  const frame = createReactPageFrame({
    pages,
    activeId: '',
    preferenceKey: 'show-all-test',
    onOpen,
    onCreate: vi.fn(),
    onCreatePrivate: vi.fn(),
    onOpenLibrarySection,
  });
  document.body.append(frame.element);
  const section = () => frame.element.querySelector<HTMLElement>('[data-blok-sidebar-section="Privé"]');
  return { frame, section, onOpen, onOpenLibrarySection };
}

it('lists the pages past the limit behind a “Tout afficher” row, like Notion, instead of dropping them', async () => {
  const { section, onOpen, onOpenLibrarySection } = mount(privatePages(12));
  const showAll = section()?.querySelector<HTMLElement>('[data-blok-sidebar-show-all]');
  expect(showAll?.textContent).toContain('Tout afficher');
  expect(section()?.querySelectorAll('[data-blok-sidebar-row]')).toHaveLength(10);
  // Notion only offers the add row on an empty section; the header’s + creates otherwise.
  expect(section()?.querySelector('[data-blok-sidebar-private-add-row]')).toBeNull();

  flushSync(() => showAll?.click());
  const panel = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-blok-sidebar-show-all-panel]');
    if (!found) throw new Error('panel not open');
    return found;
  });
  const items = () => [...panel.querySelectorAll<HTMLElement>('[data-blok-sidebar-show-all-page]')];
  expect(items().map((item) => item.textContent)).toEqual(['Page 10', 'Page 11']);

  const search = panel.querySelector<HTMLInputElement>('input[type="search"]');
  expect(search?.placeholder).toBe('Rechercher…');
  flushSync(() => {
    if (!search) return;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setValue?.call(search, '11');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(items().map((item) => item.textContent)).toEqual(['Page 11']);

  flushSync(() => items()[0]?.click());
  expect(onOpen).toHaveBeenCalledWith('p11');

  flushSync(() => showAll?.click());
  const library = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-blok-sidebar-show-all-library]');
    if (!found) throw new Error('panel not open');
    return found;
  });
  expect(library.textContent).toBe('Ouvrir dans la bibliothèque');
  flushSync(() => library.click());
  expect(onOpenLibrarySection).toHaveBeenCalledWith('private');
});

it('shows no “Tout afficher” row when every page fits, and keeps the add row on an empty Privé', () => {
  expect(mount(privatePages(10)).section()?.querySelector('[data-blok-sidebar-show-all]')).toBeNull();
  document.body.innerHTML = '';
  expect(mount([]).section()?.querySelector('[data-blok-sidebar-private-add-row]')?.textContent).toContain('Ajouter une page');
});
