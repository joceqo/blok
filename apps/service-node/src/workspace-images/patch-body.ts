type ImagePatch = { storageKey?: string; byteSize?: bigint };
type PatchResult = { ok: true; patch: ImagePatch } | { ok: false; reason: string };

const MAX_BYTE_SIZE = 9_223_372_036_854_775_807n;

export function parseWorkspaceImagePatchBody(raw: unknown): PatchResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid_patch_body' };
  }

  const body = raw as Record<string, unknown>;
  const patch: ImagePatch = {};
  if (Object.hasOwn(body, 'storageKey')) {
    const storageKey = typeof body.storageKey === 'string' ? body.storageKey.trim() : '';
    if (!storageKey) return { ok: false, reason: 'invalid_storage_key' };
    patch.storageKey = storageKey;
  }
  if (Object.hasOwn(body, 'byteSize')) {
    const size = body.byteSize;
    const byteSize = typeof size === 'number' && Number.isSafeInteger(size) ? BigInt(size)
      : typeof size === 'string' && /^\d{1,19}$/.test(size) ? BigInt(size) : null;
    if (byteSize === null || byteSize < 0n || byteSize > MAX_BYTE_SIZE) {
      return { ok: false, reason: 'invalid_byte_size' };
    }
    patch.byteSize = byteSize;
  }
  if (patch.storageKey === undefined && patch.byteSize === undefined) {
    return { ok: false, reason: 'empty_patch' };
  }

  return { ok: true, patch };
}
