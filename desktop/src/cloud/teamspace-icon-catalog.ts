import {shellText} from '../shell-i18n';
import * as glyphs from '../../../src/components/icons';

const home = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="m1.6 7 6.4-5.3L14.4 7l-1.5.2V14H9.5V9H6.6v5H3.1V7.2z"/></svg>';

// Only these application-owned drawings can be rendered as markup.
export const teamspaceSymbols = [
  ['building', 'Bâtiment', glyphs.IconBuilding20], ['home', 'Maison', home], ['people', 'Équipe', glyphs.IconPeople20],
  ['library', 'Bibliothèque', glyphs.IconLibrary20], ['bookmark', 'Marque-page', glyphs.IconBookmark20], ['calendar', 'Calendrier', glyphs.IconCalendar20],
  ['star', 'Étoile', glyphs.IconStarFilled20], ['globe', 'Monde', glyphs.IconGlobe20], ['map', 'Carte', glyphs.IconMap20],
  ['chart', 'Graphique', glyphs.IconChart20], ['code', 'Code', glyphs.IconCode20], ['database', 'Base de données', glyphs.IconDatabase20],
  ['board', 'Tableau', glyphs.IconBoard20], ['paint', 'Design', glyphs.IconPaintBrush20], ['palette', 'Nuancier', glyphs.IconFanDeck20],
  ['image', 'Image', glyphs.IconImage20], ['music', 'Musique', glyphs.IconMusic20], ['video', 'Vidéo', glyphs.IconVideo20],
  ['bulb', 'Idée', glyphs.IconEmojiLightbulb20], ['bolt', 'Éclair', glyphs.IconBolt20], ['sparkles', 'Étincelles', glyphs.IconWand20],
  ['rose', 'Rose', glyphs.IconRose20], ['heart', 'Cœur', glyphs.IconEmojiHeart20], ['flag', 'Drapeau', glyphs.IconEmojiFlag20],
  ['ball', 'Sport', glyphs.IconEmojiBall20], ['mail', 'Courrier', glyphs.IconMail20], ['chat', 'Conversation', glyphs.IconMessage20],
  ['inbox', 'Boîte de réception', glyphs.IconInbox20], ['link', 'Lien', glyphs.IconLink20], ['clip', 'Trombone', glyphs.IconPaperclip20],
  ['pin', 'Épingle', glyphs.IconPinFilled20], ['lock', 'Cadenas', glyphs.IconLock20], ['clock', 'Horloge', glyphs.IconClock20],
  ['alarm', 'Réveil', glyphs.IconAlarm20], ['package', 'Colis', glyphs.IconPackage20], ['ticket', 'Billet', glyphs.IconTicket20],
  ['card', 'Carte bancaire', glyphs.IconCreditCard20], ['file', 'Document', glyphs.IconFile20], ['table', 'Table', glyphs.IconTable20],
  ['gallery', 'Galerie', glyphs.IconGallery20], ['list', 'Liste', glyphs.IconList20], ['check', 'Cocher', glyphs.IconCheck20],
  ['pencil', 'Crayon', glyphs.IconPencil20], ['phone', 'Téléphone', glyphs.IconPhone20], ['brush', 'Rouleau', glyphs.IconPaintRoller20],
  ['dice', 'Dé', glyphs.IconEmojiDice20], ['sparkle', 'Éclat', glyphs.IconEmojiSparkles20], ['cat', 'Chat', glyphs.IconEmojiNavCat20],
  ['burger', 'Burger', glyphs.IconEmojiNavBurger20], ['car', 'Voiture', glyphs.IconEmojiNavCar20], ['smile', 'Sourire', glyphs.IconEmojiSmile20],
  ['hearts', 'Tendresse', glyphs.IconEmojiHearts20], ['compass', 'Boussole', glyphs.IconEmojiMap20], ['shine', 'Étoile filante', glyphs.IconEmojiStar20],
  ['currency', 'Monnaie', glyphs.IconCurrency20], ['timeline', 'Chronologie', glyphs.IconTimeline20], ['agenda', 'Agenda', glyphs.IconViewCalendar20],
  ['feed', 'Fil', glyphs.IconViewFeed20], ['dashboard', 'Tableau de bord', glyphs.IconViewDashboard20], ['form', 'Formulaire', glyphs.IconForm20],
  ['templates', 'Modèles', glyphs.IconTemplates20], ['folder', 'Dossier', glyphs.IconFolderQuestion20], ['group', 'Groupe', glyphs.IconGroup20],
  ['filter', 'Filtre', glyphs.IconFilter20], ['sort', 'Tri', glyphs.IconSort20], ['sum', 'Somme', glyphs.IconSigma20],
  ['doc', 'Texte', glyphs.IconFileDoc20], ['sheet', 'Tableur', glyphs.IconFileSheet20], ['slides', 'Présentation', glyphs.IconFileSlides20],
  ['archive', 'Archive', glyphs.IconFileArchive20], ['page', 'Page', glyphs.IconPage20], ['profile', 'Profil', glyphs.IconUserCircle20],
  ['mention', 'Mention', glyphs.IconAt20], ['annotation', 'Annotation', glyphs.IconAnnotation20], ['unlocked', 'Cadenas ouvert', glyphs.IconLockOpen20],
  ['upload', 'Envoi', glyphs.IconUpload20], ['download', 'Téléchargement', glyphs.IconDownload20], ['search', 'Recherche', glyphs.IconSearch20],
  ['bell', 'Cloche', glyphs.IconBell20], ['info', 'Information', glyphs.IconInfo20], ['help', 'Aide', glyphs.IconHelp20],
  ['warning', 'Alerte', glyphs.IconWarning20], ['highlighter', 'Surligneur', glyphs.IconHighlighter20], ['eraser', 'Gomme', glyphs.IconEraser20],
  ['fill', 'Remplissage', glyphs.IconFill20], ['hexagon', 'Hexagone', glyphs.IconHexagon20], ['ellipse', 'Ellipse', glyphs.IconEllipse20],
  ['rectangle', 'Rectangle', glyphs.IconRoundedRectangle20], ['spotlight', 'Projecteur', glyphs.IconSpotlight20], ['play', 'Lecture', glyphs.IconPlayerPlay20],
  ['columns', 'Colonnes', glyphs.IconColumns20], ['tabs', 'Onglets', glyphs.IconTabs20], ['number', 'Numéro', glyphs.IconNumero20],
  ['equation', 'Équation', glyphs.IconEquation20], ['hashtag', 'Canal', glyphs.IconHash20], ['quote', 'Citation', glyphs.IconQuote20],
  ['refresh', 'Cycle', glyphs.IconRefresh20], ['cursor', 'Curseur', glyphs.IconCursor20], ['game', 'Jeu', glyphs.IconEmojiGamepad20],
  ['sprout', 'Pousse', glyphs.IconEmojiSprout20], ['food', 'Cuisine', glyphs.IconEmojiUtensils20], ['bowl', 'Bol', glyphs.IconEmojiBowl20],
  ['planet', 'Planète', glyphs.IconEmojiGlobe20],
] as const;

export const teamspaceColors: Record<string, {label:string; css:string}> = {
  gray: {label:shellText("Gris"), css:'currentColor'}, blue:{label:shellText("Bleu"), css:'#448fdb'}, green:{label:shellText("Vert"),css:'#44977e'},
  orange:{label:shellText("Orange"),css:'#d08444'}, red:{label:shellText("Rouge"),css:'#d66660'}, purple:{label:shellText("Violet"),css:'#a07bd0'},
};

export async function teamspaceImage(file: File): Promise<string> {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('Choisissez une image PNG, JPEG ou WebP de 5 Mo maximum.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    throw new Error('Impossible de lire cette image.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
