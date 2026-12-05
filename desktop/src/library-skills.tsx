import { mountHostRowSheet } from '@blok/page-sheet';
import { mountPageTable, type PageTableData } from '@blok/page-table';
import { Blok, defaultTools, type OutputData } from '@bloklabs/core/full';
import { Code } from '@bloklabs/core/tools';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconRefresh20, IconSearch20 } from '../../src/components/icons';
import { segmentsToHtml } from '../../src/shared/rich-text/segments-to-html';
import { Button } from './components';
import { librarySkillUrl } from './library-route';
import { skillDiscovery } from './library-skill-discovery';
import { readSkillInventory, SkillFileLocation, type Skill, type SkillFile, type SkillInventory } from './library-skill-files';
import { localSkillModeKey, readLocalSkillMode, readSkillSelection, skillSelectionKey, type LocalSkillMode } from './library-skill-preferences';
import { nativeBridge } from './native-runtime';
import { normalize } from './page-search-results';
import { shellI18n, shellLocale, shellText } from './shell-i18n';
import { TopBar } from './top-bar/top-bar';

const sections = ['installed', 'enabled', 'discover'] as const;
type Section = typeof sections[number];
type ColumnOrders = Partial<Record<Section, string[]>>;
const skillTools = { ...defaultTools, code: { class: Code }, skillFileLocation: { class: SkillFileLocation } };
const skillIcon = '🛠️';

function columns(discover: boolean, agents: readonly string[]): PageTableData['schema'] {
  return [
    { id: 'name', name: shellText(discover ? 'Catalogue' : 'Nom'), type: 'title', position: 'a0' },
    ...(discover ? [
      { id: 'source', name: shellText('Lien'), type: 'url', position: 'a1' },
      { id: 'description', name: shellText('Description'), type: 'text', position: 'a2' },
    ] as const : [
      { id: 'source', name: shellText('Source'), type: 'url', position: 'a1', url: { showFullUrl: true } },
      { id: 'description', name: shellText('Description'), type: 'text', position: 'a2' },
      { id: 'agents', name: shellText('Agents détectés'), type: 'multiSelect', position: 'a3',
        config: { options: agents.map((agent, index) => ({ id: agent, label: agent, position: `a${index}` })) } },
      { id: 'enabled', name: shellText('Activer dans Blok'), type: 'checkbox', position: 'a4' },
      { id: 'variants', name: shellText('Variantes'), type: 'number', position: 'a5' },
    ] as const),
  ];
}

function mountSkillTable(host: HTMLElement, sheetHost: HTMLElement, callbacks: {
  onPeek(id?: string): void;
  onExpand(id: string): boolean;
  onToggle(id: string, checked: boolean): void;
  onColumnOrderChange(columns: string[]): void;
}) {
  const drawer = mountHostRowSheet(sheetHost, { i18n: shellI18n, titlePropertyId: 'name', onPeek: callbacks.onPeek,
    onExpand: callbacks.onExpand, descriptionPropertyId: 'skillBody', editorConstructor: Blok,
    toolsConfig: { tools: skillTools },
    editableCheckbox: 'enabled', onToggleCheckbox: callbacks.onToggle });
  let schema: PageTableData['schema'] = [];
  const grid = mountPageTable(host, {
    i18n: shellI18n,
    openTitleOnClick: true,
    open: drawer.open,
    close: drawer.close,
    onVisibleRowsChange: rows => drawer.update(schema, rows),
    onColumnOrderChange: callbacks.onColumnOrderChange,
    toggleCheckbox: (id, property, checked) => {
      if (property === 'enabled') callbacks.onToggle(id, checked);
    },
  });

  return {
    update(data: PageTableData) {
      schema = data.schema;
      grid.update(data);
    },
    destroy() {
      drawer.destroy();
      grid.destroy();
    },
  };
}

function readColumnOrders(key: string): ColumnOrders {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (typeof saved !== 'object' || saved === null) return {};
    return Object.fromEntries(sections.flatMap(section => {
      const order: unknown = (saved as Record<string, unknown>)[section];
      if (!Array.isArray(order)) return [];
      const ids = order.filter(id => typeof id === 'string');
      if (section !== 'discover' && !ids.includes('source')) {
        ids.splice(ids.indexOf('name') + 1, 0, 'source');
      }
      return [[section, ids]];
    }));
  } catch { return {}; }
}

