import {shellText} from './shell-i18n';
import { createAiClient, aiChanged, nativeBridge, selectionKey, type AiClient, type AiConfig, type AiScope } from './ai-client';
import { agentProviderUsage, providerStatus } from './assistant';
import { agentUsageCard, agentUsageSkeleton } from './agent-usage';
import { createChoice, styleTextField } from './components/dom';
import type { WorkspaceRef } from './workspace-registry';
import './ai-settings.css';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag); item.textContent = text; return item;
}
function button(text: string, run: () => void): HTMLButtonElement {
  const item = node('button', text); item.type = 'button'; item.classList.add('blok-button'); item.addEventListener('click', run); return item;
}
const sourceLabel = (source: AiConfig['effective']['source']): string => source === 'personal' ? 'Clé personnelle' : source === 'workspace' ? 'Clé du workspace' : 'Aucune clé configurée';

interface LocalEmbeddingProbe {
  dimension: number;
  elapsedMs: number;
  matches: {question: string; found: string; expected: string | null; similarity: number}[];
}

interface IndexingMeasurement {
  computed: number;
  ms: number;
  peakRss?: number;
  tokens: number | null;
}
interface EmbeddingTrialScore {
  correct: number;
  top3: number;
  indexing: IndexingMeasurement & {fullBuild?: IndexingMeasurement};
}
interface EmbeddingComparison {
  labelled: number;
  absent: number;
  deltaPoints: number;
  gained: string[];
  lost: string[];
  baseline: EmbeddingTrialScore;
  candidate: EmbeddingTrialScore;
}

