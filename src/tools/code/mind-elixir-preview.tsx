import MindElixir from 'mind-elixir';
import 'mind-elixir/style.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import type { CodeConfig } from '../../../types/tools/code';
import { DATA_ATTR } from '../../components/constants/data-attributes';
import { safeHref } from '../../components/utils/sanitize-url';
import { resolvePickerTheme } from './language-picker';
import {
  mindMapAtDepth,
  mindMapDepth,
  mindMapPath,
  mindMapReference,
  parseMindElixirSource,
  projectMindMap,
  searchMindMap,
  type MindMapReference,
  type MindMapSource,
} from './mind-elixir-source';
import './mind-elixir-preview.css';

type Translate = (key: string) => string;
type PageLinks = NonNullable<CodeConfig['pageLinks']>;

interface MapOptions {
  pageLinks?: PageLinks;
  t: Translate;
}

function MindMapStatus({ children, sourceAction }: { children: string; sourceAction?: ReactNode }) {
  return (
    <div className="blok-code-mind-map">
      <div className="blok-code-mind-map-controls">
        <p role="status">{children}</p>
        {sourceAction}
      </div>
    </div>
  );
}

function MindMapPreview({ source, sourceAction, pageLinks, t }: MapOptions & { source: MindMapSource; sourceAction?: ReactNode }) {
  const canvas = useRef<HTMLDivElement>(null);
  const instance = useRef<MindElixir<{ pageId: string }> | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [depth, setDepth] = useState(1);
  const depthRef = useRef(1);
  const maxDepth = mindMapDepth(source.nodeData);
  const results = useMemo(() => searchMindMap(source.nodeData, query).slice(0, 8), [source, query]);
  const { getData, pageIds } = useMemo(() => {
    const pageIds = new Map<string, string>();
    const getData = (depth: number) => mindMapAtDepth(source, depth, (pageId) => {
      const href = safeHref(pageLinks?.href?.(pageId) ?? `?page=${encodeURIComponent(pageId)}`);

      if (!href) return undefined;

      pageIds.set(href, pageId);

      return href;
    });

    return { getData, pageIds };
  }, [source, pageLinks]);

  useEffect(() => {
    const map = canvas.current;

    if (!map) return;

    let active = true;
    let observer: ResizeObserver | undefined;
    let linkObserver: MutationObserver | undefined;
    const mind = new MindElixir<{ pageId: string }>({
      el: map,
      editable: false,
      contextMenu: false,
      keypress: false,
      toolBar: false,
      allowUndo: false,
      compact: true,
      theme: resolvePickerTheme() === 'dark' ? MindElixir.DARK_THEME : MindElixir.THEME,
      // The native wheel handler pans on both axes and keeps pinch-to-zoom.
      handleWheel: true,
    });

    const dispose = (): void => {
      if (!active) return;

      active = false;
      observer?.disconnect();
      linkObserver?.disconnect();
      instance.current = null;
      mind.destroy();
    };

    const showError = (): void => {
      if (!active) return;

      dispose();
      setFailed(true);
    };

    void mind.init(getData(Math.min(depthRef.current, Math.max(1, maxDepth)))).then((error) => {
      if (error) {
        showError();

        return;
      }

      if (!active) return;
      instance.current = mind;

      if (pageIds.size > 0) {
        const labelLinks = (): void => {
          for (const link of map.querySelectorAll<HTMLAnchorElement>('a.hyper-link')) {
            const topic = link.parentElement?.querySelector('.text')?.textContent;

            link.setAttribute('aria-label', topic ? `${t('tools.code.mindMapOpenPage')} · ${topic}` : t('tools.code.mindMapOpenPage'));
          }
        };

        labelLinks();
        linkObserver = new MutationObserver(labelLinks);
        linkObserver.observe(map, { childList: true, subtree: true });
      }

      // The preview may mount while its tab or its editor is hidden.
      observer = new ResizeObserver(() => {
        if (map.clientWidth === 0 || map.clientHeight === 0) return;

        observer?.disconnect();
        mind.scaleFit();
      });
      observer.observe(map);
    }).catch(showError);

    return dispose;
  }, [getData, maxDepth, pageIds, t]);

  const zoom = (factor: number): void => {
    const mind = instance.current;

    if (mind) mind.scale(mind.scaleVal * factor);
  };

  const reveal = (id: string): void => {
    const mind = instance.current;
    const path = mindMapPath(source.nodeData, id);

    if (!mind || !path) return;

    for (const ancestor of path.slice(1, -1)) {
      const element = mind.findEle(ancestor.id);

      if (element?.nodeObj.expanded === false) mind.expandNode(element, true, { silent: true });
    }

    const element = mind.findEle(id);

    if (!element) return;

    canvas.current?.querySelector('[data-blok-mind-map-match]')?.removeAttribute('data-blok-mind-map-match');
    element.setAttribute('data-blok-mind-map-match', '');
    mind.scrollIntoView(element, true);
    setQuery('');
  };

  if (failed) return <MindMapStatus sourceAction={sourceAction}>{t('tools.code.mindMapInvalid')}</MindMapStatus>;

  return (
    <div className="blok-code-mind-map" data-blok-testid="code-mind-map">
      <div className="blok-code-mind-map-canvas" ref={canvas} onClickCapture={(event) => {
        if (!pageLinks?.open || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!(event.target instanceof Element)) return;

        const href = event.target.closest('a.hyper-link')?.getAttribute('href');
        const pageId = href ? pageIds.get(href) : undefined;

        if (!pageId) return;

        event.preventDefault();
        event.stopPropagation();
        pageLinks.open(pageId, { event: event.nativeEvent });
      }} />
      <div className="blok-code-mind-map-controls" data-blok-testid="code-mind-map-controls">
        <div className="blok-code-mind-map-search">
          <input
            type="search"
            aria-label={t('tools.code.mindMapSearch')}
            placeholder={t('tools.code.mindMapSearch')}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              const first = results[0];

              if (event.key === 'Enter' && first) {
                event.preventDefault();
                reveal(first.id);
              }
              if (event.key === 'Escape') setQuery('');
            }}
          />
          {query.trim() && (results.length ? (
            <ul className="blok-code-mind-map-results" aria-label={t('tools.code.mindMapResults')}>
              {results.map(({ id, topic, parents }) => (
                <li key={id}><button type="button" onClick={() => reveal(id)}>
                  <span>{topic}</span>
                  {parents.length > 0 && <small>{parents.join(' › ')}</small>}
                </button></li>
              ))}
            </ul>
          ) : <span role="status">{t('popover.nothingFound')}</span>)}
        </div>
        {maxDepth > 1 && <label>
          {t('tools.code.mindMapDepth')}
          <select value={Math.min(depth, maxDepth)} onChange={(event) => {
            const level = Number(event.currentTarget.value);

            depthRef.current = level;
            setDepth(level);
            instance.current?.diffRefresh(getData(level));
          }}>
            {Array.from({ length: maxDepth }, (_, index) => {
              const level = index + 1;

              return <option key={level} value={level}>{level}</option>;
            })}
          </select>
        </label>}
        <div className="blok-code-mind-map-zoom">
          <button type="button" aria-label={t('tools.image.zoomOut')} onClick={() => zoom(0.8)}>−</button>
          <button type="button" aria-label={t('tools.image.zoomIn')} onClick={() => zoom(1.25)}>+</button>
          <button type="button" onClick={() => instance.current?.scaleFit()}>{t('tools.code.mindMapFit')}</button>
        </div>
        {sourceAction}
      </div>
    </div>
  );
}

