import { maxPageTags, pageTagKey, pageTagName, readPageTags, type PageTagChanges } from '../../apps/service-node/src/shell/page-tags';
import { IconCross20, IconPlus16 } from '../../src/components/icons';
import { loadSheet } from '../../src/components/utils/lazy-styles';
import { createOptionPill, openSelectEditor, type SelectEditorHandle, type SelectOption } from '@blok/select-editor';
import { shellI18n, shellLocale, shellText } from './shell-i18n';
import type { DesktopPage } from './storage';
import './page-tags.css';

const colors = ['orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red', 'brown'] as const;

function tagOption(label: string): SelectOption {
  let hash = 0;
  for (const letter of pageTagKey(label)) hash = (Math.imul(hash, 31) + letter.codePointAt(0)!) >>> 0;
  return { id: encodeURIComponent(label), label, color: colors[hash % colors.length], position: '' };
}

export function workspaceTagNames(pages: readonly Pick<DesktopPage, 'tags'>[]): string[] {
  const names = new Map<string, string>();
  for (const page of pages) {
    for (const name of readPageTags(page.tags)) {
      const key = pageTagKey(name);
      if (!names.has(key)) names.set(key, name);
    }
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b, shellLocale()));
}

interface PageTagsOptions {
  tags(): string[];
  choices(): string[];
  canEdit(): boolean;
  change(changes: PageTagChanges): void;
}

export function mountPageTags(title: HTMLElement, action: HTMLElement, options: PageTagsOptions) {
  const host = document.createElement('div');
  host.className = 'page-tags-host';
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', shellText("Tags de la page"));
  title.after(host);

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.setAttribute('data-desktop-add-tag', '');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const glyph = document.createElement('span');
  glyph.innerHTML = IconPlus16;
  trigger.append(glyph, shellText("Ajouter un tag"));

  let editor: SelectEditorHandle | null = null;
  let opening = false;
  let mounted = true;
  let displayedTags: string[] | undefined;
  let editable: boolean | undefined;

  function refresh() {
    const tags = options.tags();
    const canEdit = options.canEdit();
    if (canEdit && trigger.parentElement !== action) action.append(trigger);
    if (!canEdit) {
      editor?.close();
      trigger.remove();
    }
    if (displayedTags === tags && editable === canEdit) return;
    displayedTags = tags;
    editable = canEdit;
    if (tags.length > 0) void loadSheet('database');
    host.replaceChildren(...tags.map((tag, index) => {
      const pill = createOptionPill(tagOption(tag));
      pill.setAttribute('data-blok-database-select-chip', encodeURIComponent(tag));
      if (canEdit) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.setAttribute('data-blok-database-select-chip-remove', '');
        remove.setAttribute('aria-label', shellText("Retirer le tag {name}", { name: tag }));
        remove.innerHTML = IconCross20;
        remove.addEventListener('click', () => {
          options.change({add: [], remove: [tag]});
          const buttons = host.querySelectorAll('button');
          (buttons[index] ?? buttons[index - 1] ?? trigger).focus();
        });
        pill.append(remove);
      }
      return pill;
    }));
  }

  async function open() {
    if (opening || editor?.isOpen || !options.canEdit()) return;
    opening = true;
    try {
      await loadSheet('database');
      if (!mounted || !trigger.isConnected || !options.canEdit()) return;
      const tags = options.tags();
      const choices = new Map([...options.choices(), ...tags].map(label => [pageTagKey(label), tagOption(label)] as const));
      let selected = new Set(tags.map(encodeURIComponent));
      const property = {
        id: 'page-tags', name: shellText("Tags de la page"), type: 'multiSelect' as const, position: '',
        optionSort: 'alphabetical' as const, config: { options: [...choices.values()] },
      };
      trigger.setAttribute('aria-expanded', 'true');
      editor = openSelectEditor(property, [...selected], trigger, {
        i18n: shellI18n, readOnly: false, maxSelections: maxPageTags,
        selectOptionToCreate: label => {
          const name = pageTagName(label);
          return name ? tagOption(name) : null;
        },
        onCommit(value) {
          if (!Array.isArray(value) || !value.every(id => typeof id === 'string')) return;
          const next = new Set(value);
          // Keep unrelated tag changes that arrived while the editor was open.
          options.change({
            add: value.filter(id => !selected.has(id)).map(decodeURIComponent),
            remove: [...selected].filter(id => !next.has(id)).map(decodeURIComponent),
          });
          selected = next;
        },
        onClose() {
          editor = null;
          trigger.setAttribute('aria-expanded', 'false');
          if (mounted && document.activeElement === document.body) trigger.focus({ preventScroll: true });
        },
      });
    } finally {
      opening = false;
      if (!editor?.isOpen) trigger.setAttribute('aria-expanded', 'false');
    }
  }

  trigger.addEventListener('click', () => {
    if (editor?.isOpen) editor.close();
    else void open();
  });
  refresh();

  return { refresh, destroy: () => {
    mounted = false;
    editor?.close();
    trigger.remove();
    host.remove();
  } };
}
