import { nativeBridge } from './ai-client';
import { providerStatus } from './assistant';
import {shellText, shellLocale} from './shell-i18n';
import type { CloudClient } from './cloud/client';
import { styleTextField } from './components/dom';
import { button, el } from './ui/dom';
import { createEmptyState } from './components/dom';
import './mcp-settings.css';

interface McpToken { id: string; label: string; expiresAt: string; lastUsedAt: string | null }
interface IssuedToken { id: string; token: string }
const tokensPath = '/api/mcp/tokens';
const formatDate = (date: string): string => new Date(date).toLocaleDateString(shellLocale());

/**
 * The CLIs Blok can wire to itself in one click. Codex keeps its original data
 * attribute and token label: a Mac already connected must not be disturbed.
 */
const LOCAL_CLIENTS = [
  {
    provider: 'codex' as const, attribute: 'data-desktop-connect-codex', token: 'Codex · Blok local',
    label: () => shellText("Connecter Codex sur ce Mac"),
    ready: () => shellText("Connexion prête. Ouvre un nouveau chat Codex pendant que Blok est ouvert."),
  },
  {
    provider: 'claude' as const, attribute: 'data-desktop-connect-claude', token: 'Claude Code · Blok local',
    label: () => shellText("Connecter Claude sur ce Mac"),
    ready: () => shellText("Connexion prête. Ouvre un nouveau chat Claude Code pendant que Blok est ouvert."),
  },
];

