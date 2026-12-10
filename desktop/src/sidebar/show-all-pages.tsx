import { shellText, shellLocale } from '../shell-i18n';
import { useEffect, useRef, useState } from 'react';
import { ScrollThumb } from '../../../src/components/utils/scroll-thumb';
import type { ShellPage } from '@blok/sidebar';
import type { LibraryView } from '../library-route';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, SearchField } from '../components';
import { SidebarIcon } from './sidebar-icon';
import { PageIcon } from './page-row';
import { useTree } from './tree-context';

/**
 * La ligne « ··· Tout afficher » sous une section coupée par sa limite, comme
 * Notion : elle ouvre les pages qui ne tiennent pas, avec une recherche et un
 * accès à la bibliothèque.
 */
export const ShowAllPages = ({ pages, libraryView }: { pages: ShellPage[]; libraryView?: LibraryView }) => {
  const { options } = useTree();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // Le portail se monte dans le shell, où vivent les jetons du menu.
  const [host, setHost] = useState<HTMLElement | null>(null);
  const needle = search.trim().toLocaleLowerCase(shellLocale());
  const matches = needle
    ? pages.filter((page) => page.title.toLocaleLowerCase(shellLocale()).includes(needle))
    : pages;
  const openLibrary = libraryView && options.onOpenLibrarySection;
  const list = useRef<HTMLDivElement>(null);
  // Une barre native se ferait couper par les coins de la carte.
  useEffect(() => {
    const scroller = list.current;
    const host = scroller?.closest<HTMLElement>('[data-blok-sidebar-show-all-panel]');
    if (!open || !scroller || !host) return;
    const thumb = new ScrollThumb({ host, scroller });
    thumb.update();
    return () => thumb.destroy();
  }, [open]);
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next, event) => {
        if (next) setHost(event.trigger?.closest<HTMLElement>('[data-blok-shell]') ?? null);
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <DropdownMenuTrigger
        render={<Button variant="plain" type="button" />}
        data-blok-sidebar-shortcut=""
        data-blok-sidebar-show-all=""
      >
        <SidebarIcon name="more" />
        {shellText('Tout afficher')}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-blok-sidebar-menu=""
        data-blok-sidebar-show-all-panel=""
        aria-label={shellText('Tout afficher')}
        side="right"
        align="end"
        sideOffset={4}
        collisionPadding={8}
        collisionAvoidance={{ align: 'shift', side: 'flip' }}
        container={host}
      >
        <SearchField
          placeholder={shellText('Rechercher…')}
          aria-label={shellText('Rechercher…')}
          value={search}
          autoFocus
          onChange={(event) => setSearch(event.currentTarget.value)}
          // Le menu prend les touches imprimables pour sa recherche au clavier.
          onKeyDown={(event) => {
            if (event.key !== 'Escape' && event.key !== 'ArrowDown') event.stopPropagation();
          }}
        />
        <div
          ref={list}
          data-blok-sidebar-show-all-list=""
        >
          {matches.map((page) => (
            <DropdownMenuItem
              key={page.id}
              data-blok-sidebar-show-all-page=""
              onClick={() => options.onOpen(page.id)}
            >
              <span data-blok-sidebar-glyph="" aria-hidden="true">
                <PageIcon icon={page.icon} />
              </span>
              <span data-blok-sidebar-label="">{page.title}</span>
            </DropdownMenuItem>
          ))}
        </div>
        {openLibrary && (
          <DropdownMenuItem
            data-blok-sidebar-show-all-library=""
            onClick={() => openLibrary(libraryView)}
          >
            {shellText('Ouvrir dans la bibliothèque')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
