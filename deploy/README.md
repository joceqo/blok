# Blok self-host

Ce déploiement sert le navigateur et les clients Tauri sur ton domaine HTTPS.
nginx sert l’interface web et transmet les requêtes aux services TypeScript. PostgreSQL 17 conserve les données du shell. Le proxy du VPS termine HTTPS.

## Serveur personnel sur cet ordinateur

Depuis le dépôt Blok, démarre Docker puis lance `./deploy/local.sh install`. Cette première installation prépare les images. Ouvre ensuite [Blok local](http://localhost:18150), ou dans Tauri **Paramètres → Connexions → Ouvrir le serveur local**. Crée ton espace et ton mot de passe. Le navigateur et Tauri utilisent le même compte et voient les mêmes pages.

| Commande | Effet |
| --- | --- |
| `./deploy/local.sh start` | Démarre les images déjà installées, y compris sans accès Internet |
| `./deploy/local.sh stop` | Arrête les services et conserve les données |
| `./deploy/local.sh status` | Affiche l’état des conteneurs |

PostgreSQL conserve le catalogue et les droits, le service Node de collaboration conserve le journal des pages et SeaweedFS stocke les pièces jointes dans un bucket S3 privé. Ces volumes Docker sont propres au projet `blok-tauri-local`. Seule l’interface Blok écoute sur un port de la machine. Conserve les volumes et le fichier de secrets `~/.config/blok/blok-tauri-local/compose.env` (sous `XDG_CONFIG_HOME` si défini).

L’espace autonome de Tauri conserve ses documents dans le répertoire de données de l’application. Le serveur Docker dispose de son propre espace. Les fonctions faisant appel à un fournisseur distant, comme certains modèles IA, nécessitent toujours l’accès à ce fournisseur.

## Démonstration sur ton ordinateur

```sh
./deploy/demo.sh start
```

Ouvre [Blok local](http://localhost:8088). Le démarrage crée trois comptes de démonstration avec des mots de passe distincts. Le script les génère dans `deploy/.env.demo` ou dans le fichier désigné par `DEMO_ENV_FILE`.

| Compte | Rôle | Mot de passe dans le fichier local |
| --- | --- | --- |
| `admin@example.test` | Administrateur | `DEMO_ADMIN_PASSWORD` |
| `membre@example.test` | Membre de l’espace | `DEMO_MEMBER_PASSWORD` |
| `demandeur@example.test` | Utilisateur pouvant demander l’accès | `DEMO_REQUESTER_PASSWORD` |

Pour créer ton propre espace sur un volume vierge, utilise `./deploy/demo.sh start --setup`. Saisis le nom de l’espace, ton nom, ton adresse e-mail et ton mot de passe. Blok ouvre ensuite l’éditeur. Sur un volume déjà configuré, le démarrage conserve les comptes et présente la connexion.

La [boîte mail locale](http://localhost:8089) permet de tester l’envoi des codes. La pile de démonstration et cette boîte sont accessibles depuis cet ordinateur sur `127.0.0.1`. Utilise `./deploy/demo.sh stop` pour arrêter les services en conservant les données et `./deploy/demo.sh status` pour voir leur état.

### Services Node de la démo

Tous les workspaces et leurs nouvelles pages utilisent Node dès le démarrage. Le navigateur et Tauri conservent les mêmes URL de page. Une seule instance du service `room` doit détenir les journaux du volume `state`.

| Service | Responsabilité |
| --- | --- |
| `app` | Comptes, courrier, workspaces, permissions, tickets, métadonnées, projections PostgreSQL et autorisation des accès aux fichiers |
| `room` | Connexions WebSocket, journal durable des modifications et reprise après reconnexion |
| `media` | Import, stockage et lecture des pièces jointes via l’API authentifiée |
| `web` | Interface du shell et routage HTTP |

Pour observer une reconnexion, ouvre une page sur deux navigateurs puis lance `./deploy/demo.sh compose restart room`. Les journaux et les documents sont conservés dans les volumes Docker. Un ancien journal BKW2 doit être au format éditeur 2 et cohérent avec PostgreSQL pour être importé. Arrête le processus de l’ancienne installation avant de transférer ses données.

Pour démarrer une démo distincte, utilise un fichier d’environnement, un nom de projet, deux ports et un préfixe réseau disponibles.

```sh
export DEMO_ENV_FILE=/tmp/blok-node-review.env
export COMPOSE_PROJECT_NAME=blok-node-review
export DEMO_WEB_PORT=18098 DEMO_MAIL_PORT=18099 DEMO_NETWORK_PREFIX=172.30.91
./deploy/demo.sh start
```

## Construire les images sur ton VPS

Prérequis : Git, Docker avec Compose v2, OpenSSL et un proxy HTTPS existant pour le domaine.
Fais pointer le DNS A de ton domaine vers le VPS choisi ; retire un éventuel AAAA qui pointe ailleurs.

```sh
git clone https://github.com/joceqo/blok.git
cd blok
./deploy/install.sh
```

Le premier lancement crée `deploy/.env` et trois secrets aléatoires, puis s'arrête.
Édite ce fichier sur le serveur :

```dotenv
DOMAIN=blok.example.com
# Pour créer le premier espace depuis le navigateur, laisser BOOTSTRAP_ADMIN_EMAIL vide.
BOOTSTRAP_ADMIN_EMAIL=
# Facultatif pour une connexion par code. Pour le mot de passe, laisser MAILER_HOST vide.
MAILER_HOST=smtp.example.com
MAILER_PORT=465
MAILER_USER=
MAILER_PASSWORD=
MAILER_FROM_EMAIL=blok@example.com
MAILER_FROM_NAME=blok
```

Ne remplace pas les trois secrets générés. Le mot de passe PostgreSQL doit rester hexadécimal pour son utilisation dans l'URL de connexion.
Le fichier `.env` est ignoré par Git. Garde-en une copie privée hors du VPS.

Le port **465** utilise TLS dès la connexion, avec validation du certificat. Renseigne `MAILER_USER` et `MAILER_PASSWORD` si ton relais exige une authentification ; laisse les deux vides uniquement si le relais autorise ton serveur sans identifiants. L’expéditeur `MAILER_FROM_EMAIL` doit être autorisé par le relais. Aucun envoi réel n’est effectué par le script d’installation : la première demande de connexion permet de vérifier la livraison.

Dans `.env`, une ligne par variable, **sans antislash final**. Un mot de passe contenant `$` ou `#` doit être entouré d’apostrophes pour rester littéral, par exemple `MAILER_PASSWORD='valeur-à-remplacer'`. Ne publie pas ce fichier.

Dans Compose, les valeurs `MAILER_*` non vides sont prioritaires ; les anciens noms `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD` et `SMTP_FROM` restent acceptés. Quand un hôte SMTP est configuré, SMTP est utilisé. Sans hôte SMTP, `RESEND_API_KEY` et `MAIL_FROM` permettent encore d’utiliser Resend.

```sh
cd deploy
sudo docker compose up -d --build --wait --wait-timeout 180
sudo docker compose ps
sudo docker compose logs --tail 100 app web
```

Sans `BOOTSTRAP_ADMIN_EMAIL`, ouvre l’adresse de l’instance pour créer le premier espace et son compte administrateur. Avec SMTP ou Resend, Blok envoie un code à l’adresse saisie. Sans transport de courrier, le formulaire demande un mot de passe. Le mode démo avec boîte mail sur disque propose aussi cette connexion par mot de passe.

Configure l’instance dès sa mise en service. La première personne qui termine ce formulaire devient administratrice. Pour un provisionnement depuis Docker, `BOOTSTRAP_ADMIN_EMAIL` crée le compte administrateur au démarrage. Ajoute `BOOTSTRAP_WORKSPACE_SLUG` et `BOOTSTRAP_WORKSPACE_NAME` pour créer son espace. Sans courrier, attribue ensuite un mot de passe à ce compte avec la commande d’administration ci-dessous.

Si le réseau Docker `172.30.87.0/24` existe déjà, change ensemble `BLOK_NETWORK_SUBNET`, `BLOK_NETWORK_DYNAMIC_RANGE` et `CADDY_IP` dans `.env`. L'adresse fixe de nginx doit rester hors de la plage dynamique.
Seul nginx est un proxy de confiance ; les ports PostgreSQL et Node sont internes au réseau Compose.

### Raccorder le reverse proxy

Le reverse proxy public termine HTTPS puis transmet le trafic à `web`, le conteneur nginx de Blok. `web` sert l’interface et relaie l’API, les fichiers et les WebSocket aux services internes. Configure le reverse proxy pour conserver le nom de domaine dans l’en-tête `Host` et transmettre les connexions WebSocket. `PUBLIC_URL` reste l’adresse HTTPS du domaine.

| Emplacement du reverse proxy | Réglage dans `deploy/.env` | Cible du reverse proxy | Port Blok publié sur le VPS |
| --- | --- | --- | --- |
| Sur l’hôte | `BLOK_WEB_PROXY=host` (par défaut) | `http://127.0.0.1:18088` | `127.0.0.1:18088` |
| Dans Docker, sur le réseau de Blok | `BLOK_WEB_PROXY=docker` | `http://web:80` | Aucun |

En mode Docker, raccorde le conteneur du reverse proxy au réseau `blok-cloud_default` (nom par défaut). Pour un proxy géré par Compose, déclare ce réseau comme réseau externe dans sa configuration afin qu’il soit rejoint à chaque recréation. Pour un conteneur déjà lancé, tu peux aussi utiliser `docker network connect blok-cloud_default NOM_DU_PROXY`.

Pour passer une instance existante en mode Docker, raccorde d’abord le proxy et bascule sa cible sur `http://web:80`. Vérifie ensuite `https://TON_DOMAINE/healthz`, puis définis `BLOK_WEB_PROXY=docker` et applique le changement depuis `deploy/`.

```sh
./stack.sh up -d --no-deps --no-build web
```

Si l’observabilité est déjà activée, lance cette commande avec le même `BLOK_OBSERVABILITY=1` que le reste du déploiement. Vérifie à nouveau `https://TON_DOMAINE/healthz` après la recréation de `web`.

## Utiliser des images préconstruites

Les services `app`, `room` et `media` utilisent la même image Node. Le shell web utilise sa propre image nginx. Pour préparer un paquet depuis ce checkout sur une machine équipée de Docker Buildx, choisis l’architecture de destination.

```sh
./deploy/package-images.sh ./blok-vps-amd64 linux/amd64
```

Pour un VPS ARM, passe `linux/arm64`. Le répertoire de sortie contient les deux images Docker dans `images.tar`, le fichier Compose autonome, les tags dans `.env.example`, le commit source et les scripts d’exploitation. Copie-le sur le VPS, puis lance les commandes suivantes dans ce répertoire. La première exécution de `install.sh` génère le fichier `.env`.

```sh
docker load -i images.tar
./install.sh
nano .env
./install.sh
```

PostgreSQL utilise l’image officielle. Conserve le paquet correspondant à chaque sauvegarde.

### Administration depuis le serveur

Le CLI TypeScript permet d’intervenir avec un accès administrateur au conteneur, y compris lorsqu’une connexion au shell est impossible.

```sh
./deploy/stack.sh exec app blokctl admin list
./deploy/stack.sh exec app blokctl admin grant admin@example.com
./deploy/stack.sh exec app blokctl settings show
./deploy/stack.sh exec app blokctl settings set signup-policy=invite
./deploy/stack.sh exec app blokctl email test admin@example.com
```

Pour attribuer un mot de passe à un compte existant, fournis-le à `blokctl` sur son entrée standard depuis un fichier privé contenant le mot de passe.

```sh
./deploy/stack.sh exec -T app blokctl user set-password admin@example.com < /chemin/privé/mot-de-passe
```

## Membres et administration

Avec la connexion par code, un nouvel utilisateur vérifie son adresse e-mail avant de demander à rejoindre un espace. Sur une instance sans courrier, un administrateur peut créer un compte dans les réglages de l’instance et lui attribuer un mot de passe avec `blokctl`.
Un administrateur peut approuver/refuser la demande, inviter par e-mail, changer un rôle ou retirer un membre.
L'invitation devient effective à la prochaine connexion avec l'adresse invitée.

Dans l'éditeur, le menu de l'espace ouvre **Paramètres** dans une dialog avec navigation à gauche. Les préférences, le compte et les accès sont réunis dans cette fenêtre ; sa fermeture rend la main à la page ouverte.
**Inviter des membres** ouvre une dialog compacte avec les adresses séparées par des virgules, le rôle et un message facultatif (2 000 caractères maximum). Les invitations réussies ne sont pas renvoyées lorsqu'on réessaie après un échec partiel.

| Rôle | Accès |
| --- | --- |
| Administrateur | Pages et gestion des membres/invitations/demandes |
| Membre | Lecture et modification des pages de l'espace |
| Lecteur | Lecture des pages de l'espace |

Le dernier administrateur du workspace conserve son rôle. Le partage d’une page privée se gère sur cette page. L’administration d’instance se gère séparément dans les paramètres du serveur.
Le schéma de gestion des membres s'inspire du parcours [Paramètres → Membres de Notion](https://www.notion.com/help/add-members-admins-guests-and-groups), avec des rôles simplifiés.

## Tauri et espaces locaux

La même interface peut se lancer dans Tauri. Depuis les réglages, connecte un serveur HTTPS puis identifie-toi avec le mode proposé par ce serveur pour ouvrir un espace partagé.
Les sessions natives sont conservées dans le trousseau du système. Les données d'un espace local restent sur la machine, séparées des espaces serveur et des autres comptes.
Changer d'espace attend les écritures en cours ; une synchronisation distante impossible bloque le changement pour éviter de perdre une modification.
Le démarrage d'un espace serveur demande une connexion réseau. Les espaces locaux fonctionnent hors ligne ; leur contenu n'est pas automatiquement publié vers le serveur.

Pour compiler Tauri avec Node, Rust et les dépendances natives de la plateforme installés :

```sh
corepack enable
yarn install --immutable
npm ci --prefix desktop
npm run tauri --prefix desktop -- build
```

## Où sont les données ?

| Volume Docker | Contenu |
| --- | --- |
| `blok-cloud_postgres` | Utilisateurs, sessions, espaces, rôles, index des pages, projections du contenu et clés OpenAI chiffrées |
| `blok-cloud_state` | Journal durable de collaboration `/data/collab`, fichiers joints `/data/uploads` et clé de chiffrement `/data/ai-key` |

Les images contiennent le programme. Les volumes contiennent les données et survivent à leur remplacement.
**La base seule ne suffit pas à sauvegarder les documents : conserve aussi le volume `state`.**
Ne lance pas `docker compose down -v` sur une installation à conserver.

## Sauvegarde et mise à jour

```sh
./deploy/backup.sh
# Après récupération et revue de la nouvelle version du code :
./deploy/upgrade.sh
```

La sauvegarde arrête d’abord les accès publics, puis laisse la collaboration terminer ses écritures avec l’API disponible. Elle arrête ensuite les médias et l’API, vérifie leurs codes de sortie, exporte PostgreSQL et archive `/data`. Les services actifs avant la sauvegarde redémarrent ensuite.
Elle écrit `deploy/backups/<date>/` avec `database.dump`, `state.tar.gz`, le commit et les images utilisés, et un marqueur `complete`.
Copie ce dossier hors du VPS et conserve séparément `.env`. Les sauvegardes incluent des sessions et des données privées : garde-les privées.
Le script de mise à jour construit les images pendant que la version en cours répond. Il sauvegarde ensuite le serveur, garde les écritures arrêtées et démarre la nouvelle version. Il ne fait pas de `git pull` ni de choix de branche à ta place.

La sauvegarde conditionne la mise à jour : `upgrade.sh` tourne sous `set -euo pipefail` et appelle `backup.sh` **entre** la construction des images et leur démarrage. Une sauvegarde refusée interrompt donc le script avant `up -d`, et l'instance reste sur ses anciens conteneurs alors que les nouvelles images existent. Le symptôme est trompeur : la construction réussit, aucune erreur ne saute aux yeux, et le site sert toujours la version précédente. Après chaque mise à jour, vérifie que le dossier du jour contient bien `complete`, et que `./stack.sh ps` montre des conteneurs créés à l'instant.

### Recréer les services

`room` et `media` partagent la pile réseau de `app` (`network_mode: service:app`) : ils n'ont pas d'adresse propre, et nginx les joint tous les trois sous le nom `app`. Redémarrer ou recréer `app` seul reconstruit ce namespace sous leurs pieds — ils restent attachés à celui qui vient de disparaître, perdent le réseau, et toute requête interne échoue. Recrée toujours la pile entière, jamais un de ces trois services isolément.

```sh
sudo BLOK_OBSERVABILITY=1 ./stack.sh up -d --force-recreate --wait
```

Reprends le même `BLOK_OBSERVABILITY` que le reste du déploiement : sans lui, Compose travaille sur une définition qui ignore `alloy`, `loki` et `tempo`, et `web` perd la route `/_blok/telemetry`.

## Corps des lignes de base de données

Le corps d'une ligne de base de données peut vivre dans sa propre page, ce qui évite de le charger avec le document parent. La migration 33 extrait les corps existants, et elle reste inerte tant que le réglage d'instance ne l'autorise pas : déployer cette version ne migre rien.

L'activation se fait en deux temps, et la seconde moitié n'est pas optionnelle. `pages.content` est la projection d'un journal Yjs ; la migration la réécrit en SQL, donc le journal ne correspond plus et la room refuse le document (`ProjectionDiverged`). `blokctl rowbodies settle` reconstruit chaque journal depuis son contenu et rend les pages ouvrables. Entre les deux, les pages réécrites ne s'ouvrent pas : choisis une fenêtre calme.

```sh
cd deploy
sudo BLOK_BACKUP_STOP_AFTER_SUCCESS=1 ./backup.sh
sudo BLOK_OBSERVABILITY=1 ./stack.sh up -d --wait

sudo ./stack.sh exec app blokctl rowbodies enable
sudo BLOK_OBSERVABILITY=1 ./stack.sh up -d --force-recreate --wait
sudo ./stack.sh exec app blokctl rowbodies settle
```

`settle` ferme les clients connectés avec le code 4409 ; l'éditeur se reconnecte seul. La commande est rejouable : un échec laisse la page en attente pour la fois suivante. Pour contrôler qu'il ne reste rien :

```sh
sudo ./stack.sh exec -T postgres psql -U blok -d blok -c "
SELECT count(*) AS total, count(*) FILTER (WHERE reset_at IS NULL) AS en_attente
FROM row_body_migration_resets;"
```

Un document que la room ne parvient pas à recaler reste inscrit dans cette table. Les deux refus à connaître : une page à la corbeille n'est jamais réécrite par la migration, et un journal hérité du serveur Go que la room n'a pas encore adopté refuse le reset avec `Unverified pre-existing journal projection` — dans ce cas la seule issue est de remettre l'ancien `content` depuis une sauvegarde, avec sa `version`, avant de recommencer.

Le schéma PostgreSQL est initialisé et mis à niveau dans une transaction au démarrage, avec verrou contre les démarrages concurrents.
Pour les futures évolutions, ajoute des migrations compatibles aux versions de schéma ; ne remplace jamais les volumes pour mettre le code à jour.
Une image ancienne n'est pas nécessairement compatible avec un schéma plus récent : un retour complet utilise la sauvegarde et le code correspondant.

## Changer de VPS / restauration

1. Fais une sauvegarde finale sur l'ancien VPS. Arrête ensuite les services avec `./deploy/stack.sh stop web room media app` et garde-les arrêtés pour éviter deux installations divergentes.
2. Copie le dossier de sauvegarde complet et `.env` vers le nouveau VPS. Récupère le commit indiqué dans `source-commit`.
3. Construis ou charge les images dans la destination vide, puis restaure.

```sh
./deploy/stack.sh build --pull
./deploy/restore.sh /chemin/absolu/vers/la/sauvegarde
```

4. Fais pointer le DNS vers le nouveau VPS, vérifie la connexion, une page existante et une pièce jointe.

La restauration refuse une base ou un volume de données non vide. Elle ne supprime rien pour forcer le passage.
Si elle échoue après avoir commencé, conserve la sauvegarde et inspecte les logs avant de reprendre sur une destination vide.
En gardant le même domaine et les secrets, les liens et identités restent cohérents. Changer aussi le domaine nécessite de migrer les URL absolues des pièces jointes.
Les certificats sont gérés par le proxy existant ; les données locales Tauri d'un ordinateur ne font pas partie de la sauvegarde serveur.

## Vérifications de développement

L'API est documentée dans `apps/service/API.md`. Les tests rapides Node et du shell se lancent avec `npm test`. La recette Docker à deux navigateurs se lance à la demande avec `./deploy/test-node-room-browser.sh --workspace`.
Le collecteur exige explicitement `APP_ENV=development` et `DEV_MAIL_DIRECTORY`; il est interdit en production.
Le scénario navigateur est `desktop/src/cloud/browser-e2e.mjs` (voir ses variables au début du fichier).


## Assistant OpenAI

Dans **Paramètres → Assistant IA**, chaque membre peut enregistrer sa clé OpenAI et choisir son modèle. Les administrateurs peuvent aussi configurer une clé et un modèle partagés pour le workspace. La clé personnelle est prioritaire sur la clé partagée ; une erreur de clé personnelle ne déclenche jamais un repli facturé au workspace. Retirer la clé personnelle réactive la clé partagée si elle existe.

Le sélecteur de l’assistant affiche le fournisseur, le modèle et la provenance de la clé. Il permet de choisir un autre modèle de texte accessible à la clé. Aucun appel de génération ne part avant l’envoi d’une demande. Le catalogue vient d’OpenAI ; la présence d’un modèle ne garantit pas sa compatibilité avec toutes les options de Responses.

Les secrets ne sont jamais renvoyés au navigateur ni conservés dans son localStorage. Le serveur chiffre les clés avec AES-GCM. Par défaut, il crée une clé aléatoire dans `/data/ai-key` (permissions 0600), incluse dans `state.tar.gz`. **Conserver ce fichier avec la base est indispensable pour retrouver les clés après restauration ou changement de VPS.** Si `AI_ENCRYPTION_KEY` est défini, il doit contenir 32 octets aléatoires encodés en base64 ; conservez alors cette variable avec les secrets du déploiement. La changer ne rechiffre pas les clés existantes.

Dans l’app macOS, un espace en ligne utilise le même compte et les mêmes règles que le navigateur. Un espace local utilise une clé personnelle distincte dans le trousseau du Mac. Codex et Claude Code restent disponibles via leur connexion CLI sur le Mac. Les clés du trousseau ne sont pas dans la sauvegarde serveur.

La demande et le contexte de page explicitement activé sont envoyés à OpenAI via le serveur (ou directement depuis la partie native pour un espace local), avec `store: false`. Les appels sont facturés par OpenAI au titulaire de la clé utilisée. Les tests automatisés simulent OpenAI et ne nécessitent aucune clé réelle.

### React Grab dans la démo locale

La cible web accepte l’argument de build `VITE_REACT_GRAB=true`. Il est activé dans `compose.demo.yaml` et désactivé par défaut pour le serveur. Dans les réglages de la démo, « Sélectionner un élément » lance React Grab ; le raccourci est `⌘/Ctrl + Maj + G`. Collez ensuite le contexte dans le chat. La télémétrie de React Grab est désactivée. Les réglages étant écrits en DOM, le contexte inclut leur fichier source et le HTML sélectionné, sans inventer de pile de composants React.

### Connect Google Calendar

Enable the Google Calendar API in Google Cloud, configure the OAuth consent screen, and create an OAuth client of type **Web application**. Register the exact redirect URI `https://YOUR-BLOK-HOST/api/calendar/google/callback` on the same origin as Blok's `PUBLIC_URL`. For a local Docker demo, Google also supports a registered loopback URI such as `http://localhost:8088/api/calendar/google/callback`.

Set `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` and `GOOGLE_CALENDAR_REDIRECT_URI` in your deployment environment, then recreate the API container. Users can connect their own account in the workspace calendar. Google's read-only Calendar permission lets Blok display the chosen calendars and their recurring events. The availability sharing option exposes busy times from the primary calendar to teammates who can access that workspace. Blok stores its OAuth tokens encrypted. Preserve `INTERNAL_SECRET` when restoring the database.

Google returns consent to the registered redirect URI. On a hosted server, the browser that returns must already be signed into the same Blok account: that is what stops a copied consent link from attaching someone else's Google account to its sender. Disconnect removes the local credentials for that workspace. To withdraw Google's grant across installations using the same OAuth client, remove Blok from your Google Account's third-party access page.

#### From the embedded desktop app

The desktop app runs this same server on loopback, so it configures itself: it derives its redirect URI from the origin it serves and needs no `GOOGLE_CALENDAR_REDIRECT_URI`. Google can only deliver that consent to the machine that asked for it, so the returning browser needs no Blok session there, and the one-time state identifies the account.

Create an OAuth client of type **Desktop app**, which accepts any loopback port, and write it to `google-calendar.json` in the instance's data directory — a packaged app inherits no environment variables:

```json
{ "clientId": "YOUR-ID.apps.googleusercontent.com", "clientSecret": "YOUR-SECRET" }
```

| Platform | Data directory |
| --- | --- |
| macOS | `~/Library/Application Support/dev.notiooon.blok/embedded-server/` |
| Windows | `%APPDATA%\dev.notiooon.blok\embedded-server\` |
| Linux | `~/.local/share/dev.notiooon.blok/embedded-server/` |

Restart the app; **Connecter Google** appears in the calendar's source list. An installed client secret is not confidential — Google expects this of installed apps, and PKCE is what protects the exchange. To register an exact URI instead (an OAuth client of type **Web application**), read the stable `ports.public` of that installation from `instance.json` in the same directory and register `http://127.0.0.1:PORT/api/calendar/google/callback`.

## Observabilité des ouvertures de page

Ce déploiement depuis les sources envoie les mesures et exceptions du navigateur à Loki via Faro et Alloy. Les traces d’ouverture du navigateur, de l’API et de la room arrivent dans Tempo via Alloy. Les données expirent après sept jours.

Depuis le dossier `deploy/` :

```bash
export BLOK_OBSERVABILITY=1
export BLOK_BUILD_VERSION="$(git rev-parse --short HEAD)"
./stack.sh build app web
./stack.sh up -d loki tempo alloy
./stack.sh up -d --no-deps --force-recreate --wait app room media web
```

La dernière commande recrée les services Blok. Media et la room partagent le réseau du conteneur `app`. Conserve ces deux variables lors des mises à jour et actualise `BLOK_BUILD_VERSION` quand tu changes de version.

Loki, Tempo et Alloy communiquent sur le réseau Compose. Le navigateur envoie sa télémétrie à `/_blok/telemetry` sur le domaine Blok et nginx transmet cette route à Alloy.

Si Grafana tourne dans un conteneur séparé sur le VPS, raccorde-le au réseau Compose avec `docker network connect blok-cloud_default grafana` (noms par défaut). Dans Grafana, ajoute les sources `http://loki:3100` et `http://tempo:3200`. Importe ensuite `observability/dashboard.json` et sélectionne Loki.

Dans le panneau **Ouvertures lentes ou en erreur et leur trace**, relève un `trace_id` et ouvre-le dans Explore avec la source Tempo. Dans les paramètres Loki, un champ dérivé avec la regex `trace_id=([0-9a-f]{32})` et un lien interne vers Tempo rend cet identifiant cliquable.

La trace situe l’attente avant ouverture, le ticket, la connexion WebSocket, la première synchronisation et le rendu du navigateur. Côté Node, elle montre la délivrance du ticket, l’admission de la room, la préparation de la projection, le rejeu du journal quand la room doit être chargée et la préparation de la réponse initiale. L’identifiant de trace est aléatoire. Les ouvertures lentes, les exceptions et les traces indiquent aussi la famille du système et du navigateur, sa version majeure et le signal mobile. La collecte conserve ces catégories et retire la chaîne user-agent brute ainsi que le modèle de l’appareil. Les événements ne contiennent pas le contenu des pages, les titres, les identifiants de comptes ou de documents, ni les paramètres d’URL.

Le panneau **Incidents et reprises de la collaboration** affiche les échecs de ticket, les ouvertures WebSocket qui expirent, les délais dépassés avant le premier état, les fermetures avec leur code et les reprises après une coupure. Il indique aussi si l’onglet était visible et affiche l’identifiant de trace lorsqu’une ouverture est en cours. Le code `1006` décrit une fermeture anormale vue par le navigateur. Si le proxy ou le serveur a refusé le WebSocket, consulte le statut HTTP dans les logs Nginx. La trace de la room indique aussi son statut et l’étape en cas d’échec après admission.

Pour désactiver la collecte, stoppe les collecteurs et recrée les services sans l’option.

```bash
BLOK_OBSERVABILITY=1 ./stack.sh stop alloy tempo loki
unset BLOK_OBSERVABILITY
./stack.sh build web
./stack.sh up -d --no-deps --force-recreate --wait app room media web
```
