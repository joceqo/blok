import { afterEach, expect, it, vi } from 'vitest';
import { parsePageLink } from './page-link';
import { openPageSearch } from './navigation-dialogs';

afterEach(() => {
  document.querySelector<HTMLButtonElement>('[data-navigation-close]')?.click();
  document.body.replaceChildren();
});

it('searches authorized titles, shows ancestry and opens the keyboard-selected result', () => {
  const onOpen = vi.fn();
  openPageSearch({
    workspaceName: 'Équipe',
    onOpen,
    pages: () => [
      { id: 'a', title: 'Guide', parentId: null },
      { id: 'b', title: 'Installer', parentId: 'a' },
      { id: 'c', title: 'Installation avancée', parentId: 'a' },
    ],
  });
  const input = document.querySelector<HTMLInputElement>('input')!;
  expect(document.activeElement).toBe(input);
  input.value = 'install';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  expect(document.querySelectorAll('[data-navigation-result]')).toHaveLength(2);
  expect(document.querySelector('[data-navigation-result-path]')?.textContent).toBe('Équipe / Guide');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(onOpen).toHaveBeenCalledWith('c');
  expect(document.querySelector('[data-navigation-dialog]')).toBeNull();
});

it.each([false, true])('opens a pasted whiteboard link in its requested view (new tab %s)', (newTab) => {
  const onOpen = vi.fn();
  const onOpenTab = vi.fn();
  openPageSearch({workspaceName:'Équipe', pages:() => [{id:'a',title:'Guide',parentId:null}],
    pageLinkFromUrl:parsePageLink, onOpen, onOpenTab});
  const input = document.querySelector<HTMLInputElement>('[role=combobox]')!;
  input.value = 'blok://page/a?view=whiteboard';
  input.dispatchEvent(new Event('input', {bubbles:true}));
  input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', ctrlKey:newTab, bubbles:true}));
  expect(newTab ? onOpenTab : onOpen).toHaveBeenCalledWith('a','whiteboard');
});

it('shows each page’s one-line summary under its title, unless a content match has a better line', async () => {
  const searchContent = vi.fn(async () => [{ id: 'b', excerpt: 'Le guide de la facture' }]);
  openPageSearch({
    workspaceName: 'Équipe',
    onOpen: vi.fn(),
    searchContent,
    pages: () => [
      { id: 'a', title: 'Facturation', parentId: null, summary: 'Relance des impayés à J+30', excerpt: 'Les factures partent le 5.' },
      { id: 'b', title: 'Factures 2026', parentId: null, excerpt: 'Ouvertes ce trimestre.' },
      { id: 'c', title: 'Facture type', parentId: null, excerpt: 'Modèle à copier.' },
    ],
  });
  const input = document.querySelector<HTMLInputElement>('[role=combobox]')!;
  input.value = 'factur';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect(searchContent).toHaveBeenCalled());
  const line = (title: string) => [...document.querySelectorAll('[role=option]')]
    .find(option => option.textContent?.includes(title))?.querySelector('.palette-result-excerpt')?.textContent;

  await vi.waitFor(() => expect(line('Factures 2026')).toBe('Le guide de la facture'));
  expect(line('Facturation')).toBe('Relance des impayés à J+30');
  expect(line('Facture type')).toBe('Modèle à copier.');
});

it('does not open a result removed by a permissions refresh', () => {
  const onOpen = vi.fn();
  let pages = [{ id: 'secret', title: 'Privé', parentId: null }];
  openPageSearch({ workspaceName: 'Équipe', onOpen, pages: () => pages });
  pages = [];
  document.querySelector<HTMLButtonElement>('[data-navigation-result]')!.click();
  expect(onOpen).not.toHaveBeenCalled();
  expect(document.querySelectorAll('[data-navigation-result]')).toHaveLength(0);
  expect(document.querySelector<HTMLElement>('[data-navigation-empty]')!.hidden).toBe(false);
});

