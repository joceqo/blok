import { fireEvent } from '@testing-library/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mountPageTags } from './page-tags';
import type { DesktopPage } from './storage';
import { mountWorkspaceLibrary } from './workspace-library';
import { changePageTags } from '../../apps/service-node/src/shell/page-tags';

let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('article');
  document.body.append(host);
});
afterEach(() => { host.remove(); });

it('opens the tag picker beside the cover action and shows saved tags below the title', async () => {
  const row = document.createElement('div');
  const cover = document.createElement('button');
  cover.setAttribute('data-desktop-add-cover', '');
  const action = document.createElement('span');
  row.append(cover, action);
  const title = document.createElement('h1');
  host.append(row, title);
  let tags = ['Urgent'];
  let editable = true;
  const mounted = mountPageTags(title, action, {
    tags: () => tags,
    choices: () => ['Projet', ...tags],
    canEdit: () => editable,
    change: changes => {
      tags = changePageTags(tags, changes);
      mounted.refresh();
    },
  });
  try {
    const add = () => row.querySelector<HTMLButtonElement>('[data-desktop-add-tag]');
    await vi.waitFor(() => expect(add()).not.toBeNull());
    expect(cover.nextElementSibling?.contains(add())).toBe(true);
    expect(title.nextElementSibling?.querySelector('[data-blok-database-option-pill]')?.textContent?.trim()).toBe('Urgent');
    // The core redraws the icon row. The same action host can be reattached with its trigger.
    const trigger = add();
    row.replaceChildren(cover);
    row.append(action);
    expect(add()).toBe(trigger);
    fireEvent.click(add()!);
    const picker = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-blok-database-select-editor="multiSelect"]');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(picker.querySelector('[data-blok-database-select-chip]')?.textContent?.trim()).toBe('Urgent');
    fireEvent.click(picker.querySelector('[data-blok-database-select-option="Projet"]')!);
    await vi.waitFor(() => expect(tags).toEqual(['Urgent', 'Projet']));
    const search = picker.querySelector<HTMLInputElement>('[data-blok-database-select-search]')!;
    // Another writer may edit the page while the picker is open.
    tags = [...tags,'Travail collectif'];
    mounted.refresh();
    fireEvent.input(search, {target:{value:'   À relire   '}});
    expect(picker.querySelector('[data-blok-database-select-create]')?.textContent).toContain('À relire');
    fireEvent.keyDown(search, {key:'Enter'});
    expect(tags).toEqual(['Urgent','Projet','Travail collectif','À relire']);
    fireEvent.click(picker.querySelector('[data-blok-database-select-chip="Urgent"] button')!);
    expect(tags).toEqual(['Projet','Travail collectif','À relire']);
    expect(picker.querySelector('[data-blok-database-select-option-menu]')).toBeNull();
    editable = false;
    mounted.refresh();
    await vi.waitFor(() => expect(add()).toBeNull());
    expect([...host.querySelectorAll('.page-tags-host [data-blok-database-option-pill]')].map(label => label.textContent)).toEqual(tags);
    expect(host.querySelector('[data-blok-database-select-chip-remove]')).toBeNull();
  } finally { mounted.destroy(); }
});

it('filters the current library view by tag and updates peek navigation', async () => {
  const pages: DesktopPage[] = [
    {id:'a', title:'Projet A', parentId:null, tags:['Projet']},
    {id:'b', title:'Projet B', parentId:null, tags:['PROJET', 'Urgent']},
    {id:'c', title:'Brouillon', parentId:null},
  ];
  const library = mountWorkspaceLibrary(host, {
    workspaceName:'Atelier',
    pages:() => pages,
    view:() => 'recents',
    recentIds:() => ['a','b','c'],
    visitedAt:() => undefined,
    onViewChange:vi.fn(),
    onOpen:vi.fn(),
  });
  try {
    fireEvent.click(host.querySelector<HTMLButtonElement>('button[aria-label="Filtrer"]')!);
    const select = await vi.waitFor(() => {
      const filter = host.querySelector<HTMLSelectElement>('.library-menu select');
      expect(filter).not.toBeNull();
      return filter!;
    });
    expect([...select.options].map(option => option.value)).toEqual(['','projet','urgent']);
    fireEvent.change(select, {target:{value:'projet'}});
    await vi.waitFor(() => expect(library.getVisiblePageIds()).toEqual(['a','b']));
    fireEvent.change(select, {target:{value:'urgent'}});
    await vi.waitFor(() => expect(library.getVisiblePageIds()).toEqual(['b']));
    pages[1]!.tags = ['PROJET'];
    library.refresh();
    await vi.waitFor(() => expect(library.getVisiblePageIds()).toEqual(['a','b','c']));
  } finally { library.destroy(); }
});
