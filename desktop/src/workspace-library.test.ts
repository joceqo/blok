import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {DesktopPage} from './storage';
import {mountWorkspaceLibrary, type LibraryView} from './workspace-library';

let host: HTMLDivElement;
let library: ReturnType<typeof mountWorkspaceLibrary>;
let view: LibraryView;
let pages: DesktopPage[];
let peekPage: string | undefined;
let openSkill: string | null;
const createTeamspace = vi.fn();
const onOpen = vi.fn();
const onOpenSkill = vi.fn((id: string | null) => { openSkill = id; library.refresh(); });

function show(next: LibraryView) {
  view = next;
  library.refresh();
}
function titles() {
  return [...host.querySelectorAll('[data-blok-database-cell="title"]')].map(cell => cell.textContent);
}
function cell(id: string) {
  return host.querySelector<HTMLElement>(`[data-row-id="${id}"] [role=gridcell][data-property-id=name]`)!;
}
function openButton(id: string) {
  return cell(id).querySelector<HTMLButtonElement>('[data-blok-database-table-open]')!;
}
const onClosePeek = vi.fn();
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  view = 'recents'; peekPage = undefined; openSkill = null;
  pages = [
    {id: 'a', title: 'Projet', parentId: null, section: 'Partagé', favorite: true},
    {id: 'b', title: 'Brouillon', parentId: null, section: 'Privé'},
    {id: 'c', title: 'Enfant', parentId: 'b'},
    {id: 'd', title: 'Autre', parentId: null, section: 'workspace'},
  ];
  library = mountWorkspaceLibrary(host, {
    workspaceName: 'Atelier', pages: () => pages, view: () => view, onViewChange: show,
    recentIds: () => ['deleted', 'a', 'b'], visitedAt: id => id === 'c' ? 123 : undefined,
    onOpen, onClosePeek, hasTeamspaces: true, canCreateTeamspace: true, selectedPageId: () => peekPage, onCreateTeamspace: createTeamspace,
    onOpenSkill, selectedSkillId: () => openSkill,
  });
});
afterEach(() => {
  library.destroy();
  host.remove();
  vi.clearAllMocks();
});

it('orders real visits first and includes accessible entries from older local history', () => {
  expect(titles()).toEqual(['Enfant', 'Projet', 'Brouillon']);
  expect(library.getVisiblePageIds()).toEqual(['c', 'a', 'b']);
  expect(document.activeElement?.textContent).toBe('Bibliothèque');
});

it('uses favorites and inherited page visibility, and refuses to open revoked pages', () => {
  host.querySelector<HTMLButtonElement>('button[aria-current]')!.focus();
  Array.from(host.querySelectorAll('nav button')).find(el => el.textContent?.trim() === 'Privé')!
    .dispatchEvent(new MouseEvent('click', {bubbles:true}));
  expect(titles()).toEqual(['Brouillon', 'Enfant']);
  show('shared');
  expect(titles()).toEqual(['Projet']);
  show('favorites');
  openButton('a').click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('a');
  pages = [];
  openButton('a').click();
  expect(onOpen).toHaveBeenCalledTimes(1);
  library.refresh();
  expect(host.querySelector('[role=status]')?.textContent).toContain('vos favoris');
});

it('can show parent locations, filter nested pages and sort by title', async () => {
  show('private');
  host.querySelector<HTMLButtonElement>('button[aria-label="Options d’affichage"]')!.click();
  await vi.waitFor(() => expect(host.querySelector('input[type=checkbox]')).not.toBeNull());
  host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  await vi.waitFor(() => expect(host.querySelector('[data-row-id=c] [data-blok-database-cell=text]')?.textContent).toBe('Brouillon'));
  host.querySelector<HTMLButtonElement>('button[aria-label="Filtrer"]')!.click();
  await vi.waitFor(() => expect(host.querySelector('.library-menu')?.textContent).toBe('Pages de premier niveau'));
  host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  await vi.waitFor(() => expect(titles()).toEqual(['Brouillon']));
  show('recents');
  host.querySelector<HTMLButtonElement>('button[aria-label="Options d’affichage"]')!.click();
  await vi.waitFor(() => expect(host.querySelector('.library-menu select')).not.toBeNull());
  const sort = host.querySelector<HTMLSelectElement>('.library-menu select')!;
  sort.value = 'asc'; sort.dispatchEvent(new Event('change', {bubbles:true}));
  await vi.waitFor(() => expect(titles()).toEqual(['Brouillon', 'Projet']));
  expect(library.getVisiblePageIds()).toEqual(['b', 'a']);
});

it('filters library pages from a column header and updates the peek navigation', async () => {
  vi.stubGlobal('CSS', {escape: (value: string) => value});
  try {
    host.querySelector<HTMLButtonElement>('[data-property-id="name"] button[data-blok-database-table-column-button]')!.click();
    const filter = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(item => item.textContent?.trim() === 'Filtrer');
    expect(filter).toBeDefined();
    filter!.click();
    const input = document.querySelector<HTMLInputElement>('[data-blok-testid="database-filter-value"]')!;
    input.value = 'brouillon';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    await vi.waitFor(() => expect(titles()).toEqual(['Brouillon']));
    expect(library.getVisiblePageIds()).toEqual(['b']);
  } finally { vi.unstubAllGlobals(); }
});