it('searches content and restricts matches to visible pages inside the selected parent', async () => {
  const searchContent = vi.fn(async () => [
    { id: 'secret', excerpt: 'Privé' },
    { id: 'b', excerpt: 'Une aiguille' },
  ]);
  openPageSearch({
    workspaceName: 'Équipe',
    onOpen: vi.fn(),
    searchContent,
    pages: () => [
      { id: 'a', title: 'Guides', parentId: null },
      { id: 'b', title: 'Manuel', parentId: 'a' },
      { id: 'c', title: 'Aiguille', parentId: null },
    ],
  });
  const input = document.querySelector<HTMLInputElement>('[role=combobox]')!;
  input.value = 'aiguille';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelectorAll('[role=option]')).toHaveLength(2));
  const scope = document.querySelector<HTMLSelectElement>('.palette-select')!;
  scope.value = 'a';
  scope.dispatchEvent(new Event('change', { bubbles: true }));
  expect(document.querySelector('[role=option]')?.textContent).toContain('Manuel');
  expect(document.querySelector('.palette-excerpt')?.textContent).toBe('Une aiguille');
  document.querySelector<HTMLButtonElement>('.palette-filter')!.click();
  expect(document.querySelectorAll('[role=option]')).toHaveLength(0);
});

it('opens a conversation from Chats and keeps page actions out of that mode', () => {
  const onOpenChat = vi.fn(),
    onOpenTab = vi.fn();
  openPageSearch({
    workspaceName: 'Projet',
    onOpen: vi.fn(),
    onOpenTab,
    pageUrl: (id) => '/?page=' + id,
    pages: () => [],
    chats: () => [{ id: 'thread', title: 'Plan de recherche', excerpt: 'Documents à préparer' }],
    onOpenChat,
  });
  [...document.querySelectorAll<HTMLButtonElement>('.palette-tab')]
    .find((tab) => tab.textContent === 'Chats')!
    .click();
  expect(document.querySelector('.palette-excerpt')?.textContent).toBe('Documents à préparer');
  expect(document.querySelectorAll('.palette-action:not([hidden])')).toHaveLength(1);
  document
    .querySelector<HTMLInputElement>('[role=combobox]')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(onOpenChat).toHaveBeenCalledWith('thread');
  expect(onOpenTab).not.toHaveBeenCalled();
});

it('ranks an exact accented title first and opens it in a new tab', () => {
  const onOpenTab = vi.fn();
  openPageSearch({
    workspaceName:'Équipe', onOpen:vi.fn(), onOpenTab, recentIds:['old'],
    pages:() => [
      {id:'old', title:'Guide des équipes', parentId:null},
      {id:'team', title:'Équipe', parentId:null},
    ],
  });
  const input = document.querySelector<HTMLInputElement>('.palette-input')!;
  input.value = 'equipe';
  input.dispatchEvent(new Event('input', {bubbles:true}));
  expect(document.querySelector('[role=option][aria-selected=true] mark')?.textContent).toBe('Équipe');
  input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', ctrlKey:true, bubbles:true}));
  expect(onOpenTab).toHaveBeenCalledWith('team');
});

it('only reads previews on demand on a narrow screen and aborts a preview when leaving it', () => {
  const preview = vi.fn((_id:string, _signal:AbortSignal) => Promise.resolve('Extrait'));
  vi.stubGlobal('matchMedia', () => ({matches:true, addEventListener:vi.fn(), removeEventListener:vi.fn()}));
  try {
    openPageSearch({
      workspaceName:'Équipe', onOpen:vi.fn(), preview,
      pages:() => [{id:'first',title:'Première',parentId:null},{id:'second',title:'Seconde',parentId:null}],
    });
    expect(preview).not.toHaveBeenCalled();
    const toggle = document.querySelector<HTMLButtonElement>('.palette-preview-toggle')!;
    toggle.click();
    expect(preview.mock.calls[0][0]).toBe('first');
    document.querySelector<HTMLButtonElement>('button[aria-label="Résultat suivant"]')!.click();
    expect(preview.mock.calls[0][1].aborted).toBe(true);
    expect(preview.mock.calls[1][0]).toBe('second');
    toggle.click();
    expect(preview.mock.calls[1][1].aborted).toBe(true);
    expect(document.querySelector('[role=option][aria-selected=true]')?.textContent).toContain('Seconde');
    expect(document.activeElement).toBe(document.querySelector('.palette-input'));
  } finally {
    vi.unstubAllGlobals();
  }
});