function LinkedMindMapPreview({ reference, read, open, pageLinks, t }: MapOptions & {
  reference: MindMapReference;
  read?: CodeConfig['readMindMapSource'];
  open?: CodeConfig['openMindMapSource'];
}) {
  const [projection, setProjection] = useState<MindMapSource | null>();

  useEffect(() => {
    if (!read) {
      setProjection(null);

      return;
    }

    const controller = new AbortController();
    let previous: string | null | undefined;
    let reading = false;
    const refresh = async (): Promise<void> => {
      if (controller.signal.aborted || reading || document.visibilityState === 'hidden') return;

      reading = true;
      try {
        const code = await read(reference.pageId, reference.blockId, controller.signal);

        if (controller.signal.aborted || code === previous) return;

        previous = code;
        const view = code && !mindMapReference(code) ? projectMindMap(parseMindElixirSource(code), reference.nodeId) : undefined;

        setProjection(view ?? null);
      } catch {
        if (!controller.signal.aborted) {
          previous = undefined;
          setProjection(null);
        }
      } finally {
        reading = false;
      }
    };

    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    const onVisible = (): void => { void refresh(); };

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [reference, read]);

  const { pageId, blockId } = reference;
  const pageHref = safeHref(pageLinks?.href?.(pageId) ?? '') || `?page=${encodeURIComponent(pageId)}`;
  const sourceHref = `${pageHref.split('#')[0]}#${encodeURIComponent(blockId)}`;
  const sourceAction = (
    <a className="blok-code-mind-map-source" href={sourceHref} onClick={(event) => {
      if (!open || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      event.preventDefault();
      open(pageId, blockId);
    }}>{t('tools.code.mindMapViewSource')}</a>
  );

  if (!projection) {
    return (
      <MindMapStatus sourceAction={sourceAction}>
        {t(projection === null ? 'tools.code.mindMapSourceUnavailable' : 'tools.code.mindMapSourceLoading')}
      </MindMapStatus>
    );
  }

  return <MindMapPreview key={projection.nodeData.id} source={projection} sourceAction={sourceAction} pageLinks={pageLinks} t={t} />;
}

/** Mount the interactive TSX preview while keeping the editable source in the Code block. */
export function mountMindElixir(output: HTMLElement, code: string, t: Translate, config: CodeConfig): () => void {
  const reference = mindMapReference(code);
  const preview = reference
    ? <LinkedMindMapPreview reference={reference} read={config.readMindMapSource} open={config.openMindMapSource} pageLinks={config.pageLinks} t={t} />
    : <MindMapPreview source={parseMindElixirSource(code)} pageLinks={config.pageLinks} t={t} />;
  const host = output.ownerDocument.createElement('div');

  host.className = 'blok-code-mind-map-host';
  host.setAttribute(DATA_ATTR.keyboardOwner, '');
  host.setAttribute(DATA_ATTR.linkOwner, '');
  output.replaceChildren(host);

  const root = createRoot(host);

  root.render(preview);

  return () => {
    root.unmount();
    host.remove();
  };
}
