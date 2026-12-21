/**
 * The pictures of the open page, as data URLs the model can be handed.
 *
 * A page whose meaning lives in two screenshots reads as two captions when
 * only its text is sent: the model answers, honestly, that it cannot see them.
 * These are read from the rendered document, so what is handed over is what
 * the reader is looking at.
 */
const MAX_IMAGES = 6;
/** Per image, and for the batch: a prompt is not a place to ship a gallery. */
const MAX_BYTES = 4_000_000;
const MAX_TOTAL_BYTES = 12_000_000;

/**
 * An image block, and nothing else. Asking the document for every `<img>`
 * swept in the shell's own furniture — a cover, a bookmark card's preview, a
 * gallery tile — and handed them over as if the reader had placed them on the
 * page. What the reader put there is a block whose tool is `image`.
 */
const PICTURES = '[data-blok-element][data-blok-tool="image"] [data-blok-element-content] img';

const readable = (image: HTMLImageElement): boolean =>
  !!image.currentSrc && image.naturalWidth > 32 && image.naturalHeight > 32;

async function dataUrl(source: string, signal: AbortSignal): Promise<string | undefined> {
  if (source.startsWith('data:')) return source.length > MAX_BYTES ? undefined : source;
  const response = await fetch(source, { signal, credentials: 'include' });
  if (!response.ok) return undefined;
  const blob = await response.blob();
  if (!blob.type.startsWith('image/') || blob.size > MAX_BYTES) return undefined;
  return await new Promise<string | undefined>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(blob);
  });
}

export function pageImageReader(document: () => Element | null) {
  return async (signal: AbortSignal): Promise<string[]> => {
    const found = [...(document()?.querySelectorAll<HTMLImageElement>(PICTURES) ?? [])]
      .filter(readable).slice(0, MAX_IMAGES);
    const images: string[] = [];
    let total = 0;
    for (const image of found) {
      signal.throwIfAborted();
      // One unreadable picture is not a reason to hand over none of them.
      const url = await dataUrl(image.currentSrc, signal).catch(() => undefined);
      if (url === undefined) continue;
      total += url.length;
      if (total > MAX_TOTAL_BYTES) break;
      images.push(url);
    }
    return images;
  };
}