export function mountMcpSettings(content: HTMLElement, client: CloudClient, options: {embedded?: boolean; localCodex?:boolean} = {}): void {
  const panel = el('section', { attribute: 'data-desktop-mcp-panel' });
  const heading = el(options.embedded ? 'h2' : 'h1', {
    attribute: options.embedded ? 'data-desktop-settings-section' : 'data-desktop-settings-title', text: shellText("Accès MCP"),
  });
  const help = el('p', {
    attribute: 'data-desktop-settings-intro',
    text: shellText("Connectez Codex ou un autre client MCP à vos espaces avec vos propres droits. Chaque jeton expire après 90 jours."),
  });
  const status = el('p', { attribute: 'data-desktop-mcp-status', attrs: { role: 'status' } });
  const endpoint = el('div', { attribute: 'data-desktop-mcp-endpoint' });
  const address = (client.origin || location.origin) + '/mcp';
  const url = el('code', { text: address });
  endpoint.append(el('span', { text: shellText("Adresse du serveur") }), url, copyButton(shellText("Copier l’URL"), url, 'Adresse copiée.'));

  const name = el('input', { attribute: 'data-desktop-mcp-name', attrs: {
    type: 'text', maxlength: '80', placeholder: shellText("Nom du client (ex. Codex)"), 'aria-label': shellText("Nom du jeton MCP"),
  } });
  styleTextField(name);
  const form = el('form', { attribute: 'data-desktop-mcp-create' });
  const create = el('button', {
    text: shellText("Créer un jeton"), className: 'blok-button', attribute: 'data-desktop-mcp-primary',
    attrs: { type: 'submit', 'data-desktop-settings-copy': '' },
  });
  form.append(el('label', { text: shellText("Nom du client"), children: [name] }), create);

  const secret = el('div', { attribute: 'data-desktop-mcp-secret' });
  secret.hidden = true;
  let displayedId: string | undefined;
  const listHeading = el(options.embedded ? 'h3' : 'h2', { text: shellText("Jetons d’accès"), attribute: 'data-desktop-mcp-list-heading' });
  const list = el('div', { attribute: 'data-desktop-mcp-list' });
  let revision = 0;
  let busy = false;
  const connects: HTMLButtonElement[] = [];

  function copyButton(label: string, value: HTMLElement, success: string): HTMLButtonElement {
    return button({
      label, attribute: 'data-desktop-settings-copy',
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(value.textContent ?? '');
          if (value.isConnected) status.textContent = success;
        } catch {
          if (!value.isConnected) return;
          const selection = window.getSelection();
          if (selection) {
            const range = document.createRange();
            range.selectNodeContents(value);
            selection.removeAllRanges();
            selection.addRange(range);
          }
          status.textContent = shellText("Copie automatique indisponible. Vous pouvez copier le texte sélectionné.");
        }
      },
    });
  }

  function hideSecret(): void {
    displayedId = undefined;
    secret.hidden = true;
    secret.replaceChildren();
  }

  function showSecret(issued: IssuedToken): void {
    displayedId = issued.id;
    const value = el('code', { attribute: 'data-desktop-settings-path', text: issued.token });
    const copy = copyButton(shellText("Copier le jeton"), value, 'Jeton copié.');
    const hide = button({ label: shellText("Masquer le jeton"), attribute: 'data-desktop-settings-copy', onClick: () => {
      hideSecret();
      name.focus();
    } });
    secret.replaceChildren(
      el('p', { text: shellText("Copiez ce jeton maintenant. Il sera uniquement visible dans ce panneau.") }),
      value, el('div', { attribute: 'data-desktop-mcp-secret-actions', children: [copy, hide] }),
    );
    secret.hidden = false;
    copy.focus();
  }

  function setBusy(value: boolean): void {
    busy = value;
    create.disabled = value;
    for(const node of connects) node.disabled=value;
    name.readOnly = value;
    for (const control of list.querySelectorAll('button')) control.disabled = value;
  }

  async function mutate(operation: () => Promise<void>, failure: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
      if (panel.isConnected) await refresh();
    } catch {
      if (panel.isConnected) status.textContent = failure;
    } finally {
      setBusy(false);
    }
  }

  function tokenRow(token: McpToken): HTMLElement {
    const path = tokensPath + '/' + encodeURIComponent(token.id);
    const text = el('div', { attribute: 'data-desktop-mcp-token-info', children: [
      el('strong', { text: token.label }),
      el('span', { text: token.lastUsedAt ? 'Dernière utilisation le ' + formatDate(token.lastUsedAt) : shellText("Jamais utilisé") }),
      el('span', { text: 'Expire le ' + formatDate(token.expiresAt) }),
    ] });
    const rotate = button({ label: shellText("Renouveler"), attribute: 'data-desktop-settings-copy', onClick: () => mutate(async () => {
      const issued = await client.request<IssuedToken>(path + '/rotate', { method: 'POST' });
      if (!panel.isConnected) return;
      showSecret(issued);
      status.textContent = shellText("Ancien jeton désactivé. Copiez le nouveau.");
    }, 'Impossible de renouveler ce jeton.') });
    const revoke = button({ label: shellText("Révoquer"), attribute: 'data-desktop-settings-copy', onClick: () => mutate(async () => {
      await client.request(path, { method: 'DELETE' });
      if (!panel.isConnected) return;
      if (displayedId === token.id) hideSecret();
      status.textContent = shellText("Jeton révoqué.");
      name.focus();
    }, 'Impossible de révoquer ce jeton.') });
    revoke.setAttribute('data-desktop-mcp-revoke', '');
    return el('div', { attribute: 'data-desktop-mcp-token', children: [
      text, el('span', { attribute: 'data-desktop-mcp-actions', children: [rotate, revoke] }),
    ] });
  }

  async function refresh(): Promise<void> {
    const current = ++revision;
    list.setAttribute('aria-busy', 'true');
    try {
      const { tokens } = await client.request<{tokens: McpToken[]}>(tokensPath);
      if (!panel.isConnected || revision !== current) return;
      if (tokens.length) {
        list.replaceChildren(...tokens.map(tokenRow));
      } else {
        list.replaceChildren(createEmptyState({
          attribute: 'data-desktop-mcp-empty', title: shellText("Aucun jeton actif"),
          description: shellText("Créez un jeton pour connecter votre premier client MCP."),
        }));
      }
    } catch {
      if (!panel.isConnected || revision !== current) return;
      const retry = button({ label: shellText("Réessayer"), attribute: 'data-desktop-settings-copy', onClick: refresh });
      list.replaceChildren(createEmptyState({
        attribute: 'data-desktop-mcp-empty', title: shellText("Impossible de charger les jetons MCP."), action: retry,
      }));
    } finally {
      if (revision === current) list.removeAttribute('aria-busy');
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    const label = name.value.trim();
    if (!label || new TextEncoder().encode(label).length > 80) {
      status.textContent = label ? shellText("Le nom du client est trop long.") : shellText("Donnez un nom au jeton.");
      name.focus();
      return;
    }
    void mutate(async () => {
      const issued = await client.request<IssuedToken>(tokensPath, { method: 'POST', body: JSON.stringify({ label }) });
      if (!panel.isConnected) return;
      name.value = '';
      showSecret(issued);
      status.textContent = shellText("Jeton créé.");
    }, 'Impossible de créer le jeton.');
  });
  list.textContent = shellText("Chargement des jetons…");
  panel.append(heading, help, endpoint, form, status, secret, listHeading, list);
  if(options.localCodex && nativeBridge()) {
    // One button per CLI this Mac actually has. Offering to connect a client
    // that is not installed only teaches the reader that the button lies —
    // and what is installed is a fact the app can simply ask for.
    void Promise.all(LOCAL_CLIENTS.map(async agent =>
      ({agent, installed: await providerStatus(agent.provider).then(s => s.installed, () => false)})))
      .then(found => {
        if(!panel.isConnected) return;
        let previous: HTMLElement = endpoint;
        for(const {agent, installed} of found) {
          if(!installed) continue;
          const connect=button({label:agent.label(),attribute:agent.attribute,onClick:async()=>{
            if(busy) return;
            setBusy(true);
            let issued:IssuedToken|undefined;
            let registered=false;
            try {
              issued=await client.request<IssuedToken>(tokensPath,{method:'POST',body:JSON.stringify({label:agent.token})});
              const old=await nativeBridge()!.invoke('connect_local_codex',{provider:agent.provider,origin:client.origin,token:issued.token});
              registered=true;
              if(typeof old==='string' && old!==issued.id) await client.request(tokensPath+'/'+encodeURIComponent(old),{method:'DELETE'}).catch(()=>undefined);
              status.textContent=agent.ready();
            } catch(error) {
              if(issued && !registered) await client.request(tokensPath+'/'+encodeURIComponent(issued.id),{method:'DELETE'}).catch(()=>undefined);
              status.textContent=shellText("Connexion impossible. ")+(error instanceof Error ? error.message : String(error));
            } finally {setBusy(false);if(panel.isConnected) await refresh();}
          }});
          // The skin hangs on this shared attribute, never on one client's own:
          // a rule naming a single client leaves the next one undressed.
          connect.setAttribute('data-desktop-mcp-connect', '');
          connects.push(connect);
          previous.after(connect);
          previous = connect;
        }
      });
  }
  content.append(panel);
  void refresh();
}