function skillBody(files: SkillFile[]): OutputData {
  if (!files.length) return { blocks: [{ type: 'paragraph', data: { text:
    shellText('Le SKILL.md n’est pas accessible dans cette session.') } }] };

  return { blocks: files.flatMap((file, index) => [
    { type: 'header', data: { level: 2, text: files.length === 1 ? 'SKILL.md' : shellText('SKILL.md · variante {index}', { index: index + 1 }) } },
    ...file.paths.map(path => ({ type: 'skillFileLocation', data: { path } })),
    { type: 'code', data: { code: file.markdown, language: 'markdown', wrapLines: true } },
  ]) };
}

function SkillDocument({ skill, files }: { skill: Skill; files?: SkillFile[] }) {
  const holder = useRef<HTMLDivElement>(null);
  const focusedTitle = useRef(false);
  useEffect(() => {
    if (!holder.current) return;
    const editorHost = document.createElement('div');
    holder.current.append(editorHost);
    const blocks: OutputData['blocks'] = [];
    if (skill.description) blocks.push({ type: 'paragraph', data: { text: segmentsToHtml([{ text: skill.description }]) } });
    if (skill.agents.length) blocks.push({ type: 'paragraph', data: {
      text: segmentsToHtml([{ text: `${shellText('Agents détectés')} · ${skill.agents.join(', ')}` }]), textColor: 'gray',
    } });
    if (skill.source) blocks.push({ type: 'paragraph', data: {
      text: segmentsToHtml([{ text: shellText('Source'), marks: { link: { href: skill.source.url } } }]),
    } });
    const editor = new Blok({ holder: editorHost, readOnly: true, tools: skillTools, pageTitle: true,
      i18n: { locale: shellLocale() }, data: { title: skill.id, icon: { type: 'emoji', value: skillIcon },
        blocks: [...blocks, ...skillBody(files ?? []).blocks] } });
    void editor.isReady.then(() => {
      const title = editorHost.querySelector<HTMLElement>('[data-blok-page-title]');
      if (!title || !editorHost.isConnected || focusedTitle.current) return;
      title.tabIndex = -1;
      title.focus({preventScroll: true});
      focusedTitle.current = true;
    }).catch(() => undefined);
    return () => { editorHost.remove(); editor.destroy(); };
  }, [files, skill]);

  return <div ref={holder}/>;
}

