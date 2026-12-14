import {shellText} from './shell-i18n';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { IconBolt20, IconBuilding20, IconClock20, IconEmojiStar20, IconFilter20, IconLock20, IconPeople20, IconSearch20, IconSidebarRight20, IconSliders20, IconTable20, IconChevronDown20 } from '../../src/components/icons';
import { libraryTable } from './library-table';
import { normalize } from './page-search-results';
import { sectionNames } from './page-section';
import { libraryViews, type LibraryView } from './library-route';
import { LibrarySkills } from './library-skills';
import { workspaceTagNames } from './page-tags';
import { pageTagKey, readPageTags } from '../../apps/service-node/src/shell/page-tags';
import type { DesktopPage } from './storage';
import './workspace-library.css';

const views = {
  teamspaces: {label: shellText("Espaces d’équipe"), icon: IconBuilding20, empty: shellText("Aucune page dans les espaces d’équipe.")},
  recents: {label: shellText("Récents"), icon: IconClock20, empty: shellText("Les pages que vous consultez apparaîtront ici.")},
  favorites: {label: shellText("Favoris"), icon: IconEmojiStar20, empty: shellText("Les pages ajoutées à vos favoris apparaîtront ici.")},
  private: {label: shellText("Privé"), icon: IconLock20, empty: shellText("Aucune page privée.")},
  shared: {label: shellText("Partagé"), icon: IconPeople20, empty: shellText("Aucune page partagée.")},
  skills: {label: shellText("Skills"), icon: IconBolt20, empty: ''},
} satisfies Record<LibraryView, {label: string; icon: string; empty: string}>;

export type {LibraryView} from './library-route';
interface LibraryOptions {
  workspaceName: string;
  workspaceKey?: string;
  pages(): DesktopPage[];
  recentIds(): string[];
  visitedAt(id: string): number | undefined;
  view(): LibraryView;
  onViewChange(view: LibraryView): void;
  onOpen(id: string): void;
  onCreate?(): void;
  onClosePeek?(): void;
  hasTeamspaces?: boolean;
  canCreateTeamspace?: boolean;
  onCreateTeamspace?(): void;
  onVisiblePagesChange?(ids: readonly string[]): void;
  selectedPageId?(): string | undefined;
  selectedSkillId?(): string | null;
  onOpenSkill?(id: string | null): void;
  onToggleSidebar?(): void;
}

function Glyph({icon}: {icon: string}) {
  return <span className="library-glyph" aria-hidden="true" dangerouslySetInnerHTML={{__html: icon}}/>;
}

function sectionOf(page: DesktopPage, index: Map<string, DesktopPage>): string | undefined {
  const seen = new Set<string>();
  let cursor: DesktopPage | undefined = page;
  while (cursor && !seen.has(cursor.id)) {
    if (cursor.section) return cursor.section;
    seen.add(cursor.id);
    cursor = cursor.parentId ? index.get(cursor.parentId) : undefined;
  }
  return undefined;
}

