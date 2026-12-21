import { SEALED_FILE_MARK } from './private-pages';

/**
 * Les fichiers joints à une page privée sont chiffrés sur le serveur : leur adresse porte
 * `#blok-sealed`. Sur ce Mac, l'app les déchiffre avec la clé quand elle les lit (aperçus,
 * téléchargements qui passent par fetch) et quand on clique sur leur lien.
 */
export function mountSealedFiles(open: (sealed: Blob) => Promise<Blob>): () => void {
  const originalFetch = window.fetch;
  const sealedUrl = (raw: string): string | null => raw.endsWith(SEALED_FILE_MARK) ? raw.slice(0, -SEALED_FILE_MARK.length) : null;
  const read = async (url: string, init?: RequestInit): Promise<Blob> => {
    const response = await window.fetch(url, init);
    if (!response.ok) throw new Error('Fichier privé introuvable.');
    return open(await response.blob());
  };
  const fetchSealed: typeof fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = sealedUrl(raw);
    if (!url) return originalFetch.call(window, input, init);
    const response = await originalFetch.call(window, url, init);
    if (!response.ok) return response;
    const plain = await open(await response.blob());
    return new Response(await plain.arrayBuffer(), { status: 200, headers: { 'content-type': plain.type || 'application/octet-stream' } });
  };
  window.fetch = fetchSealed;
  const download = (event: MouseEvent): void => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    const url = anchor ? sealedUrl(anchor.href) : null;
    if (!anchor || !url) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const name = anchor.getAttribute('download') || anchor.textContent?.trim() || 'fichier';
    void read(anchor.href).then((plain) => {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(plain);
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    }).catch(() => undefined);
  };
  // Avant tout autre gestionnaire de clic (dont celui des fichiers distants) : sinon on enregistrerait le chiffré.
  window.addEventListener('click', download, true);
  return () => {
    window.removeEventListener('click', download, true);
    if (window.fetch === fetchSealed) window.fetch = originalFetch;
  };
}
