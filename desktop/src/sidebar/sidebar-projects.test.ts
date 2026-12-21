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

it('opens a project page in its workshop when the host can', () => {
  const onOpen = vi.fn();
  const onOpenProject = vi.fn();
  const frame = createReactPageFrame({
    pages: [{ id: 'assistant', parentId: null, section: 'Privé', title: 'assistant', project: true }],
    activeId: '',
    preferenceKey: 'projects-test-atelier',
    onOpen,
    onOpenProject,
    onCreate: vi.fn(),
  });
  document.body.append(frame.element);
  const section = frame.element.querySelector<HTMLElement>('[data-blok-sidebar-section="projects"]');
  flushSync(() => section?.querySelector<HTMLElement>('[data-blok-sidebar-link]')?.click());
  expect(onOpenProject).toHaveBeenCalledWith('assistant');
  expect(onOpen).not.toHaveBeenCalled();
});

it('always shows “Projets”, with a hint when no page is linked yet', () => {
  const frame = createReactPageFrame({
    pages: [{ id: 'notes', parentId: null, section: 'Privé', title: 'Notes' }],
    activeId: '',
    preferenceKey: 'projects-test-empty',
    onOpen: vi.fn(),
    onCreate: vi.fn(),
    onAddProject: vi.fn(),
  });
  document.body.append(frame.element);
  const section = frame.element.querySelector<HTMLElement>('[data-blok-sidebar-section="projects"]');
  expect(section?.textContent).toContain('Les dossiers de ~/Blok/projets apparaissent ici tout seuls.');
  expect(section?.querySelectorAll('[data-blok-sidebar-row]')).toHaveLength(0);
});

it('links a folder typed in the “Ajouter un projet” form', async () => {
  const onAddProject = vi.fn(async () => {});
  const frame = createReactPageFrame({
    pages: [],
    activeId: '',
    preferenceKey: 'projects-test-add',
    onOpen: vi.fn(),
    onCreate: vi.fn(),
    onAddProject,
  });
  document.body.append(frame.element);
  const add = frame.element.querySelector<HTMLButtonElement>('[aria-label="Ajouter un projet"]');
  expect(add).not.toBeNull();
  flushSync(() => add?.click());
  const field = frame.element.querySelector<HTMLInputElement>('[data-blok-sidebar-project-form] input');
  expect(field).not.toBeNull();
  if (!field) return;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setValue?.call(field, '~/code/app');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  const submit = [...frame.element.querySelectorAll<HTMLButtonElement>('[data-blok-sidebar-project-form] button')]
    .find((button) => button.textContent === 'Relier');
  flushSync(() => submit?.click());
  await vi.waitFor(() => expect(onAddProject).toHaveBeenCalledWith('~/code/app'));
  await vi.waitFor(() => expect(frame.element.querySelector('[data-blok-sidebar-project-form]')).toBeNull());
});

it('shows why a folder could not be linked', async () => {
  const frame = createReactPageFrame({
    pages: [],
    activeId: '',
    preferenceKey: 'projects-test-error',
    onOpen: vi.fn(),
    onCreate: vi.fn(),
    onAddProject: vi.fn(async () => { throw new Error('Ce dossier n’existe pas.'); }),
  });
  document.body.append(frame.element);
  flushSync(() => frame.element.querySelector<HTMLButtonElement>('[aria-label="Ajouter un projet"]')?.click());
  const form = frame.element.querySelector<HTMLFormElement>('[data-blok-sidebar-project-form]');
  const field = form?.querySelector('input');
  if (!form || !field) throw new Error('form missing');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '~/nope');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync(() => form.requestSubmit());
  await vi.waitFor(() => expect(form.querySelector('[role="alert"]')?.textContent).toBe('Ce dossier n’existe pas.'));
});

it('hides “Projets” while searching', () => {
  const frame = createReactPageFrame({
    pages: [{ id: 'assistant', parentId: null, section: 'Privé', title: 'assistant', project: true }],
    activeId: '',
    preferenceKey: 'projects-test-search',
    onOpen: vi.fn(),
    onCreate: vi.fn(),
    onAddProject: vi.fn(),
  });
  document.body.append(frame.element);
  expect(frame.element.querySelector('[data-blok-sidebar-section="projects"]')).not.toBeNull();
  const search = frame.element.querySelector<HTMLInputElement>('[data-blok-sidebar-search] input');
  if (!search) throw new Error('search field missing');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'assi');
  flushSync(() => search.dispatchEvent(new Event('input', { bubbles: true })));
  expect(frame.element.querySelector('[data-blok-sidebar-section="projects"]')).toBeNull();
});

it('shows a project row like any page row: it unfolds to its sub-pages, which open as documents', () => {
  const onOpen = vi.fn();
  const onOpenProject = vi.fn();
  const frame = createReactPageFrame({
    pages: [
      { id: 'assistant', parentId: null, section: 'Privé', title: 'assistant', project: true },
      { id: 'guide', parentId: 'assistant', title: 'Comment ça marche' },
    ],
    activeId: '',
    preferenceKey: 'projects-test-children',
    collapsedByDefault: true,
    onOpen,
    onOpenProject,
    onCreate: vi.fn(),
  });
  document.body.append(frame.element);
  const section = () => frame.element.querySelector<HTMLElement>('[data-blok-sidebar-section="projects"]');
  const toggle = section()?.querySelector<HTMLButtonElement>('[data-blok-sidebar-toggle]');
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  expect(section()?.querySelector('[data-blok-sidebar-add]')).not.toBeNull();
  flushSync(() => toggle?.click());
  const rows = [...(section()?.querySelectorAll<HTMLElement>('[data-blok-sidebar-row]') ?? [])];
  expect(rows.map((row) => row.textContent?.trim())).toEqual(['assistant', 'Comment ça marche']);
  flushSync(() => rows[1]?.querySelector<HTMLElement>('[data-blok-sidebar-link]')?.click());
  expect(onOpen).toHaveBeenCalledWith('guide');
  flushSync(() => rows[0]?.querySelector<HTMLElement>('[data-blok-sidebar-link]')?.click());
  expect(onOpenProject).toHaveBeenCalledWith('assistant');
  expect(onOpenProject).toHaveBeenCalledTimes(1);
});
