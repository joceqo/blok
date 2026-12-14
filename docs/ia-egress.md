# Filtrage des réponses de l’IA, secrets et données personnelles

Décision du 28 novembre 2026.

**Décision pour le chat.** Avant d’afficher une nouvelle réponse fondée sur des pages, Blok redemande au serveur si le lecteur peut encore ouvrir chacune des pages fournies. Une page peut être devenue privée pendant la rédaction, même si le modèle cite uniquement une autre source. Le serveur applique les droits directs et hérités. Une réponse qui dépend d’une page devenue inaccessible peut être relancée avec les sources actuelles. Cette vérification porte sur les pages directement utilisées et intervient à la livraison de la réponse. Les conversations et les copies déjà remises au lecteur ont leur propre cycle de conservation.

Le panneau masque les formats de clés OpenAI, Anthropic et GitHub reconnus dans les messages texte envoyés et dans les réponses. Le service applique aussi le masquage au texte des nouveaux appels d’embedding. Le nom du contact, son adresse professionnelle, le montant, la date et les citations peuvent rester utiles. La détection des secrets embarqués dans une image ou dans une vidéo, les outils d’édition et le trafic MCP sont hors du périmètre de cette première version.

### Sous-pages et liens entre pages

Une sous-page créée sous **Finance** hérite de son parent. Si Marie reçoit un partage sur Finance, il s’applique aussi à la sous-page **Budget 2027**. Un **Guide de l’équipe** situé ailleurs peut contenir un bloc « Lien vers une page » qui pointe vers Budget 2027. Insérer ce bloc conserve la hiérarchie et les partages des deux pages.

La recherche lexicale du service Node conserve l’identifiant de la cible dans l’index du guide. Pour composer un extrait de lien, elle résout le titre avec les droits du lecteur au moment de la requête. En cas de retrait du partage pendant la rédaction, le chat contrôle aussi la cible avant d’afficher la nouvelle réponse. Un titre saisi à la main dans un paragraphe ordinaire fait partie du texte du guide et suit ses permissions.

### Bibliothèques examinées

| Bibliothèque | Usage pertinent dans Blok | Décision |
| --- | --- | --- |
| [Secretlint](https://github.com/secretlint/secretlint) | Règles JavaScript spécialisées pour repérer des identifiants dans les fichiers. | Candidat pour contrôler les fixtures, exemples et exports avant leur publication. |
| [Guardrails AI](https://guardrailsai.com/hub/validator/guardrails/provenance_llm) | Validateur de provenance qui compare une réponse à ses sources avec un modèle. | Candidat pour l’évaluation hors ligne des mauvaises réponses. Mesurer ses faux rejets sur les réponses françaises avant d’envisager un contrôle interactif. |
| [llm-stream-guardrails](https://github.com/roshcompanylabs/llm-stream-guardrails) | TypeScript, texte complet ou flux, détecteurs configurables, fonctionnement local. | Version npm 0.7.9 essayée isolément. Candidat pour le futur affichage token par token. |
| [Arcjet Redact](https://docs.arcjet.com/redact/reference) | Masquage local configurable des données personnelles dans du texte JavaScript. | À évaluer sur le texte envoyé au fournisseur et sur les exports, avec une politique adaptée à chaque destination. |
| [Microsoft Presidio](https://microsoft.github.io/presidio/) | Détection contextuelle, entités nommées, expressions régulières et sommes de contrôle, avec des reconnaisseurs personnalisables. | Candidat pour les espaces RH ayant besoin d’une couverture métier et linguistique plus large. Évaluer sur un corpus français. |

**Essai sur la qualité.** Sur les 12 exemples métier de `ai-egress.test.ts`, le réglage standard de `llm-stream-guardrails` a modifié trois exemples utiles (e-mail, téléphone et clé publiable de test Stripe). Le réglage limité aux détecteurs `secret` et `pemKey` a encore masqué la clé publiable de test. Le filtre ciblé de Blok a conservé les 12 exemples et masqué les huit exemples de clés techniques synthétiques du test. Ce petit corpus mesure les régressions sur ces exemples. Il reste à mesurer les erreurs sur de vraies **catégories de demandes** avec des personnes et des secrets fictifs.

### Données personnelles et RGPD

Le droit de lire une page dans Blok, la nécessité de transmettre un champ à un fournisseur externe et la possibilité de le consigner dans une trace sont trois décisions distinctes. Le principe de minimisation s’apprécie au regard de la finalité du traitement. Pour Blok, cela conduit à définir une politique par destination. [CNIL — minimisation](https://www.cnil.fr/fr/definition/minimisation)

| Destination | Exemple | Politique proposée pour le prochain essai |
| --- | --- | --- |
| Réponse au lecteur autorisé | « Qui contacter pour rendre mon badge ? » | Conserver l’adresse professionnelle nécessaire et sa citation. Pour « combien de badges ? », renvoyer le total seul. |
| Fournisseur de génération ou d’embeddings | Une ligne RH contient une procédure, un téléphone personnel et des coordonnées bancaires. | Évaluer l’exclusion de colonnes sensibles dès la sélection du contexte et avant l’indexation. La visibilité de la ligne et l’utilité de chacune de ses colonnes se vérifient séparément. |
| Télémétrie | Une clé ou une donnée personnelle est détectée. | Compter la catégorie, la destination et la durée. Exclure la valeur détectée, le prompt et la réponse des événements. |
| Export d’un 👎 vers un cas de test | La question contient le nom et les coordonnées d’un salarié. | Proposer une prévisualisation avec des valeurs fictives et préserver la structure de la question et la citation attendue. |

**Protocole proposé.** Construire des paires de questions françaises où la même donnée doit tantôt être conservée, tantôt être omise. Inclure les e-mails professionnels et personnels, les téléphones, les IBAN, les références métier ressemblant à un identifiant et des champs RH sur la santé. Rejouer les paires localement en mode observation, avec des compteurs sans texte. Mesurer séparément les divulgations, les réponses rendues inutiles et la latence. Les règles par destination, l’export expurgé et ces compteurs restent à implémenter. La conformité globale exige également d’examiner les finalités, les fournisseurs, la conservation et l’exercice des droits. [CNIL — IA et RGPD](https://www.cnil.fr/fr/intelligence-artificielle/ia-comment-etre-en-conformite-avec-le-rgpd)
