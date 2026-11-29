# Rendre Blok modifiable depuis Blok

Plan du 29 novembre 2026. Branche `architecture/plugins`.

**L'intention.** Pouvoir dire, depuis Blok, « j'aimerais que mon éditeur soit
plutôt comme ça » — changer les couleurs, ajouter une fonctionnalité, remplacer
un comportement — sans reconstruire l'application. À terme, migrer des parties
du cœur en extensions et les déclarer livrées par défaut.

La référence est [bb-lite](https://github.com/get-bb/bb-lite), dont le noyau
tient en une phrase : *« Core has no private API »*. Ses fonctionnalités
intégrées — fils, machines, sessions, le shell, le composeur — sont écrites
contre exactement la surface offerte à n'importe qui.

Ce document n'est pas une transcription de bb. Blok a déjà la moitié des
primitives sans les avoir nommées — et plusieurs constats du code ont démenti
la première version de ce plan.

---

## Ce que Blok a déjà, sans l'avoir nommé

**Une couche de description séparée de l'exécutable.** `BlokCustomToolsFile`
(`types/tool-manifest.d.ts`) décrit un outil — son schéma de données, ses règles
de nettoyage, ses exemples — sans le faire tourner. Le serveur MCP la lit pour
qu'un agent connaisse les outils d'un hôte. C'est le `contract.ts` de bb-lite,
déjà écrit, déjà publié, déjà validé par un schéma.

**Des services hôtes déclarés.** Un outil annonce `requires` et `uses` parmi
`uploader`, `linkMetadata`, `pageBackend`, `host`. `HostService` est un type
publié. C'est la primitive `service` de bb — un emplacement à un seul
titulaire — qui existe déjà.

**Des mutations à chaud.** `editor.tokens.set()` réécrit n'importe lequel des
705 jetons `--blok-*`. `tools.updateToolConfig()` fusionne la configuration d'un
outil installé. `tools.setInlineToolbar()` réassigne les barres d'outils en
ligne. Trente-deux modules d'API vivent sous `src/components/modules/api/`.

Autrement dit : **« changer les couleurs » est déjà faisable à chaud.** Ce qui
manque, c'est un endroit où écrire ce changement, un moment où le charger, et un
nom pour l'ensemble.

### Ce qui manque vraiment

| Manque | Conséquence |
|---|---|
| Emplacements d'interface nommés | Rien ne dit où une extension peut poser quelque chose |
| Interception d'opération | Aucun moyen d'observer, réécrire ou refuser un acte du cœur |
| Cycle de vie d'une extension | Aucun chargement, aucun déchargement |
| Portail de confiance | Voir les risques — c'est le point bloquant, pas un détail |

### Ce que l'exploration a démenti

**L'enregistrement d'outil à chaud n'est pas le verrou que je croyais — et il
ne faut pas le faire.** `desktop/src/workspace.ts:541` détruit l'éditeur et
`:672` le reconstruit, tous deux dans `select(id)` : il est remonté à chaque
ouverture de page. Et `tools` est déclaré **mount-only par contrat**
(`BlokMountOptions`, *« Changing one of these through the config requires
recreating the editor »*), avec `reactive-config-contract-law` qui impose
l'égalité stricte entre `BlokState` et `REACTIVE_CONTRACT`. Une extension
contribue donc **au montage**, là où `tools` est censé vivre.

**Il ne faut pas non plus charger par `eval`.** bb l'écrit : *« bb does not use
`eval`, `Function`, or persisted source strings. »* Puisqu'une extension est une
page, le serveur sert son code comme un module ESM de même origine — ce qui
laisse la porte ouverte à une CSP et met la décision de confiance côté serveur.

**Un thème n'est pas entièrement atteignable en données aujourd'hui.** La
feuille injectée par `tokens.set()` est un bloc plat qui écrase les palettes
claire et sombre à la fois ; et des îlots échappent aux jetons (le toast, la
carte bookmark, les ombres sous `--shadow-*`). Le chrome du bureau, lui, est
rassurant : **10** jetons `--desktop-*` contre 1 523 `--blok-*`.

---

## La décision de conception : une extension est une page

bb range un plugin dans un dossier, avec un `package.json`. Blok a une loi
plus forte : **tout est un bloc**. Une extension doit donc être une page de
l'espace de travail, son code dans des blocs de code, son manifeste dans les
propriétés de la page.

```
┌─ Page « Thème sombre doux »  (type: extension) ──────────┐
│  propriétés   nom, description, version, emplacements    │
│                                                          │
│  ```ts  contract      ce que l'extension offre           │
│  ```ts  editor        remplit des emplacements, pose     │
│                       des interceptions                  │
│  ```ts  server        routes, tables, tâches de fond     │
└──────────────────────────────────────────────────────────┘
```

Ce choix n'est pas une coquetterie. Il fait tomber quatre problèmes d'un coup :

- **Le stockage** est le pipeline de documents existant. Pas de nouveau magasin,
  pas de nouvelle synchronisation.
- **Les versions** sont l'historique de page existant. Revenir en arrière sur
  une extension cassée, c'est revenir en arrière sur une page.
- **Les droits** sont l'ACL de page existante. Qui peut modifier l'extension est
  déjà une question résolue — et c'est exactement là que se loge le danger
  (voir plus bas).
- **L'édition** se fait dans Blok. C'est littéralement la demande : modifier
  Blok depuis Blok. `bb dev watch` devient « enregistrer la page ».

---

## Les trois leviers, traduits

bb en offre trois. Chacun a une contrepartie dans Blok, et deux existent déjà à
moitié.

**Emplacements (`slot`)** — une liste où les extensions ajoutent, et où elles
peuvent réécrire ce qu'une autre a posé. Blok a les points d'accroche sans les
noms : boîte à outils, barre en ligne, réglages de bloc, popover, barre
latérale, barre supérieure. Il faut un registre nommé, versionné, et — attention
— **chaque nom devient une API publique pour toujours**, sous la loi des types
publiés.

**Interceptions (`hook`)** — `on(opération, (entrée, suivant) => …)`, qui
observe, réécrit l'entrée, refuse, ou répond à la place. Cela exige d'abord de
**déclarer la liste des opérations du cœur**, ce qui n'existe pas. C'est le
morceau le plus coûteux, et celui qui rend la phrase « le cœur n'a pas d'API
privée » vraie ou fausse.

**Services (`service`)** — déjà là. `HostService` est publié, les outils
déclarent ce qu'ils exigent. Il reste à permettre à une extension d'en
**fournir** un, et de prendre la place du titulaire.

---

## Le phasage

Chaque étape est livrable seule et laisse l'éditeur en état de marche.

**Étape 0 — nommer ce qui existe.** Un registre d'emplacements qui décrit les
points d'accroche actuels, sans changer un comportement. Une loi
d'architecture qui échoue si un emplacement est ajouté sans entrée dans le
registre publié. Rien de visible ; tout le reste en dépend.

**Étape 1 — les thèmes comme extensions.** Le risque le plus bas pour le
bénéfice visible le plus haut, et la demande exprimée. Une extension qui ne
fait qu'appeler `tokens.set()` n'a besoin ni d'exécution arbitraire ni
d'interception : un thème peut être un **document de données**, pas du code.
Il ne franchit donc pas le portail de confiance. À faire en premier pour cette
seule raison.

**Étape 2 — le registre d'extensions, consulté au montage.** C'est ici que
« ajouter une fonctionnalité » devient vrai — sans enregistrement à chaud, qui
serait se battre contre `BlokMountOptions`. Le serveur sert le code de
l'extension comme un module ESM de même origine ; le client l'`import()` et
fusionne ses entrées dans l'objet `tools` au moment du `new Blok(...)`.
Recharger, c'est rouvrir la page. Les blocs d'un outil désactivé sont déjà
protégés par le mécanisme `Stub`, qui préserve leurs données au chargement et
les ré-émet intactes à la sauvegarde.

**Étape 3 — les emplacements, en généralisant `BlockTune`.** C'est le seul
mécanisme où un tiers s'enregistre par nom et où le cœur l'invoque pour produire
de l'UI. Sa limite est d'avoir une seule destination, le popover de réglages.
On élargit la destination plutôt que d'inventer un système parallèle.

**Étape 4 — les interceptions.** Déclarer les opérations, puis la chaîne
`(entrée, suivant)`. Une interception qui plante refuse plutôt que de laisser
passer. Posées via le registre consulté au montage, pas au démarrage.

**Étape 5 — migrer un intégré, puis le backend.** Un seul outil du cœur réécrit
comme extension livrée par défaut, pour prouver la phrase. Ni la table, ni la
base, ni la bascule : elles dépendent de `childTools` et de la loi de
décoration. Une route atterrit dans `apps/service-node`, **en Node seulement** —
la parité à quatre implémentations ne couvre que `packages/server`. Écrite une
fois, elle sert le bureau et l'hébergé.

---

## Les risques, dits franchement

**Le portail de confiance est le point bloquant.** Il n'y a aujourd'hui
**aucune CSP** — ni dans Tauri (`"csp": null`), ni sur la page du shell hébergé.
Charger du code à l'exécution est donc techniquement acquis. Raison de plus
pour passer par un module servi plutôt que par `eval` : la décision de servir
appartient au serveur, et une CSP reste possible plus tard.

C'est précisément ce qui rend la suite dangereuse. Si une extension est une page,
c'est une page qu'un autre membre peut modifier. **Une extension qui s'exécute
toute seule donne à tout membre ayant le droit d'édition une exécution de code
arbitraire dans le navigateur de tous les autres** — et, sur le bureau, l'accès
au disque et au PostgreSQL embarqué avec la session de la personne.

bb assume ce modèle : ses plugins sont *full-trust* dans le processus serveur.
Mais bb est mono-utilisateur sur sa machine. Blok est multi-membres dans un
espace partagé. **On ne peut pas copier ce choix.** Il faut, au minimum :

- une extension ne tourne que si **ce lecteur-là** l'a activée, pas parce qu'elle
  existe dans l'espace ;
- l'activation nomme la révision exacte ; une modification de la page
  **désactive** jusqu'à réactivation ;
- un thème (données seules) ne passe pas par ce portail — d'où l'étape 1 en
  premier.

**La loi des types publiés.** Blok est une bibliothèque publiée. Chaque nom
d'emplacement, chaque nom d'opération interceptable, devient une surface que le
`tsc` d'un consommateur suit. Un emplacement retiré est un changement cassant.
Nommer peu, et à contrecœur.

**La loi de parité.** Ne pas laisser une extension serveur dériver dans
`packages/server` : ce serait à écrire quatre fois.

**L'étendue réelle.** L'étape 2 touche `Tools`, le renderer et la boîte à
outils — du cœur, couvert par des lois d'architecture et des tests de mutation.
Ce n'est pas une après-midi.

---

## Ce qui est déjà vrai aujourd'hui

- `editor.tokens.set()` suffit pour un thème complet, maintenant.
- `BlokCustomToolsFile` est un contrat d'outil déjà publié et validé.
- `HostService` est la primitive `service`, déjà là.
- `apps/service-node` est en Node seul : un backend d'extension s'écrit une fois.
- Rien n'empêche techniquement le chargement à chaud — et c'est le problème,
  pas la solution.
