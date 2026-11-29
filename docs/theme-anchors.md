# Écrire un thème pour Blok

Un thème est **des données** : une carte de noms de propriétés CSS vers des
valeurs. Rien n'est exécuté. Deux familles, parce qu'il y a deux namespaces.

```
--blok-*      l'éditeur      ~1 500 jetons   →  editor.tokens.set()
--desktop-*   le chrome          10 jetons   →  style.setProperty
```

Un thème qui ne peint que `--blok-*` s'arrête à la lisière de l'éditeur et
rend plus mal que pas de thème du tout.

## La forme

```json
{
  "name": "Sable",
  "editor": {
    "--blok-bg-primary":   { "light": "#faf8f4", "dark": "#1a1916" },
    "--blok-text-primary": { "light": "#2a2724", "dark": "#e8e4dc" },
    "--blok-radius-block": "6px"
  },
  "shell": {
    "--desktop-canvas": { "light": "#faf8f4", "dark": "#1a1916" },
    "--desktop-ink":    { "light": "#2a2724", "dark": "#e8e4dc" }
  }
}
```

Une chaîne simple s'applique dans les deux modes. `{ light, dark }` laisse la
cascade choisir la moitié qui s'applique — inutile d'écouter le thème résolu et
de tout réappliquer à chaque bascule.

**Ne déclarer que ce qui change.** Tout le reste dérive de la palette de base.

## Les ancres, et ce qu'elles peignent

Ces dix-là décident de l'essentiel. Le reste en découle.

| Ancre | Ce qu'elle peint |
|---|---|
| `--blok-bg-primary` | le fond de la page, derrière tout le contenu |
| `--blok-text-primary` | le corps du texte — c'est l'encre qui doit tenir le contraste |
| `--blok-text-secondary` | les libellés, les mentions, ce qui accompagne sans être lu |
| `--blok-popover-bg` | **toute** surface flottante : menus, boîte à outils, barre en ligne, infobulles |
| `--blok-item-hover-bg` | la rangée sous le pointeur, dans n'importe quel menu |
| `--blok-icon-active-bg` | un état sélectionné. **Gris, jamais bleu** — voir plus bas |
| `--blok-border-subtle` | les filets : séparateurs, contours de cartes, bords de tableaux. Il y a aussi `-primary`, `-strong` et `-secondary`, mais `-subtle` est celui que presque tout utilise |
| `--blok-link` | les liens. C'est le seul endroit où le bleu est chez lui |
| `--blok-focus-ring` | l'anneau de focus clavier, posé par-dessus |
| `--blok-radius-block` | l'arrondi d'un bloc. Les contrôles en dérivent |

Côté chrome, les dix `--desktop-*` sont exactement : `canvas` (le fond), `strip`
(la barre latérale et les bandeaux), `ink`, `muted`, `hover`, `border`,
`focus-ring`, `danger`, plus `sidebar-width` et `cover-gallery-height` qui sont
des longueurs et non des couleurs.

## Trois règles qui ne se négocient pas

**Un état sélectionné n'est jamais bleu.** Ni fond bleu, ni texte bleu, ni icône
bleue. On marque à la façon de Notion : une coche, ou l'encre primaire sur une
surface neutre. Le bleu reste aux liens et aux anneaux de focus.
`test/unit/styles/selected-state-neutral.test.ts` échoue si une valeur bleue
revient par `--blok-icon-active-bg`, `--blok-popover-icon-active-bg` ou leurs
voisines.

**Le corps du texte tient 4,5:1** contre la surface où il est posé. En sombre,
rester **sous ~12:1** sur un fond quasi noir : au-delà, ça bave sur les écrans
OLED.

**Une valeur ne va rien chercher.** `url()`, `image-set()` et compagnie sont
refusés, des deux côtés. Un thème est une donnée qu'on s'échange ; il ne doit
pas pouvoir emporter l'adresse d'un lecteur chez celui qui l'a écrit.

## Ce qu'un thème ne change pas encore

Dit franchement, pour ne pas laisser croire :

- **le toast** est sombre en dur dans les deux modes (`notifier/draw.ts`) ;
- **la carte bookmark** a ses propres `--bookmark-*`, hors du namespace ;
- **les ombres et les espacements** vivent sous `--shadow-*` / `--spacing-*` et
  sont refusés par le filtre `^--blok-*` ;
- **les couleurs de marque** (logos de langages, icônes de services) et le rendu
  PPTX restent fidèles à leur source, par choix.
