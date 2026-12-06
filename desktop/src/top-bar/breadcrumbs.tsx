import {Fragment, useEffect, useRef, useState} from 'react';
import type {RefObject} from 'react';
import {IconDotsHorizontal20} from '../../../src/components/icons';
import {shellText} from '../shell-i18n';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '../components';
import {Glyph, PageMark} from './page-mark';
import type {PageBreadcrumbChoice, PageBreadcrumbItem} from './types';

/** Au-delà, la liste est repliée derrière « N autres ». */
const SHOWN = 6;

interface Level {
  title: string;
  choices: PageBreadcrumbChoice[];
}

/**
 * Le menu d'une miette : la liste des pages de ce niveau, et un cran plus bas
 * pour chaque page qui a des enfants. Les niveaux s'empilent plutôt que de se
 * remplacer, pour que « ‹ Retour » n'ait rien à recalculer.
 */
const CrumbMenu = ({item, onClose}: {item: PageBreadcrumbItem; onClose(): void}) => {
  const [stack, setStack] = useState<Level[]>([{title: item.menuHeading ?? 'Pages', choices: item.menu ?? []}]);
  const [expanded, setExpanded] = useState(false);
  const level = stack[stack.length - 1];
  const shown = expanded ? level.choices : level.choices.slice(0, SHOWN);
  const hidden = level.choices.length - shown.length;

  function descend(choice: PageBreadcrumbChoice) {
    setStack([...stack, {title: choice.title, choices: choice.children ?? []}]);
    setExpanded(false);
  }

  if (!level.choices.length) {
    return <p data-desktop-breadcrumb-menu-heading="">{shellText("Aucune page dans cet espace")}</p>;
  }
  return <>
    <div data-desktop-breadcrumb-menu-heading="">{level.title}</div>
    {stack.length > 1 && <DropdownMenuItem render={<button type="button"/>} data-desktop-breadcrumb-menu-back=""
      closeOnClick={false} onClick={() => { setStack(stack.slice(0, -1)); setExpanded(false); }}>
      {shellText("‹ Retour")}
    </DropdownMenuItem>}
    {shown.map(choice => (
      <div key={choice.id} data-desktop-breadcrumb-menu-row="" {...(choice.current && {'data-current': ''})}>
        <DropdownMenuItem render={<button type="button"/>} data-desktop-breadcrumb-menu-item={choice.id}
          {...(choice.current && {'aria-current': 'page'})}
          onClick={() => { onClose(); choice.onOpen(); }}>
          <PageMark icon={choice.icon} attribute="data-desktop-breadcrumb-menu-icon"/>
          <span>{choice.title}</span>
        </DropdownMenuItem>
        {choice.children?.length ? <DropdownMenuItem render={<button type="button"/>} data-desktop-breadcrumb-menu-children=""
          aria-label={shellText("Sous-pages de {v0}", {v0: choice.title})}
          closeOnClick={false} onClick={() => descend(choice)}>›</DropdownMenuItem> : null}
      </div>
    ))}
    {hidden > 0 && <DropdownMenuItem render={<button type="button"/>} data-desktop-breadcrumb-menu-more=""
      closeOnClick={false} onClick={() => setExpanded(true)}>
      {shellText("{v0} autres", {v0: hidden})}
    </DropdownMenuItem>}
  </>;
};

const Crumb = ({item, current, container}: {item: PageBreadcrumbItem; current: boolean; container: HTMLElement}) => {
  const [open, setOpen] = useState(false);
  const mark = <>
    <PageMark icon={item.icon} attribute="data-desktop-page-toolbar-icon"/>
    <span data-desktop-page-toolbar-title="">{item.title}</span>
  </>;
  const marks = {...(current && {'aria-current': 'page' as const}), title: item.title};

  // Aller à la page l'emporte sur lister ses voisines. La page courante, elle,
  // n'a nulle part où aller : c'est à elle que revient le menu.
  if (item.onOpen) return <button type="button" {...marks} onClick={item.onOpen}>{mark}</button>;
  if (!item.menu) return <span {...marks}>{mark}</span>;
  // Non modal, pour la même raison que le menu de la page.
  return <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger render={<button type="button"/>} {...marks}>{mark}</DropdownMenuTrigger>
    <DropdownMenuContent data-desktop-breadcrumb-menu="" container={container}
      aria-label={shellText("Naviguer entre les pages")}>
      <CrumbMenu item={item} onClose={() => setOpen(false)}/>
    </DropdownMenuContent>
  </DropdownMenu>;
};

const HiddenAncestors = ({items, container}: {items: PageBreadcrumbItem[]; container: HTMLElement}) => {
  const label = shellText("Naviguer entre les pages");
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger render={<button type="button"/>} data-desktop-page-breadcrumb-overflow=""
      aria-label={label} title={label}>
      <Glyph svg={IconDotsHorizontal20}/>
    </DropdownMenuTrigger>
    <DropdownMenuContent data-desktop-breadcrumb-menu="" container={container} aria-label={label}>
      {items.map(item => <div key={item.id} data-desktop-breadcrumb-menu-row="">
        <DropdownMenuItem render={<button type="button"/>} nativeButton data-desktop-breadcrumb-menu-item={item.id}
          disabled={!item.onOpen} onClick={item.onOpen}>
          <PageMark icon={item.icon} attribute="data-desktop-breadcrumb-menu-icon"/>
          <span>{item.title}</span>
        </DropdownMenuItem>
      </div>)}
    </DropdownMenuContent>
  </DropdownMenu>;
};

const Separator = () => <li data-desktop-page-breadcrumb-separator="" aria-hidden="true">/</li>;

export const Breadcrumbs = ({items, container, spareSpace}: {
  items: PageBreadcrumbItem[];
  container: HTMLElement;
  spareSpace: RefObject<HTMLSpanElement | null>;
}) => {
  const trail = useRef<HTMLElement>(null);
  const fullTrail = useRef<HTMLOListElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const canCollapse = items.length > 2;

  useEffect(() => {
    const nav = trail.current;
    const measure = fullTrail.current;
    const spare = spareSpace.current;
    if (!nav || !measure || !spare) return;

    // Le fil et le reste de la ligne gardent ensemble la même largeur quand le fil se replie.
    const update = () => setCollapsed(measure.getBoundingClientRect().width >
      nav.getBoundingClientRect().width + spare.getBoundingClientRect().width + 0.5);
    update();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(update);
    observer.observe(nav);
    observer.observe(spare);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [items, spareSpace]);

  const compact = canCollapse && collapsed;

  return <nav ref={trail} data-desktop-page-breadcrumbs="" aria-label={shellText("Fil d’Ariane")}>
    <ol>
      {items.map((item, index) => {
        const current = index === items.length - 1;
        if (compact && index > 0 && !current) return null;
        return <Fragment key={item.id}>
          {compact && current && <>
            <Separator/>
            <li data-desktop-page-breadcrumb-overflow-item="">
              <HiddenAncestors items={items.slice(1, -1)} container={container}/>
            </li>
          </>}
          {index > 0 && <Separator/>}
          <li data-desktop-page-breadcrumb-item="" data-page-id={item.id}>
            <Crumb item={item} current={current} container={container}/>
          </li>
        </Fragment>;
      })}
    </ol>
    {canCollapse && <div data-desktop-breadcrumb-measure="" aria-hidden="true">
      <ol ref={fullTrail}>
        {items.map(item => <li key={item.id}>
          <span><span data-desktop-page-toolbar-icon=""/><span data-desktop-page-toolbar-title="">{item.title}</span></span>
        </li>)}
      </ol>
    </div>}
  </nav>;
};