function Library({options, publishRows}: {options: LibraryOptions; publishRows(ids: string[]): void}) {
  const view = options.view();
  const teamspaces = view === 'teamspaces';
  const skills = view === 'skills';
  const skillId = skills ? options.selectedSkillId?.() : null;
  const tabs = libraryViews.filter(id => id !== 'teamspaces' || options.hasTeamspaces || teamspaces);
  const create = !skills && (teamspaces ? options.canCreateTeamspace && options.onCreateTeamspace : options.onCreate);
  const peekId = options.selectedPageId?.();
  const tableHost = useRef<HTMLDivElement>(null);
  const grid = useRef<ReturnType<typeof libraryTable> | null>(null);
  useLayoutEffect(() => {
    const host = tableHost.current;
    if (!host) return;
    grid.current = libraryTable(host, id => {
      if (options.pages().some(page => page.id === id)) options.onOpen(id);
    }, () => options.onClosePeek?.(), publishRows);
    return () => { grid.current?.destroy(); grid.current = null; };
  }, [options, publishRows, skills]);
  const heading = useRef<HTMLHeadingElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [tool, setTool] = useState<'filter' | 'display' | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [rootsOnly, setRootsOnly] = useState(false);
  const [tagFilter, setTagFilter] = useState('');
  const [locationVisible, setLocationVisible] = useState(false);
  const [sort, setSort] = useState<'default' | 'asc' | 'desc'>('default');
  const toolId = useId();
  const checkbox = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (tool) checkbox.current?.focus(); }, [tool]);
  useLayoutEffect(() => { heading.current?.focus({preventScroll: true}); }, []);
  useLayoutEffect(() => { if (searchOpen) search.current?.focus(); }, [searchOpen]);
  useEffect(() => {
    if (!tool) return;
    const outside = (event: PointerEvent) => { if (!tools.current?.contains(event.target as Node)) setTool(null); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault(); setTool(null); trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [tool]);

  const pages = options.pages();
  const tags = workspaceTagNames(pages);
  const filterTag = tags.some(tag => pageTagKey(tag) === tagFilter) ? tagFilter : '';
  useEffect(() => {
    if (tagFilter && !filterTag) setTagFilter('');
  }, [filterTag, tagFilter]);
  const index = new Map(pages.map(page => [page.id, page]));
  const recent = new Map(options.recentIds().map((id, i) => [id, i]));
  const needle = normalize(query);
  const rows = pages.filter(page => {
    if (view === 'skills' || (rootsOnly && page.parentId)) return false;
    if (filterTag && !readPageTags(page.tags).some(tag => pageTagKey(tag) === filterTag)) return false;
    if (!normalize(page.title || 'Nouvelle page').includes(needle)) return false;
    if (view === 'recents') return recent.has(page.id) || options.visitedAt(page.id) !== undefined;
    if (view === 'favorites') return page.favorite;
    return sectionOf(page, index) === sectionNames[view === 'teamspaces' ? 'workspace' : view];
  });
  const title = (page: DesktopPage) => page.title || 'Nouvelle page';
  if (sort !== 'default') {
    rows.sort((a, b) => title(a).localeCompare(title(b), 'fr', {numeric: true, sensitivity: 'base'}) * (sort === 'asc' ? 1 : -1));
  } else if (view === 'recents') {
    rows.sort((a,b) => (options.visitedAt(b.id) ?? 0) - (options.visitedAt(a.id) ?? 0)
      || (recent.get(a.id) ?? Infinity) - (recent.get(b.id) ?? Infinity));
  }

  useLayoutEffect(() => {
    if (skills) publishRows([]);
    grid.current?.update(views[view].label, rows, locationVisible
      ? page => index.get(page.parentId ?? '')?.title || options.workspaceName
      : undefined, peekId);
  });
  return <section className={skillId ? undefined : 'workspace-library'} aria-label={skillId || shellText('Bibliothèque')}>
    {!skillId && <><header className="library-titlebar">
      {options.onToggleSidebar && <button type="button" data-desktop-sidebar-toggle="" aria-label={shellText("Afficher ou masquer la barre latérale")}
        title={shellText("Afficher ou masquer la barre latérale")} onClick={options.onToggleSidebar}><Glyph icon={IconSidebarRight20}/></button>}
      <h1 ref={heading} tabIndex={-1}>{shellText("Bibliothèque")}</h1>
      {create && <button type="button" className="library-create" onClick={create}>{teamspaces ? shellText("Nouvel espace d’équipe") : shellText("Nouvelle page")}</button>}
    </header>
    <h2>{views[view].label}</h2>
    <div className="library-toolbar">
      <nav aria-label={shellText("Vues de la bibliothèque")}>
        {tabs.map(id => <button key={id} type="button" aria-current={id === view ? 'page' : undefined}
          onClick={() => { setTool(null); options.onViewChange(id); }}><Glyph icon={views[id].icon}/>{views[id].label}</button>)}
      </nav>
      <label className="library-view-picker"><Glyph icon={IconTable20}/>
        <span>{views[view].label}</span><Glyph icon={IconChevronDown20}/>
        <select aria-label={shellText("Vue de la bibliothèque")} value={view} onChange={event => options.onViewChange(event.currentTarget.value as LibraryView)}>
          {tabs.map(id => <option value={id} key={id}>{views[id].label}</option>)}
        </select>
      </label>
      {!skills && <div className="library-tools" ref={tools} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setTool(null);
      }}>
        <button type="button" aria-label={shellText("Filtrer")} title={shellText("Filtrer")} aria-expanded={tool === 'filter'} aria-controls={tool === 'filter' ? toolId : undefined}
          data-applied={rootsOnly || !!filterTag || undefined} onClick={e => {trigger.current = e.currentTarget; setTool(tool === 'filter' ? null : 'filter');}}><Glyph icon={IconFilter20}/></button>
        <button type="button" aria-label={shellText("Rechercher une page dans cette vue")} title={shellText("Rechercher")} aria-expanded={searchOpen}
          onClick={() => {setTool(null); setSearchOpen(!searchOpen); setQuery('');}}><Glyph icon={IconSearch20}/></button>
        <button type="button" aria-label={shellText("Options d’affichage")} title={shellText("Options d’affichage")} aria-expanded={tool === 'display'} aria-controls={tool === 'display' ? toolId : undefined}
          onClick={e => {trigger.current = e.currentTarget; setTool(tool === 'display' ? null : 'display');}}><Glyph icon={IconSliders20}/></button>
        {tool && <div className="library-menu" id={toolId}>
          {tool === 'filter' ? <>
            <label><input ref={checkbox} type="checkbox" checked={rootsOnly} onChange={e => setRootsOnly(e.target.checked)}/>{shellText("Pages de premier niveau")}</label>
            {tags.length > 0 && <label>{shellText("Tags de la page")} <select value={filterTag} onChange={e => setTagFilter(e.currentTarget.value)}>
              <option value="">{shellText("Tous les tags")}</option>
              {tags.map(tag => <option key={pageTagKey(tag)} value={pageTagKey(tag)}>{tag}</option>)}
            </select></label>}
          </>
            : <><label><input ref={checkbox} type="checkbox" checked={locationVisible} onChange={e => setLocationVisible(e.target.checked)}/>{shellText("Afficher l’emplacement")}</label>
                <label>{shellText("Tri")} <select value={sort} onChange={event => setSort(event.currentTarget.value as typeof sort)}>
                  <option value="default">{shellText("Ordre de la vue")}</option><option value="asc">{shellText("Nom de A à Z")}</option><option value="desc">{shellText("Nom de Z à A")}</option>
                </select></label></>}
        </div>}
      </div>}
    </div></>}
    {skills ? <LibrarySkills workspaceKey={options.workspaceKey} skillId={skillId} onOpenSkill={options.onOpenSkill}
      onOpenLibrary={() => options.onViewChange('recents')} onToggleSidebar={options.onToggleSidebar}/> : <>
    {searchOpen && <div className="library-search"><Glyph icon={IconSearch20}/><input ref={search} type="search" placeholder={shellText("Rechercher dans cette vue…")}
      aria-label={shellText("Rechercher dans cette vue")} value={query} onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === 'Escape') {e.preventDefault(); setSearchOpen(false); setQuery(''); tools.current?.querySelector<HTMLButtonElement>('[title="Rechercher"]')?.focus();} }}/></div>}
    <div ref={tableHost} data-library-grid="" data-blok-interface=""/>
    {rows.length === 0 && <p role="status" className="library-empty">{query || rootsOnly || filterTag ? shellText("Aucune page ne correspond à ce filtre.") : views[view].empty}</p>}
    </>}
  </section>;
}

export function mountWorkspaceLibrary(host: HTMLElement, options: LibraryOptions) {
  const root = createRoot(host);
  let visibleIds: string[] = [];
  const publishRows = (ids: string[]) => {
    if (ids.length === visibleIds.length && ids.every((id, i) => id === visibleIds[i])) return;
    visibleIds = ids;
    options.onVisiblePagesChange?.(ids);
  };
  const refresh = () => flushSync(() => root.render(<Library options={options} publishRows={publishRows}/>));
  refresh();
  return {refresh, getVisiblePageIds: () => [...visibleIds], destroy: () => root.unmount()};
}