export function mountAiSettings(container: HTMLElement, ref: WorkspaceRef, client: AiClient = createAiClient(ref)): {destroy(): void} {
  let dead = false;
  let generation = 0;
  let modelTimer: ReturnType<typeof setTimeout> | undefined;
  let indexTimer: ReturnType<typeof setTimeout> | undefined;
  const choices: {destroy():void}[] = [];
  let gate = new AbortController();
  container.setAttribute('data-ai-settings','');
  const heading = node('h1', shellText("Assistant IA")); heading.setAttribute('data-desktop-settings-title','');
  const intro = node('p', shellText("Choisissez le modèle qui répond dans l’assistant. Votre clé personnelle est prioritaire sur celle du workspace.")); intro.setAttribute('data-desktop-settings-intro','');
  const body = node('div');
  const status = node('p'); status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
  const tabs = node('div'); tabs.className = 'ai-usage-segment ai-settings-tabs';
  const preferences = node('div');
  const usage = node('div'); usage.hidden = true;
  const overview = button(shellText('Configuration'), () => select(false));
  const statistics = button(shellText('Statistiques'), () => select(true));
  statistics.setAttribute('data-ai-statistics','');
  overview.setAttribute('aria-pressed','true'); statistics.setAttribute('aria-pressed','false');
  tabs.append(overview,statistics);
  const engineSection = node('section');
  const engineLabel = shellText('Fournisseur des discussions');
  const key = selectionKey(ref);
  const stored = localStorage.getItem(key) ?? 'auto';
  const engines = [
    {value:'auto', label:shellText('Automatique')},
    {value:'openai', label:'OpenAI'},
    ...(nativeBridge() ? [{value:'codex',label:'Codex'}, {value:'claude',label:'Claude Code'}] : []),
  ];
  if (!engines.some(engine => engine.value === stored))
    engines.push({value:stored, label:stored.startsWith('openai:') ? 'OpenAI · ' + stored.slice(7) : stored});
  const engineChoice = createChoice({label:engineLabel, value:stored, options:engines, onChange:value => {
    localStorage.setItem(key, value);
    aiChanged();
  }});
  engineSection.append(node('h2', engineLabel), engineChoice.element);
  preferences.append(intro,engineSection,body,status);
  container.append(heading,tabs,preferences,usage);
  let disposeUsage: (()=>void) | undefined;
  let viewGeneration = 0;
  function select(showUsage:boolean) {
    const view = ++viewGeneration;
    preferences.hidden = showUsage;
    usage.hidden = !showUsage;
    overview.setAttribute('aria-pressed',String(!showUsage));
    statistics.setAttribute('aria-pressed',String(showUsage));
    disposeUsage?.(); disposeUsage=undefined;
    if (!showUsage) return;
    usage.textContent=shellText('Chargement…');
    void import('./ai-usage-panel').then(({mountUsage}) => {
      if (!dead && view===viewGeneration) disposeUsage=mountUsage(usage,ref,client);
    }).catch(error=>{if (!dead && view===viewGeneration) usage.textContent=String(error);});
  }

  const notify = (error: unknown): void => { if (!dead) status.textContent = error instanceof Error ? error.message : String(error); };
  const mutate = async (action: () => Promise<unknown>, form: HTMLElement): Promise<void> => {
    const controls = [...form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')];
    controls.forEach((control)=>{control.disabled=true;}); status.textContent=shellText("Enregistrement…");
    try {
      await action();
      form.querySelectorAll<HTMLInputElement>('input[type=password]').forEach(input=>{input.value='';});
      aiChanged(); await render();
      if (!dead) status.textContent=shellText("Configuration enregistrée.");
    } catch (error) { notify(error); }
    finally { controls.forEach((control)=>{control.disabled=false;}); }
  };
  const section = (scope: AiScope, config: AiConfig, stamp: number): HTMLElement => {
    const credential = config[scope];
    const title = scope === 'personal' ? 'Ma clé OpenAI' : 'OpenAI pour le workspace';
    const area = node('section'); area.setAttribute('data-ai-scope',scope); area.append(node('h2',title));
    area.append(node('p', scope === 'personal'
      ? ref.kind === 'local' ? shellText("Conservée dans le trousseau de ce Mac.") : shellText("Réservée à votre compte sur ce serveur. Elle remplace la clé du workspace pour vos demandes.")
      : shellText("Utilisée par les membres qui n’ont pas de clé personnelle. Seuls les administrateurs peuvent la modifier.")));
    const state = node('p', credential.configured ? shellText("Clé enregistrée · valeur masquée") : shellText("Aucune clé enregistrée")); area.append(state);
    const key = styleTextField(node('input')); key.type='password'; key.autocomplete='new-password'; key.spellcheck=false; key.maxLength=4096;
    key.setAttribute('aria-label', scope === 'personal' ? shellText("Clé API personnelle OpenAI") : shellText("Clé API OpenAI du workspace")); key.placeholder=credential.configured ? shellText("Nouvelle clé pour remplacer l’actuelle") : shellText("Collez votre clé API OpenAI");
    const form=node('form'); const actions=node('div'); actions.setAttribute('data-ai-actions','');
    const save=button(credential.configured ? shellText("Remplacer la clé") : shellText("Enregistrer la clé"),()=>undefined); save.type='submit'; save.disabled=true;
    key.addEventListener('input',()=>{save.disabled=key.value.trim().length === 0;});
    actions.append(save);
    if (credential.configured) actions.append(button(shellText("Retirer la clé"),()=>{void mutate(()=>client.remove(scope), area);}));
    form.append(key,actions); form.addEventListener('submit',(event)=>{event.preventDefault();const apiKey=key.value.trim();if(apiKey)void mutate(()=>client.save(scope,{apiKey}),area);});
    area.append(form);
    if (credential.configured) {
      const models=node('div'); models.setAttribute('data-ai-models',''); area.append(models);
      const refresh = async (): Promise<void> => {
        models.replaceChildren(node('p',shellText("Chargement des modèles…")));
        try {
          const result=await client.models(scope,gate.signal);
          if(dead || stamp !== generation) return;
          const available=[...new Set(result.models.map(model=>model.id))].sort();
          const options=[{value:'',label:shellText("Choisir un modèle"),disabled:true},...available.map(id=>({value:id,label:id}))];
          if(credential.model && !available.includes(credential.model)) options.push({value:credential.model,label:shellText("{v0} (enregistré)", {v0: credential.model})});
          const choice=createChoice({label:shellText("Modèle OpenAI {v0}", {v0: scope === 'personal' ? 'personnel' : 'du workspace'}),value:credential.model,options,onChange:(model)=>{void mutate(()=>client.save(scope,{model}),area);}});
          choices.push(choice); models.replaceChildren(node('h3',shellText("Modèle par défaut")), choice.element);
          models.append(button(shellText("Actualiser les modèles"),()=>{choice.destroy();void refresh();}));
          if(!available.length) models.append(node('p',shellText("Aucun modèle de texte disponible pour cette clé.")));
        } catch(error) {
          if(dead || stamp !== generation) return;
          models.replaceChildren(node('p',error instanceof Error ? error.message : String(error)),button(shellText("Réessayer"),()=>{void refresh();}));
        }
      }; void refresh();
    }
    return area;
  };
  // The search by meaning: off, OpenAI, or the model on this Mac. A private page is never read.
  const semanticSection = (config: AiConfig, stamp: number): HTMLElement => {
    const area = node('section'); area.setAttribute('data-ai-semantic-search','');
    const progress = node('p'); progress.setAttribute('role','status');
    area.append(node('h2',shellText("Recherche par le sens")),
      node('p',shellText("Retrouve une page même quand vos mots ne sont pas les siens. Les pages privées ne sont jamais lues ni envoyées.")),
      node('p',shellText("Chargement…")), progress);
    const load = async (): Promise<void> => {
      clearTimeout(indexTimer);
      try {
        const current = await client.embeddings!(gate.signal);
        if (dead || stamp !== generation) return;
        const options = [
          {value:'off' as const, label:shellText("Désactivée")},
          {value:'openai' as const, label:shellText("OpenAI — le texte des pages part chez OpenAI, sauf les pages privées"),
            disabled:!config.workspace.configured},
          {value:'local' as const, label:current.local.model
            ? shellText("Sur ce Mac — ≈1 Go de mémoire pendant l’indexation")
            : shellText("Sur ce Mac — ≈1 Go de mémoire pendant l’indexation · modèle à télécharger (639 Mo)"),
            disabled:!current.local.engine},
        ];
        const choice = createChoice({label:shellText("Recherche par le sens"), value:current.provider, options, onChange:(provider) => {
          void mutate(async () => {
            const bridge = nativeBridge();
            if (provider === 'local' && !current.local.model && bridge) {
              status.textContent = shellText("Téléchargement et vérification du modèle…");
              await bridge.invoke('local_embedding_models', {install:'qwen'});
            }
            await client.setEmbeddingProvider!(provider);
          }, area);
        }});
        choices.push(choice);
        area.children[2]?.replaceWith(choice.element);
        const {pages,done} = current.index;
        progress.textContent = current.provider === 'off' ? ''
          : done >= pages ? shellText("Index à jour · {done} / {pages} pages", {done, pages})
          : shellText("Indexation en cours · {done} / {pages} pages", {done, pages});
        if (current.provider !== 'off' && done < pages) indexTimer = setTimeout(() => { void load(); }, 3000);
      } catch (error) {
        if (dead || stamp !== generation) return;
        progress.textContent = error instanceof Error ? error.message : String(error);
      }
    };
    void load();
    return area;
  };
  const render = async (): Promise<void> => {
    if(dead) return;
    const stamp=++generation; gate.abort(); gate=new AbortController(); choices.splice(0).forEach(choice=>choice.destroy());
    body.replaceChildren(node('p',shellText("Chargement…")));
    if(!client.available) {body.replaceChildren(node('p',shellText("Configurez OpenAI depuis un espace en ligne ou l’application Blok pour macOS.")));return;}
    try {
      const config=await client.config(gate.signal);
      if(dead || stamp !== generation) return;
      const effective=node('div');effective.setAttribute('data-ai-effective','');
      effective.append(node('strong',sourceLabel(config.effective.source)),node('span',config.effective.model ? shellText(" · {v0}", {v0: config.effective.model}) : shellText(" · Modèle à choisir")));
      body.replaceChildren(effective, section('personal',config,stamp));
      if(ref.kind === 'remote') {
        if(config.canManageWorkspace) body.append(section('workspace',config,stamp));
        if(config.canManageWorkspace && config.embeddingsEnabled !== undefined && client.embeddings && client.setEmbeddingProvider)
          body.append(semanticSection(config,stamp));
        else body.append(node('p',config.workspace.configured ? shellText("Clé du workspace disponible{v0}. Gérée par un administrateur.", {v0: config.workspace.model ? ` · ${config.workspace.model}` : ''}) : shellText("Aucune clé partagée. Un administrateur peut en ajouter une pour le workspace.")));
      }
    } catch(error) {
      if(dead || stamp !== generation) return;
      body.replaceChildren(node('p',error instanceof Error ? error.message : String(error)),button(shellText("Réessayer"),()=>{void render();}));
    }
  };
  void render();
  if(nativeBridge()) {
    const local=node('section');local.append(node('h2',shellText("Agents sur ce Mac")),node('p',shellText("Codex et Claude Code utilisent leur connexion sur ce Mac.")));
    for(const provider of ['codex','claude'] as const) {
      const state=node('p',shellText("{v0} · Vérification…", {v0: provider === 'codex' ? 'Codex' : 'Claude Code'}));state.setAttribute('data-desktop-settings-provider-status','');local.append(state);
      void providerStatus(provider).then(result=>{if(!dead)state.textContent=shellText("{v0} · {v1}", {v0: provider === 'codex' ? 'Codex' : 'Claude Code', v1: result.connected ? 'Connecté' : result.installed ? 'Non connecté' : 'Non installé'});}).catch(()=>{if(!dead)state.textContent=shellText("État indisponible");});
    }
    // What the subscription has left, read from this Mac's own sign-in.
    const usage = node('div');
    usage.setAttribute('data-desktop-settings-agent-usage', '');
    // Two, because that is what the answer usually holds; the room is kept so
    // the panel does not jump when the figures arrive.
    usage.append(agentUsageSkeleton(2));
    local.append(usage);
    void agentProviderUsage().then((providers) => {
      if (dead) return;
      usage.replaceChildren(...(providers.length === 0
        ? [node('p', shellText("Usage de l’abonnement indisponible."))]
        : providers.map((entry) => agentUsageCard(entry, entry.provider))));
    }).catch(() => { if (!dead) usage.replaceChildren(node('p', shellText("Usage de l’abonnement indisponible."))); });
    preferences.append(local);
  }
  const bridge = nativeBridge();
  if (bridge && /Mac/i.test(navigator.platform)) {
    const section = node('section');
    section.setAttribute('data-ai-local-embeddings', '');
    const result = node('div');
    const summary = node('p');
    summary.setAttribute('role', 'status');
    const actions = node('div');
    actions.setAttribute('data-ai-actions', '');
    const models = {harrier:'Harrier 0,6B', qwen:'Qwen3 0,6B'} as const;
    type Model = keyof typeof models;
    type ModelState = {state: 'ready' | 'busy' | 'unsupported'; engine: boolean; installed: Record<Model,boolean>};
    let info: ModelState | undefined;
    let working = false;
    const availability = node('p');
    const progress = node('progress');
    progress.hidden = true;
    progress.setAttribute('aria-label', shellText('Téléchargement du modèle'));
    const modelButtons = new Map<Model, HTMLButtonElement>();
    const comparisonButtons = new Map<'harrier'|'openai',HTMLButtonElement>();
    function updateControls() {
      for (const [model, control] of modelButtons) {
        const installed = info?.installed[model];
        control.textContent = installed || !info ? models[model] : shellText('Télécharger {model} · 639 Mo', {model:models[model]});
        control.disabled = working || !info?.engine || info.state !== 'ready';
      }
      for (const [candidate, control] of comparisonButtons) {
        control.disabled = working || !info?.engine || info.state === 'unsupported' || !info.installed.qwen ||
          (candidate === 'harrier' && !info.installed.harrier);
      }
    }
    async function refreshModels() {
      clearTimeout(modelTimer);
      try {
        const next = await bridge!.invoke('local_embedding_models', {}) as ModelState;
        if (dead) return;
        info = next;
        availability.textContent = !next.engine ? shellText('Moteur local indisponible dans cette version de Blok.') :
          next.state === 'unsupported' ? shellText('Les modèles locaux nécessitent un Mac Apple Silicon avec au moins 16 Gio.') :
          next.state === 'busy' ? shellText('Mémoire sous pression. Blok attend avant de télécharger ou de charger un modèle.') : '';
      } catch (error) {
        if (dead) return;
        availability.textContent = String(error);
        info = undefined;
      }
      updateControls();
      if (info?.state === 'busy') modelTimer = setTimeout(() => { void refreshModels(); }, 5000);
    }
    const runTrial = async (model: Model) => {
      if (working || !info) return;
      working = true;
      updateControls();
      if (!info.installed[model]) {
        summary.textContent = shellText('Téléchargement et vérification de {model}…', {model:models[model]});
        progress.hidden = false;
        try {
          await bridge.invoke('local_embedding_models', {install:model});
          if (!dead) summary.textContent = shellText('{model} est prêt.', {model:models[model]});
        } catch (error) { if (!dead) summary.textContent = String(error); }
        finally {
          progress.hidden = true;
          working = false;
          if (!dead) await refreshModels();
        }
        return;
      }
      summary.textContent = shellText('Calcul des vecteurs…');
      result.replaceChildren();
      try {
        const probe = await bridge.invoke('test_local_embeddings', {model}) as LocalEmbeddingProbe;
        if (dead) return;
        const labelled = probe.matches.filter(match => match.expected !== null);
        summary.textContent = models[model] + ' · ' + shellText('{correct}/{total} passages attendus en première position · {ms} ms · {dims} dimensions', {
          correct:labelled.filter(match => match.found === match.expected).length, total:labelled.length,
          ms:probe.elapsedMs, dims:probe.dimension,
        });
        const details = node('details');
        details.append(node('summary', shellText('Voir les questions de l’essai')));
        const list = node('ul');
        for (const match of probe.matches) {
          const item = node('li');
          item.append(node('strong', match.question), node('div', shellText('Passage le plus proche : {title}', {title:match.found})));
          if (match.expected === null) item.append(node('div', shellText('Réponse absente des quatre passages.')));
          else if (match.expected !== match.found) item.append(node('div', shellText('Passage attendu : {title}', {title:match.expected})));
          list.append(item);
        }
        details.append(list);
        result.append(details);
      } catch (error) {
        if (!dead) summary.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        working = false;
        if (!dead) await refreshModels();
      }
    };
    for (const model of ['harrier', 'qwen'] as const) {
      const control = button(models[model], () => { void runTrial(model); });
      modelButtons.set(model, control);
      actions.append(control);
    }
    section.append(node('h2', shellText('Essai de recherche locale')),
      node('p', shellText('Choisissez un modèle pour classer quatre passages fictifs en français sur ce Mac. Cet essai ne lit aucune page de votre espace.')),
      availability, actions, progress, summary, result);
    const comparison = node('details');
    comparison.append(node('summary', shellText('Comparer les index sur 30 documents')));
    const compareActions = node('div');
    compareActions.setAttribute('data-ai-actions', '');
    const comparisonStatus = node('p');
    comparisonStatus.setAttribute('role', 'status');
    const comparisonResult = node('div');
    const compare = async (candidate: 'harrier' | 'openai') => {
      working = true;
      updateControls();
      comparisonStatus.textContent = shellText('Indexation et rejeu des questions…');
      comparisonResult.replaceChildren();
      try {
        const report = await bridge.invoke('compare_embedding_profiles', {candidate}) as EmbeddingComparison;
        if (dead) return;
        const name = candidate === 'harrier' ? models.harrier : 'OpenAI';
        const delta = new Intl.NumberFormat(document.documentElement.lang || 'fr', {
          signDisplay: 'exceptZero', maximumFractionDigits: 1,
        }).format(report.deltaPoints);
        comparisonStatus.textContent = shellText('Bon passage en premier · Qwen {a}/{n} · {model} {b}/{n} · {delta} points', {
          a:report.baseline.correct, b:report.candidate.correct, n:report.labelled, model:name, delta,
        });
        comparisonResult.append(node('p', shellText('Dans les trois premiers · Qwen {a}/{n} · {model} {b}/{n}', {
          a:report.baseline.top3, b:report.candidate.top3, n:report.labelled, model:name,
        })), node('p', shellText('{count} questions sans réponse sont exclues du score de classement.', {count:report.absent})));
        for (const [profile, stats] of [[models.qwen, report.baseline], [name, report.candidate]] as const) {
          const index = stats.indexing;
          let detail = index.computed ? shellText('{count} passages encodés en {ms} ms', {count:index.computed, ms:index.ms})
            : shellText('Index réutilisé');
          const measurement = index.computed ? index : index.fullBuild;
          if (!index.computed && measurement) detail += ' · ' + shellText('dernier encodage complet en {ms} ms', {ms:measurement.ms});
          if (measurement?.peakRss) detail += ' · ' + shellText('pic résident {mib} Mio', {mib:Math.round(measurement.peakRss / 1024 ** 2)});
          if (index.tokens !== null) detail += ' · ' + shellText('{n} tokens', {n:index.tokens});
          comparisonResult.append(node('p', profile + ' · ' + detail));
        }
        for (const [label, questions] of [[shellText('Passage remonté en premier'), report.gained],
          [shellText('Passage descendu de la première place'), report.lost]] as const) {
          if (!questions.length) continue;
          const group = node('details');
          group.append(node('summary', label + ' (' + questions.length + ')'));
          const list = node('ul');
          for (const question of questions) list.append(node('li', question));
          group.append(list);
          comparisonResult.append(group);
        }
      } catch (error) {
        if (!dead) comparisonStatus.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        working = false;
        if (!dead) await refreshModels();
      }
    };
    comparisonButtons.set('harrier', button('Qwen → Harrier', () => { void compare('harrier'); }));
    if (ref.kind === 'local') comparisonButtons.set('openai', button(shellText('Qwen → OpenAI (clé de ce Mac)'), () => { void compare('openai'); }));
    compareActions.append(...comparisonButtons.values());
    updateControls();
    void refreshModels();
    comparison.append(node('p', shellText('Essai sur Mac Apple Silicon avec 16 Gio ou plus. Chaque index est conservé.')),
      compareActions, comparisonStatus, comparisonResult);
    if (ref.kind === 'local') comparison.append(node('p', shellText('Avec OpenAI, seuls les passages et questions fictifs de cet essai sont envoyés et facturés sur la clé personnelle.')));
    section.append(comparison);
    preferences.append(section);
  }
  const disclosure=node('p',shellText("Votre demande et le texte de la page, si vous l’activez, sont envoyés au fournisseur sélectionné. Les appels OpenAI utilisent la facturation de la clé indiquée.")); disclosure.setAttribute('data-desktop-settings-explanation',''); preferences.append(disclosure);
  return {destroy(){engineChoice.destroy();dead=true;clearTimeout(modelTimer);clearTimeout(indexTimer);disposeUsage?.();++generation;gate.abort();choices.splice(0).forEach(choice=>choice.destroy());container.querySelectorAll<HTMLInputElement>('input[type=password]').forEach(input=>{input.value='';});}};
}