it.each(['recents','favorites','private','shared'] as const)('uses the same read-only database grid and native row action in %s', async target => {
  show(target);
  const id = library.getVisiblePageIds()[0];
  const grid = host.querySelector<HTMLElement>('[data-blok-database-table-grid]')!;
  expect(grid.getAttribute('aria-readonly')).toBe('true');
  expect(grid.querySelector('[contenteditable=true]')).toBeNull();
  cell(id).click();
  expect(cell(id).getAttribute('aria-selected')).toBe('true');
  expect(onOpen).not.toHaveBeenCalled();
  cell(id).dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, key:'Enter', ctrlKey:true}));
  expect(onOpen).toHaveBeenCalledWith(id);
  peekPage = id;
  library.refresh();
  expect(openButton(id).textContent?.trim()).toBe('Fermer');
  openButton(id).click();
  expect(onClosePeek).toHaveBeenCalledOnce();
});

it('creates a teamspace using the contextual library action', () => {
  show('teamspaces');
  expect(titles()).toEqual(['Autre']);
  expect(host.querySelector('nav [aria-current]')?.textContent?.trim()).toBe('Espaces d’équipe');
  host.querySelector<HTMLButtonElement>('.library-create')!.click();
  expect(createTeamspace).toHaveBeenCalledOnce();
});

it('opens Skills without page controls and restores the page table on return', () => {
  host.querySelector<HTMLButtonElement>('nav button:last-child')!.click();
  expect(view).toBe('skills');
  expect(host.querySelector('[aria-label="Bibliothèque de skills"]')).not.toBeNull();
  expect(host.querySelector('[id="library:skills"] [role="grid"]')).not.toBeNull();
  expect(library.getVisiblePageIds()).toEqual([]);
  show('favorites');
  expect(titles()).toEqual(['Projet']);
});

it('rescans device skills manually and when reopening Skills', async () => {
  const file = (id: string) => ({ id, path: `/skills/${id}/SKILL.md`, agents: ['Codex'], markdown: `# ${id}` });
  const invoke = vi.fn()
    .mockResolvedValueOnce([file('existing')])
    .mockResolvedValueOnce([file('existing'), file('added')])
    .mockResolvedValueOnce([file('added'), file('third')]);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  try {
    show('skills');
    await vi.waitFor(() => expect(titles()).toEqual(['existing']));
    [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Actualiser')!.click();
    await vi.waitFor(() => expect(titles()).toEqual(['added', 'existing']));
    show('favorites');
    show('skills');
    await vi.waitFor(() => expect(titles()).toEqual(['added', 'third']));
    expect(invoke.mock.calls).toEqual([['list_local_skill_files'], ['list_local_skill_files'], ['list_local_skill_files']]);
  } finally { vi.unstubAllGlobals(); }
});

it('opens a skill from a direct route and from the preview expand button', async () => {
  const invoke = vi.fn().mockResolvedValue([{ id: 'api-docs', path: '/skills/api-docs/SKILL.md', agents: ['Codex'],
    markdown: '# Trace the API from front to back' }]);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  const detail = () => host.querySelector<HTMLElement>('[data-library-skill-detail]');
  const breadcrumb = () => host.querySelector<HTMLElement>('[data-desktop-page-breadcrumbs]')!;
  try {
    openSkill = 'api-docs';
    show('skills');
    await vi.waitFor(() => expect(detail()?.textContent).toContain('Trace the API from front to back'));
    expect(detail()?.hasAttribute('data-desktop-document')).toBe(true);
    expect(detail()?.querySelector('[data-blok-page-icon]')?.textContent).toBe('🛠️');
    expect(detail()?.querySelector('[data-blok-page-title]')?.getAttribute('contenteditable')).toBe('false');
    expect([...breadcrumb().querySelectorAll('[data-desktop-page-toolbar-title]')].slice(0, 3).map(item => item.textContent))
      .toEqual(['Bibliothèque', 'Skills', 'api-docs']);
    expect(document.activeElement?.textContent).toBe('api-docs');
    expect(titles()).toEqual([]);
    breadcrumb().querySelector<HTMLButtonElement>('[data-page-id="library:skills"] button')!.click();
    await vi.waitFor(() => expect(titles()).toEqual(['api-docs']));
    cell('api-docs').click();
    const expand = document.querySelector<HTMLButtonElement>('[data-blok-database-peek-expand]')!;
    expect(expand).not.toBeNull();
    expand.click();
    await vi.waitFor(() => expect(detail()?.textContent).toContain('Trace the API from front to back'));
    expect(onOpenSkill.mock.calls).toEqual([[null], ['api-docs']]);
    expect(document.querySelector('[data-blok-database-drawer]')).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

it('shows one clickable source per skill and prefers the installation record', async () => {
  const file = (id: string, root: string, source?: {url: string; evidence: string}) => ({
    id, path: `/${root}/${id}/SKILL.md`, agents: ['Codex'], markdown: `# ${id}`, source,
  });
  const invoke = vi.fn().mockResolvedValue([
    file('example', 'agents', {url: 'https://github.com/example/declared', evidence: 'frontmatter'}),
    file('example', 'codex', {url: 'https://github.com/example/installed', evidence: 'install-lock'}),
    file('local', 'agents'),
  ]);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  try {
    show('skills');
    await vi.waitFor(() => expect(titles()).toEqual(['example', 'local']));
    const sourceLink = (id: string) => host.querySelector<HTMLAnchorElement>(
      `[data-row-id="${id}"] [data-property-id="source"] a`);
    expect(sourceLink('example')?.href).toBe('https://github.com/example/installed');
    expect(sourceLink('example')?.target).toBe('_blank');
    expect(sourceLink('local')).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});