function SkillPageToolbar({ skillId, onOpenSkills, onOpenLibrary, onToggleSidebar }: {
  skillId: string;
  onOpenLibrary?(): void;
  onOpenSkills(): void;
  onToggleSidebar?(): void;
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return <div data-desktop-page-toolbar="" ref={setContainer}>
    {container && <TopBar container={container} fullWidth={false} favorite={false} peers={[]}
      items={[
        { id: 'library:root', title: shellText('Bibliothèque'), icon: '📚', onOpen: onOpenLibrary },
        { id: 'library:skills', title: shellText('Skills'), icon: '⚡', onOpen: onOpenSkills },
        { id: `skill:${skillId}`, title: skillId, icon: skillIcon },
      ]}
      onToggleSidebar={onToggleSidebar}
      onFullWidthChange={() => {}} onHistoryOpen={() => {}}
      options={{ readOnly: true, storedOnDevice: true, pageUrl: () => librarySkillUrl(new URL(location.href), skillId).href }}/>}
  </div>;
}

export const LibrarySkills = ({ workspaceKey, skillId, onOpenSkill, onOpenLibrary, onToggleSidebar }: {
  workspaceKey?: string;
  skillId?: string | null;
  onOpenSkill?(id: string | null): void;
  onOpenLibrary?(): void;
  onToggleSidebar?(): void;
}) => {
  const key = skillSelectionKey(workspaceKey);
  const columnKey = `${key}:columns`;
  const [enabled, setEnabled] = useState(() => readSkillSelection(key));
  const [mode, setMode] = useState(readLocalSkillMode);
  const [columnOrders, setColumnOrders] = useState(() => readColumnOrders(columnKey));
  const [section, setSection] = useState<Section>('installed');
  const [query, setQuery] = useState('');
  const [peekedId, setPeekedId] = useState<string>();
  const [inventory, setInventory] = useState<SkillInventory>();
  const [inventoryFailed, setInventoryFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState('');
  const refreshInventory = useRef<(announce?: boolean) => void>(() => undefined);
  const tableHost = useRef<HTMLDivElement>(null);
  const sheetHost = useRef<HTMLDivElement>(null);
  const table = useRef<ReturnType<typeof mountSkillTable> | null>(null);
  const activeSection = useRef(section);
  const inDetail = !!skillId;
  const labels = {
    installed: shellText('Installés'),
    enabled: shellText('Activés'),
    discover: shellText('Découvrir'),
  };
  const discover = section === 'discover';
  const isPaused = section === 'enabled' && mode === 'paused';
  const searchLabel = shellText(discover ? 'Rechercher un catalogue' : 'Rechercher un skill');
  const loadingFiles = !discover && !inventory && !inventoryFailed;
  const schema = useMemo(() => columns(discover,
    [...new Set(inventory?.skills.flatMap(skill => skill.agents))].sort()), [discover, inventory]);
  const needle = normalize(query.trim());
  const rows = useMemo<PageTableData['rows']>(() => {
    if (discover) return skillDiscovery.filter(catalog =>
      normalize(`${catalog.name} ${shellText(catalog.description)}`).includes(needle)).map((catalog, index) => ({
      id: catalog.url, position: String(index),
      properties: { name: catalog.name, description: shellText(catalog.description), source: catalog.url },
    }));
    if (!inventory || isPaused) return [];
    return inventory.skills.filter(skill => (section !== 'enabled' || mode === 'all' || enabled.has(skill.id))
      && normalize(`${skill.id} ${skill.description} ${skill.agents.join(' ')}`).includes(needle))
      .map((skill, index) => ({ id: skill.id, position: String(index), properties: {
        name: skill.id, source: skill.source?.url ?? '', description: skill.description, agents: skill.agents,
        enabled: enabled.has(skill.id), variants: skill.variants,
        skillBody: skillBody(inventory.files.get(skill.id) ?? []),
      } }));
  }, [discover, enabled, inventory, isPaused, mode, needle, section]);

  useEffect(() => {
    const request = new AbortController();
    let revision = 0;
    let previous = '';
    const refresh = async (announce = false) => {
      const current = ++revision;
      setRefreshing(true);
      if (announce) setRefreshNotice('');
      try {
        const next = await readSkillInventory(request.signal);
        if (request.signal.aborted || current !== revision) return;
        const encoded = JSON.stringify([next.skills, [...next.files]]);
        if (encoded !== previous) {
          previous = encoded;
          setInventory(next);
        }
        setInventoryFailed(false);
        if (announce) setRefreshNotice(shellText('Inventaire actualisé.'));
      } catch {
        if (!request.signal.aborted && current === revision) {
          setInventoryFailed(true);
          if (announce) setRefreshNotice(shellText('Actualisation impossible.'));
        }
      } finally {
        if (!request.signal.aborted && current === revision) setRefreshing(false);
      }
    };
    refreshInventory.current = refresh;
    void refresh();
    const onFocus = () => { if (!request.signal.aborted) void refresh(); };
    const syncMode = (event: StorageEvent) => { if (event.key === localSkillModeKey) setMode(readLocalSkillMode()); };
    if (nativeBridge()) window.addEventListener('focus', onFocus);
    window.addEventListener('storage', syncMode);
    return () => {
      request.abort();
      refreshInventory.current = () => undefined;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('storage', syncMode);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tableHost.current || !sheetHost.current) return;
    const mounted = mountSkillTable(tableHost.current, sheetHost.current, {
      onPeek: setPeekedId,
      onExpand(id) {
        if (!onOpenSkill || activeSection.current === 'discover') return false;
        setPeekedId(undefined);
        onOpenSkill(id);
        return true;
      },
      onToggle(id, checked) {
        setEnabled(previous => {
          const updated = new Set(previous);
          if (checked) updated.add(id);
          else updated.delete(id);
          return updated;
        });
      },
      onColumnOrderChange(order) {
        const view = activeSection.current;
        setColumnOrders(previous => ({ ...previous, [view]: order }));
      },
    });
    table.current = mounted;
    return () => { mounted.destroy(); table.current = null; };
  }, [inDetail, onOpenSkill]);

  useLayoutEffect(() => {
    try { localStorage.setItem(key, JSON.stringify([...enabled])); } catch { /* Session only. */ }
  }, [enabled, key]);

  useLayoutEffect(() => {
    try { localStorage.setItem(columnKey, JSON.stringify(columnOrders)); } catch { /* Session only. */ }
  }, [columnKey, columnOrders]);

  const label = labels[section];
  const columnOrder = columnOrders[section];
  useLayoutEffect(() => {
    activeSection.current = section;
    table.current?.update({ label, schema, rows, peekedId, columnOrder, titlePropertyId: 'name',
      widths: { name: discover ? 215 : 235, description: discover ? 360 : 300, source: 190, agents: 205, enabled: 170, variants: 90 } });
  }, [columnOrder, discover, inDetail, label, onOpenSkill, peekedId, rows, schema, section]);

  if (skillId) {
    const skill = inventory?.skills.find(item => item.id === skillId);
    return <>
      <SkillPageToolbar skillId={skillId} onOpenSkills={() => onOpenSkill?.(null)}
        onOpenLibrary={onOpenLibrary} onToggleSidebar={onToggleSidebar}/>
      <article data-library-skill-detail="" data-desktop-document="" data-has-page-icon="">
        {skill ? <SkillDocument key={skill.id} skill={skill} files={inventory?.files.get(skillId)}/>
          : <p role="status">{inventoryFailed ? shellText('Impossible de lire les skills locaux.')
            : !inventory ? shellText('Chargement des skills…')
            : shellText('Ce skill n’est pas installé sur cet appareil.')}</p>}
      </article>
    </>;
  }

  return <section className="library-skills" aria-label={shellText('Bibliothèque de skills')}>
    <div className="library-toolbar">
      <nav aria-label={shellText('Vues des skills')}>
        {sections.map(item => <Button key={item} variant="plain" aria-current={section === item ? 'page' : undefined}
          onClick={() => { setSection(item); setQuery(''); }}>{labels[item]}</Button>)}
      </nav>
      <label className="library-search">
        <span className="library-glyph" aria-hidden="true" dangerouslySetInnerHTML={{__html: IconSearch20}}/>
        <input type="search" aria-label={searchLabel} placeholder={`${searchLabel}…`}
          value={query} onChange={event => setQuery(event.currentTarget.value)}/>
      </label>
      {!discover && <div className="library-skills-controls">
        <select className="library-skills-mode" value={mode}
          aria-label={shellText('Disponibilité des skills locaux dans Blok')}
          title={shellText('Mode global de Blok sur cet appareil')}
          onChange={event => {
            const next = event.currentTarget.value as LocalSkillMode;
            try { localStorage.setItem(localSkillModeKey, next); } catch { /* Session only. */ }
            setMode(next);
          }}>
          <option value="selected">{shellText('Skills cochés')}</option>
          <option value="all">{shellText('Tous les skills locaux')}</option>
          <option value="paused">{shellText('Skills locaux en pause')}</option>
        </select>
        <Button type="button" variant="ghost" onClick={() => refreshInventory.current(true)} disabled={refreshing}>
          <span className="library-glyph" aria-hidden="true" dangerouslySetInnerHTML={{__html: IconRefresh20}}/>
          {refreshing ? shellText('Actualisation…') : shellText('Actualiser')}
        </Button>
      </div>}
    </div>

    {section === 'installed' && <p className="library-skills-hint">{shellText('Skills repérés sur cet appareil. Coche ceux que tu veux retrouver dans l’assistant de Blok.')}</p>}
    {section === 'enabled' && <p className="library-skills-hint">{shellText(isPaused
      ? 'Les skills locaux sont en pause dans Blok. Ta sélection est conservée.'
      : 'Skills disponibles dans l’assistant de Blok, dans « Ajouter au message → Skills ».')}</p>}
    <div ref={tableHost} id={discover ? undefined : 'library:skills'} data-library-grid="" data-library-skills-grid="" data-blok-interface=""/>
    <div ref={sheetHost}/>
    {!discover && refreshNotice && <p className="library-empty" role="status">{refreshNotice}</p>}
    {rows.length === 0 && !isPaused && <p className="library-empty" role="status">{loadingFiles
      ? shellText('Chargement des skills…') : inventoryFailed && !inventory
      ? shellText('Impossible de lire les skills locaux.') : needle
      ? shellText(discover ? 'Aucun catalogue ne correspond à cette recherche.' : 'Aucun skill ne correspond à cette recherche.')
      : section === 'enabled' ? shellText('Coche un skill dans Installés pour le retrouver ici.')
        : shellText('Aucun inventaire local disponible dans cette session.')}</p>}
  </section>;
};
