/**
 * Architectural enforcement: a protected resource the desktop app declares in
 * Info.plist must also be claimed in entitlements.plist.
 *
 * The macOS app ships signed with the hardened runtime. Under it, a usage
 * description alone buys nothing: TCC refuses the request AND refuses to even
 * prompt ("Policy disallows prompt ... requires entitlement
 * com.apple.security.device.audio-input but it is missing"), so the user sees a
 * permission they already granted in System Settings have no effect. That is
 * exactly how transcription broke once the bundle moved to Developer ID +
 * hardened runtime: Info.plist asked for the microphone, entitlements.plist did
 * not, and every recording ended on "Autorisez le microphone pour Blok".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');
const INFO_PLIST = resolve(ROOT, 'desktop/src-tauri/Info.plist');
const ENTITLEMENTS = resolve(ROOT, 'desktop/src-tauri/entitlements.plist');

/** Hardened-runtime resource-access entitlements, by the usage key that implies them. */
const REQUIRED_BY_USAGE_KEY: Record<string, string> = {
  NSMicrophoneUsageDescription: 'com.apple.security.device.audio-input',
  NSCameraUsageDescription: 'com.apple.security.device.camera',
  NSLocationUsageDescription: 'com.apple.security.personal-information.location',
  NSLocationWhenInUseUsageDescription: 'com.apple.security.personal-information.location',
  NSContactsUsageDescription: 'com.apple.security.personal-information.addressbook',
  NSCalendarsUsageDescription: 'com.apple.security.personal-information.calendars',
  NSPhotoLibraryUsageDescription: 'com.apple.security.personal-information.photos-library',
  NSAppleEventsUsageDescription: 'com.apple.security.automation.apple-events',
};

/** Keys declared in a plist, comments and values left out. */
function keysOf(path: string): Set<string> {
  const source = readFileSync(path, 'utf-8').replace(/<!--[\s\S]*?-->/g, '');
  return new Set([...source.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1].trim()));
}

describe('macOS hardened runtime entitlements', () => {
  it('claims every protected resource Info.plist asks the user for', () => {
    const declared = keysOf(INFO_PLIST);
    const claimed = keysOf(ENTITLEMENTS);

    const missing = Object.entries(REQUIRED_BY_USAGE_KEY)
      .filter(([usageKey, entitlement]) => declared.has(usageKey) && !claimed.has(entitlement))
      .map(([usageKey, entitlement]) => `${usageKey} needs ${entitlement}`);

    expect(missing).toEqual([]);
  });

  it('asks for the microphone, which is what the transcription tool records with', () => {
    expect(keysOf(INFO_PLIST).has('NSMicrophoneUsageDescription')).toBe(true);
    expect(keysOf(ENTITLEMENTS).has('com.apple.security.device.audio-input')).toBe(true);
  });
});
