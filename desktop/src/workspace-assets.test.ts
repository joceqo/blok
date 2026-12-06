import { describe, expect, it } from 'vitest';
import {
  assetReference,
  extensionFor,
  isAssetName,
  isAssetReference,
  resolveAssetReference,
  splitDataUrl,
  storeAsset,
} from './workspace-assets';

describe('splitDataUrl', () => {
  it('takes apart what an editor hands over', () => {
    expect(splitDataUrl('data:image/png;base64,iVBORw0KGgo=')).toEqual({
      mime: 'image/png',
      base64: 'iVBORw0KGgo=',
    });
  });

  // Le navigateur écrit parfois le type en majuscules, ou ajoute des paramètres.
  it('reads the type whatever its case and extras', () => {
    expect(splitDataUrl('data:IMAGE/JPEG;charset=utf-8;base64,/9j/4AA=')?.mime).toBe('image/jpeg');
  });

  // Une URL distante est déjà un fichier quelque part : rien à ranger.
  it('refuses anything that is not a base64 data url', () => {
    for (const input of ['https://example.test/a.png', 'data:image/png,notbase64', '', 'data:']) {
      expect(splitDataUrl(input)).toBeNull();
    }
  });

  // Le base64 d'une image contient des « / » et des « + » : les perdre
  // corromprait le fichier écrit.
  it('keeps every base64 character, slashes and pluses included', () => {
    expect(splitDataUrl('data:image/jpeg;base64,a+b/c=')?.base64).toBe('a+b/c=');
  });
});

describe('extensionFor', () => {
  it('names the formats a page actually holds', () => {
    expect(extensionFor('image/png')).toBe('png');
    expect(extensionFor('image/jpeg')).toBe('jpg');
    expect(extensionFor('image/gif')).toBe('gif');
    expect(extensionFor('image/webp')).toBe('webp');
    expect(extensionFor('image/svg+xml')).toBe('svg');
  });

  // Une liste blanche, pas une déduction : un type inventé écrirait un fichier
  // dont l'extension viendrait d'un texte reçu de l'extérieur.
  it('refuses a type it does not know', () => {
    for (const mime of ['application/x-msdownload', 'text/html', 'image/../../etc', '']) {
      expect(extensionFor(mime)).toBeNull();
    }
  });
});

describe('isAssetName', () => {
  it('accepts a name the store itself made', () => {
    expect(isAssetName('a'.repeat(64) + '.png')).toBe(true);
  });

  // Le nom vient du disque et finit dans un chemin : tout ce qui sort du
  // gabarit pourrait désigner un autre fichier que le sien.
  it('refuses anything that could point elsewhere', () => {
    for (const name of [
      '../secret.png',
      'a/b.png',
      'a'.repeat(63) + '.png',
      'a'.repeat(64) + '.exe',
      'A'.repeat(64) + '.png',
      'a'.repeat(64),
      '',
    ]) {
      expect(isAssetName(name), name).toBe(false);
    }
  });
});


const png = 'data:image/png;base64,iVBORw0KGgo=';

function bridgeThatStores(saved: string[] = []) {
  return {
    invoke: async (command: string, args?: Record<string, unknown>) => {
      if (command === 'save_workspace_asset') {
        saved.push(String(args?.data));
        return 'a'.repeat(64) + '.png';
      }
      if (command === 'workspace_asset_path') return '/data/assets/' + String(args?.name);
      throw new Error('unexpected ' + command);
    },
    convertFileSrc: (path: string) => 'blok-asset://' + path,
  };
}

describe('storeAsset', () => {
  it('writes the picture and keeps only its reference', async () => {
    const sent: string[] = [];
    const reference = await storeAsset(png, undefined, bridgeThatStores(sent));
    expect(reference).toBe(assetReference('a'.repeat(64) + '.png'));
    expect(sent).toEqual(['iVBORw0KGgo=']);
    expect(reference).not.toContain('base64');
  });

  // Sans Tauri — un navigateur — il n'y a pas de disque où écrire. Garder la
  // data URL vaut mieux que perdre l'image.
  it('leaves the data url alone where there is no disk', async () => {
    expect(await storeAsset(png, undefined, undefined)).toBe(png);
  });

  // Une image déjà rangée, ou distante, n'a rien à réécrire.
  it('leaves anything that is not a data url alone', async () => {
    const already = assetReference('b'.repeat(64) + '.png');
    expect(await storeAsset(already, undefined, bridgeThatStores())).toBe(already);
    expect(await storeAsset('https://example.test/a.png', undefined, bridgeThatStores())).toBe('https://example.test/a.png');
  });

  // Un format inconnu ne doit pas faire perdre ce que la personne a collé.
  it('keeps an unsupported type as it was', async () => {
    const odd = 'data:application/zip;base64,UEsDBA==';
    expect(await storeAsset(odd, undefined, bridgeThatStores())).toBe(odd);
  });

  // Le disque peut être plein ou en lecture seule : l'image reste affichée.
  it('falls back to the data url when the write fails', async () => {
    const failing = { invoke: () => Promise.reject(new Error('disk full')) };
    expect(await storeAsset(png, undefined, failing)).toBe(png);
  });
});

describe('resolveAssetReference', () => {
  it('turns a reference into something the view can show', async () => {
    const url = await resolveAssetReference(assetReference('c'.repeat(64) + '.png'), undefined, bridgeThatStores());
    expect(url).toBe('blok-asset:///data/assets/' + 'c'.repeat(64) + '.png');
  });

  it('leaves an ordinary url alone', async () => {
    expect(await resolveAssetReference('https://example.test/a.png', undefined, bridgeThatStores())).toBe('https://example.test/a.png');
  });

  // Une image rangée puis supprimée ne doit pas casser l'ouverture de la page.
  it('gives back the reference when the file is gone', async () => {
    const missing = { invoke: () => Promise.reject(new Error('Unknown asset')) };
    const reference = assetReference('d'.repeat(64) + '.png');
    expect(await resolveAssetReference(reference, undefined, missing)).toBe(reference);
  });
});

describe('isAssetReference', () => {
  it('knows its own references from everything else', () => {
    expect(isAssetReference(assetReference('e'.repeat(64) + '.png'))).toBe(true);
    expect(isAssetReference('https://example.test/a.png')).toBe(false);
    expect(isAssetReference(png)).toBe(false);
    expect(isAssetReference('blok-asset:../escape.png')).toBe(false);
  });
});
