# Embeddings locaux — état des lieux (nov. 2026)

## Essai dans Blok sur Mac — 28 novembre 2026

**Réglages → Assistant IA → Configuration → Essai de recherche locale** propose deux boutons, Harrier 0,6B et Qwen3 0,6B. Pour un modèle absent, le bouton télécharge le fichier Q8 et vérifie son SHA-256. Une fois installé, un clic charge un seul modèle, encode quatre passages fictifs et quatre questions en français, puis libère le processus. Le résultat détaille le premier passage retrouvé et la réponse attendue. Tout le calcul se fait sur le Mac. La commande Tauri accepte uniquement le choix du modèle. Elle utilise zéro page de l’espace et zéro clé API. Le chat et l’index de production gardent leur configuration.

### Pourquoi ces deux modèles de la liste ?

| Candidat | Raison de le tester |
| --- | --- |
| **Harrier 0,6B** | Premier candidat qualité de la liste fournie. Microsoft annonce 69,0 sur MTEB multilingue v2. Pour ce Mac, on teste une conversion GGUF Q8 communautaire. Le score publié correspond au modèle de référence. [Microsoft](https://huggingface.co/microsoft/harrier-oss-v1-0.6b) · [Quantification testée](https://huggingface.co/mradermacher/harrier-oss-v1-0.6b-GGUF) |
| **Qwen3-Embedding-0.6B** | Témoin de même taille, même dimension et même quantification. L’éditeur publie directement le GGUF et documente les instructions de recherche et le pooling. Le score multilingue publié est 64,33. [Qwen](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF) |
| EmbeddingGemma 2 | Candidat de la liste à mesurer si la mémoire de l’app devient le facteur décisif. Relever la mémoire résidente avec le contexte réellement utilisé dans Blok. |
| BGE-M3 | Candidat à un essai distinct pour ses représentations denses, lexicales et multi-vecteurs. Comparer sa contribution au lexical déjà présent dans Blok. [BAAI](https://huggingface.co/BAAI/bge-m3) |
| Qwen3 8B et Harrier 27B | À comparer si les modèles compacts échouent sur les questions Blok. Leur coût mémoire compte sur un Mac de 24 Gio qui exécute aussi l’éditeur et la base. |

Le modèle de phrases français intégré à macOS a servi de première mesure immédiatement disponible sur ce Mac. Il a retrouvé le bon passage dans un seul des trois cas répondables. Ce résultat a motivé l’essai des deux modèles de recherche de la liste.

### Mesures sur le Mac de développement

Apple M4 Pro, 24 Gio de mémoire unifiée, macOS 26.6.2. Harrier et Qwen utilisent llama.cpp b12823, une fenêtre de 2 048 tokens, le pooling du dernier token, la normalisation L2 et 1 024 dimensions. L’instruction de recherche en anglais est ajoutée aux questions. Les quatre corps de passages sont encodés tels quels. Les titres identifient les résultats. La configuration est identique pour les deux fichiers Q8, environ 639 Mo chacun. Le processus tourne en mode hors ligne.

| Question | Attendu | Apple | Harrier Q8 | Qwen Q8 |
| --- | --- | --- | --- | --- |
| Que rendre quand je quitte l’entreprise ? | Départ volontaire | Congés annuels | Départ volontaire | Départ volontaire |
| Comment récupérer l’argent de mon déplacement ? | Notes de frais | Notes de frais | Notes de frais | Notes de frais |
| À qui signaler que mon ordinateur ne démarre plus ? | Incident informatique | Départ volontaire | Incident informatique | Incident informatique |
| Quelle indemnité reçoit un salarié démissionnaire ? | Information absente | Incident informatique | Départ volontaire | Départ volontaire |

**Harrier et Qwen retrouvent chacun 3 passages attendus sur 3**. Pour l’indemnité, le passage sur le départ est pertinent, mais il indique uniquement quel matériel rendre. Son score atteint 0,618 avec Harrier et 0,564 avec Qwen, au-dessus du score de certaines réponses correctes. Sur ces exemples, un seuil de similarité seul ne permet donc pas de décider si le texte contient la réponse.

Trois exécutions consécutives du banc ont conservé le même classement. Harrier a pris 1 320, 1 248 et 859 ms, Qwen 792, 771 et 411 ms. Chaque mesure inclut le lancement du programme, le chargement du modèle et huit encodages. Harrier a été lancé en premier dans chaque paire et les caches du système peuvent intervenir. La latence d’une question avec un modèle déjà chargé reste à mesurer. Le banc de 30 documents ci-dessous mesure le pic résident.

### Reproduire ou préparer un deuxième Mac

Depuis la racine du dépôt sur un Mac Apple Silicon équipé des outils de compilation Xcode :

```sh
desktop/scripts/prepare-embedding-trial.sh both
node desktop/runtime/embedding-trial/compare.mjs --probe harrier
node desktop/runtime/embedding-trial/compare.mjs --probe qwen
```

Le script accepte aussi `harrier` ou `qwen` pour limiter le téléchargement. Il vérifie les empreintes SHA-256 des poids, de la distribution llama.cpp et des sources de son exemple d’encodage. Les fichiers de l’essai sont dans `~/Library/Caches/Blok/embedding-trial/v1`. Une fois préparés, les boutons fonctionnent hors ligne. Le moteur llama.cpp est livré dans la distribution desktop avec serveur embarqué pour Apple Silicon, à côté du Node fourni par Blok. Les poids sont téléchargés à la demande. L’application utilise le même moteur de comparaison que la CLI, dans `desktop/runtime/embedding-trial/`.

### Installation et pression mémoire

L’ouverture des réglages vérifie la machine sans télécharger de poids. Les profils locaux nécessitent un Mac Apple Silicon et au moins 16 Gio de RAM physique. Le téléchargement exige également la présence du moteur, une pression mémoire normale, une marge estimée d’au moins 3 Gio et assez de place pour le fichier plus 256 Mio. La marge est estimée à partir des pages libres et du minimum entre pages inactives et pages adossées à des fichiers. Cette estimation complète le signal de pression du noyau. Le palier de 16 Gio reste à valider sur un Mac de cette capacité.

Le processus d’inférence charge les poids pendant un lot, puis quitte. Le banc contrôle la mémoire avant chaque lot et toutes les 500 ms pendant son exécution. Une pression anormale ou une marge estimée sous 1,5 Gio interrompt le groupe de processus pour libérer la RAM. Cet écart avec les 3 Gio exigés au démarrage laisse de la place au modèle lui-même. Le lot courant peut être repris après 5 secondes. Au bout de six attentes, l’essai rend la main en indiquant qu’il est en pause. Un nouveau clic reprend sur les vecteurs déjà écrits. Le téléchargement écrit dans un fichier temporaire, vérifie la taille et l’empreinte puis le renomme. Le Mac peut purger les poids placés dans son répertoire de caches.

### Cadence d’indexation des pages

Le serveur hébergé possède une file PostgreSQL `page_embedding_jobs`, avec une entrée par page. Une création ou une modification pertinente la remet en file. Le worker prend une page à la fois et réutilise les empreintes des passages inchangés. Il vérifie la file toutes les trois secondes au repos et programme le travail suivant après 100 ms lorsqu’il a traité une page. Une erreur reprogramme la page avec un délai croissant. Depuis le 12 décembre 2026, la même file sert l’un ou l’autre fournisseur, au choix de l’espace dans **Réglages → Assistant IA → Recherche par le sens** : désactivée, OpenAI ou sur ce Mac.

- **Sur ce Mac** : `llama-server --embedding` (llama.cpp b12823, livré dans `embedding-engine/llama-b12823/`) avec Qwen3-Embedding-0,6B Q8. Le shell le lance à la première demande et l’arrête après 60 s d’inactivité. Mesure sur 20 pages factices (M4 Pro) : 5,7 s pour tout indexer, chargement compris (environ 3,5 s), pic résident de 983 Mo, puis 15 ms par question. Qwen plutôt qu’Harrier : poids publiés par l’éditeur, même score sur le banc à une question près, et un fichier déjà vérifié par l’essai.
- Les vecteurs 1024 vont dans `page_chunks_1024`, ceux d’OpenAI restent dans `page_chunks` (1536). Changer de fournisseur relit toutes les pages et efface les vecteurs de l’autre.
- Une page privée scellée n’est jamais envoyée ni gardée, quel que soit le fournisseur.
- `blok_search` (MCP) fait la même recherche hybride que le chat. La palette reste lexicale : elle interroge à chaque frappe.

### Mesure sur un vrai espace — 12 décembre 2026

Copie de l'espace de travail de Joce restaurée dans un aperçu : 253 pages, 2 220 passages. Le jeu de 40 questions est dans `~/assistant/rag-eval` : 12 exactes, 14 paraphrases et 14 floues, posées comme Joce les pose. Le rappel compte une question comme trouvée quand une page attendue sort au rang 1, dans les 3 premiers ou dans les 10 premiers de `blok_search`.

| Rappel @1 / @3 / @10 | Lexical | Hybride, 5 résultats | Hybride, 10 résultats |
| --- | --- | --- | --- |
| Toutes | 63 / 83 / 90 % | 70 / 80 / 83 % | **75 / 85 / 98 %** |
| Exactes | 92 / 100 / 100 % | 92 / 100 / 100 % | 92 / 100 / 100 % |
| Paraphrases | 43 / 64 / 79 % | 43 / 57 / 64 % | 50 / 64 / 100 % |
| Floues | 57 / 86 / 93 % | 79 / 86 / 86 % | 86 / 93 / 93 % |

- Indexer les 253 pages prend 134 s, chargement compris. `llama-server` atteint 924 Mo, le service 112 Mo. Une question prend ensuite environ 55 ms en médiane via MCP.
- La fusion coupait à 5 résultats, même quand `blok_search` en demandait 10. Elle garde désormais la limite demandée : 10 pour `blok_search`, toujours 5 pour le chat.
- Le seuil de 0,45 ne filtre rien sur ces pages. Toutes les similarités vont de 0,57 à 0,85. Les faux voisins sont des pages presque vides (« Espace de démonstration », « Nouvelle page »), qui ressemblent à toutes les questions. Sans le lexical, le modèle ne place que 36 % des paraphrases dans les 3 premiers.
- **Piège de mesure.** Le serveur calcule au plus 30 embeddings de question par minute et par compte. Au-delà, la recherche retombe sur le lexical seul, sans erreur. Un banc qui enchaîne 40 questions mesure donc le lexical sur les dernières. Espacer les questions d'au moins 2,1 s (`mesure.ts --pause-ms 2100`), puis vérifier dans `runtime.log` qu'il y a un événement `embedding.query` par question.

### Comparaison sur 30 documents

Dans **Réglages → Assistant IA → Configuration → Essai de recherche locale**, ouvrir **Comparer les index sur 30 documents**. Le banc dédié aux embeddings accepte les Mac Apple Silicon à partir de **16 Gio de mémoire physique**. Ce palier est un choix conservateur pour laisser de la place à Blok, PostgreSQL et aux autres applications. La mesure porte sur un M4 Pro de 24 Gio.

Le corpus versionné contient 30 documents fictifs courts, 30 questions françaises annotées avec leur passage attendu et 5 questions auxquelles aucun passage ne répond. Le banc lance un seul modèle à la fois, par lots de 12, avec un contexte de 2 048 tokens. Les deux exécutions ont produit les mêmes rangs en inversant l’ordre des modèles et en recréant les deux index.

| Sur le M4 Pro | Qwen3 0,6B Q8 | Harrier 0,6B Q8 |
| --- | ---: | ---: |
| Passage attendu en premier | 24/30 | 25/30 |
| Passage attendu dans les trois premiers | 27/30 | 30/30 |
| Encodage et écriture des 30 passages | 1,59–2,36 s | 1,61–2,80 s |
| Encodage et écriture des 35 questions en lots | 1,41–1,67 s | 1,36–1,47 s |
| Pic résident de l’encodeur, RSS | 1,11 Gio | 1,11 Gio |
| Fichier de poids | 639 Mo | 639 Mo |

Le temps inclut le démarrage du programme par lot. Le modèle lancé en second a indexé plus vite dans les deux essais. Le pic résident provient de `/usr/bin/time -l` sur le processus d’encodage et exclut l’éditeur et PostgreSQL. Le cache système et la mémoire partagée influent sur les mesures.

De Qwen à Harrier, quatre questions gagnent la première place et trois la perdent, soit **+3,3 points** (80 % → 83,3 %). Le rapport expose chaque changement. Les cinq questions sans réponse restent visibles dans le JSON avec le passage le plus proche. Évaluer l’abstention nécessite de faire répondre le système complet. Le résultat présenté ici mesure le classement vectoriel sur cet échantillon.

Le banc enregistre les vecteurs dans `~/Library/Application Support/Blok/embedding-trial/` sous un identifiant propre au fournisseur, aux poids ou au modèle, aux dimensions et à la recette. Un manifeste associe chaque identifiant de document à l’empreinte de son texte. Deux versions d’un corpus ou deux modèles peuvent cohabiter. Un calcul interrompu peut reprendre sur les vecteurs manquants. Chaque comparaison terminée enregistre son rapport avec l’identité du corpus. Le profil actif du banc change uniquement sur demande. La recherche de l’espace continue de servir son propre index.

**Rejouer le banc** depuis la racine du dépôt avec Node 22 ou ultérieur après préparation des poids locaux :

```sh
trial=desktop/runtime/embedding-trial/compare.mjs
node "$trial" qwen harrier
node "$trial" --activate harrier
node "$trial" --replay-active
node "$trial" --activate qwen
```

**Comparer avec une API.** Dans les réglages d’un espace local sur Mac, **Qwen → OpenAI (clé de ce Mac)** utilise la clé personnelle du trousseau. En ligne de commande, choisir `node "$trial" qwen openai` avec `OPENAI_API_KEY`, ou `node "$trial" qwen opencode` avec `OPENCODE_API_KEY`. Chaque clé est associée à un endpoint fixe. Ces profils encodent le corpus fictif avec `text-embedding-3-small` en 1 536 dimensions et comptent les tokens communiqués par le fournisseur. Un poste sans modèle local peut comparer deux profils API avec `node "$trial" openai opencode`. [API OpenAI](https://developers.openai.com/api/docs/guides/embeddings) · [Modèles OpenCode Console](https://opencode.ai/docs/console/models/#embedding-models)

### Avant d’indexer un espace

1. Étendre le banc de classement au lexical de Blok, à la recherche hybride et aux réponses avec citations. Inclure noms propres, paraphrases, document périmé, modification récente, visibilité retirée et information absente. Mesurer rang du bon bloc, abstentions, débit initial, latence à chaud et pic mémoire.
2. Si un modèle convient, conserver son index par espace et par profil (modèle, révision ou empreinte des poids, dimensions, recette de texte). Les vecteurs Harrier et Qwen ont la même dimension et des espaces différents. L’index OpenAI en 1 536 dimensions reste distinct. Prendre en charge l’invalidation et les droits avant d’envoyer des passages au chat.
3. Laisser l’utilisateur choisir indépendamment le moteur de recherche et le fournisseur de réponse. Codex ou Claude avec l’abonnement connecté peuvent rédiger à partir des passages sélectionnés. Ceux-ci sont alors transmis au fournisseur du chat.

## Modèles

| Modèle | Multilingue v2 | Params / dims | Ctx | Licence |
|---|---|---|---|---|
| harrier-oss-v1-27b | 74,3 | 27B / 5376 | 32K | MIT |
| Qwen3-Embedding-8B | 70,6 (#1 RTEB) | 8B / 4096 | 32K | Apache 2.0 |
| **harrier-oss-v1-0.6b** | **69,0** | 0.6B / 1024 | 32K | MIT |
| Qwen3-Embedding-0.6B | 64,3 | 0.6B / 1024 | 32K | Apache 2.0 |
| EmbeddingGemma 2 | 61,4 | 270M / 768 | 8K | Apache 2.0 |
| BGE-M3 | ~59,6 | 568M / 1024 | 8K | MIT |

Le score multilingue aide à présélectionner les modèles. Le rejeu des questions françaises de Blok mesure leur utilité sur les pages du produit.
EmbeddingGemma 2 (6 oct. 2026) : le gain est le ctx 8K, le multimodal et le code
(+9,9), pas le texte (+0,21). L'anglais recule même (69,67 → 68,46).

## RAM : c'est le contexte, pas les poids

Mesuré (M1 Ultra, Ollama, 15 oct. 2026) : EmbeddingGemma 2 ctx 8K = **542 Mo**,
Qwen3-0.6B ctx 32K = **5,8 Go**. Même taille de téléchargement (~640 Mo).
Le runtime préalloue tout le cache KV au démarrage.

```
poids = n_params × octets/param     # bf16=2 · Q8≈1 · Q4_K_M≈0,66
KV    = ctx × n_layers × 2 × n_kv_heads × head_dim × 2
RAM   ≈ (poids + KV) × 1,2
```

Ordre de grandeur pour un 0.6B : **~0,1 Mo par token de contexte**.
2K → 0,2 Go · 8K → 0,9 Go · 32K → 3,6 Go.
Plafonner `num_ctx` rapporte plus que descendre en Q4.
Ollama alloue `num_ctx × OLLAMA_NUM_PARALLEL` — mettre `=1` pour l'indexation.

### Paliers par machine

| RAM | Budget | Modèle + ctx |
|---|---|---|
| 8 Go | 0,5 Go | EmbeddingGemma 2, ctx 2K |
| 16 Go | 1,5 Go | harrier-0.6b / Qwen3-0.6B Q8, ctx 4K |
| 24–32 Go | 4 Go | idem bf16, ctx 8K |
| 48 Go+ | 10 Go | Qwen3-4B |
| 64 Go+ / GPU 24 Go | 20 Go | Qwen3-8B |

Détection : `os.totalmem()`, budget = `min(total × 0,25, total − 8 Go)`.
Ne pas utiliser `os.freemem()` (faux sur macOS, ignore le cache purgeable).
Apple Silicon = mémoire unifiée, pas de VRAM séparée ; plafond GPU ≈ 75 % du total.
Le seul test fiable reste un micro-bench de 20 chunks au premier lancement.

## Runtimes sans Ollama

| Approche | Format | Process | Pour quoi |
|---|---|---|---|
| Transformers.js / onnxruntime-node | ONNX | in-process Node | portable, zéro install |
| fastembed (-js / -rs) | ONNX | in-process | le plus simple |
| node-llama-cpp | GGUF | in-process Node | GPU sans daemon — **voir pièges** |
| `llama-server --embedding` | GGUF | 2e process | API compatible OpenAI |
| TEI (Rust, HF) | ONNX | serveur | débit, batching dynamique |
| fastembed-rs / candle | ONNX | in-process Rust | app desktop Tauri |

```bash
llama-server -m embed.gguf --embedding --pooling mean --alias local-embed
# /v1/embeddings → compatible avec le provider() existant
```

### Pièges silencieux

- **node-llama-cpp** : sur modèle non-causal (EmbeddingGemma), `getEmbeddingFor()`
  diverge de llama.cpp dès que l'entrée dépasse le `batchSize` — sans warning.
  Sur bge-m3 (vocab UGM), le BOS n'est jamais préfixé → pooling CLS cassé.
  Forcer `batchSize = contextSize` et comparer à `llama-embedding`.
- **ONNX** : l'export `onnx-community` garde des ops `com.microsoft.*` correctes
  uniquement sous ORT. Hors ORT → vecteurs crédibles mais faux.
- **EmbeddingGemma 2** : pas de fp16, q8/q4 seulement. Transformers.js ≥ 4.3.1.
  `google/embeddinggemma-2` n'a pas de poids ONNX → viser `onnx-community`.
- **Perf** : onnxruntime-node CPU mesuré à ~650 ms/vecteur. Metal change tout.
- **harrier** : pas de poids ONNX/GGUF officiels, servi via TEI.

## Multi-embedding : faire cohabiter OpenAI et local

Règle unique : **un vecteur n'est comparable qu'à un vecteur de la même
projection.** Deux modèles ne partagent aucun espace, même à dimension égale.

La projection est déjà le mécanisme (`embeddings.ts`) :
`PROJECTION = modèle + ':' + dims + ':' + version`. Elle bouge dès que le texte
envoyé change, pas seulement le modèle.

Ce qu'il faut pour en tenir plusieurs :

1. **Une table (ou partition) par dimension.** pgvector fige la dimension dans la
   colonne — `vector(1536)` aujourd'hui. Un modèle 768d ou 1024d ne rentre pas.
   Soit une table par dims, soit le MRL pour tout ramener à une dimension commune.
2. **`projection` dans la clé primaire des chunks**, et dans le `WHERE` de toute
   recherche. Jamais d'agrégat cross-projection.
3. **Un index HNSW par (table, projection)**, jamais partagé.
4. **Seuil de similarité par projection.** `MIN_COSINE_SIMILARITY = 0.4` est
   calibré pour `text-embedding-3-small` sur des questions FR — non transférable.
5. **Double écriture pendant la bascule** : indexer la nouvelle projection en
   arrière-plan, lire l'ancienne, basculer quand la couverture est complète.
   C'est ce qui rend le changement de modèle non destructif.
6. **La projection choisie est une propriété du workspace**, pas de la requête —
   sinon une requête embarquée avec un modèle A cherche dans un index B.

Routage par machine : palier RAM → modèle → projection. Un poste faible écrit
dans une projection différente d'un poste puissant ; les deux restent
cohérents tant que lecture et écriture partagent la projection.

## Sources

- https://www.maximem.ai/blog/best-embedding-models-2026
- https://huggingface.co/microsoft/harrier-oss-v1-0.6b
- https://regolo.ai/embeddinggemma-2-vs-qwen3-embedding-benchmarks/
- https://blog.google/innovation-and-ai/technology/developers-tools/embeddinggemma-2/
- https://huggingface.co/onnx-community/embeddinggemma-2-ONNX
- https://github.com/withcatai/node-llama-cpp/issues/674
- https://github.com/withcatai/node-llama-cpp/issues/683
- https://github.com/anush008/fastembed-rs
- https://particula.tech/blog/text-embeddings-inference-vs-vllm-vs-infinity
- https://modelpiper.com/blog/iogpu-wired-limit-mb-mac
