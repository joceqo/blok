#!/bin/zsh
# Signe « Blok Apercu » avec son profil Developer ID, pour que le trousseau
# protégé (pages privées, niveau 2) lui soit ouvert.
#
# Usage : scripts/sign-preview.sh <Blok Apercu.app> <profil.provisionprofile>
# Sans le profil intégré, macOS refuse de lancer une app qui déclare
# keychain-access-groups.
set -euo pipefail
APP=${1:?app}
PROFILE=${2:?provisionprofile}
IDENTITY="Developer ID Application: Queau Jocelin (VS3FLTY94C)"
DIR=${0:A:h}
ENTITLEMENTS="$DIR/../src-tauri/entitlements.preview.plist"

security cms -D -i "$PROFILE" | plutil -extract Entitlements.com\\.apple\\.application-identifier raw -o - - | grep -qx 'VS3FLTY94C.dev.notiooon.blok.preview' \
  || { echo "Ce profil n'est pas celui de dev.notiooon.blok.preview" >&2; exit 1; }
cp "$PROFILE" "$APP/Contents/embedded.provisionprofile"
node "$DIR/sign-bundled-runtime.mjs" "$APP" "$IDENTITY" "$ENTITLEMENTS"
codesign --force --timestamp --options runtime --entitlements "$ENTITLEMENTS" --sign "$IDENTITY" "$APP"
codesign --verify --deep --strict "$APP"
echo "Signée : $APP"
