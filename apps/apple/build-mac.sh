#!/bin/sh
set -eu

if [ $# -ne 1 ]; then
  echo "usage: apps/apple/build-mac.sh <output directory>" >&2
  exit 64
fi

: "${APPLE_KEY:?}" "${APPLE_KEY_ID:?}" "${APPLE_ISSUER_ID:?}"
mkdir -p "$1"
output="$(cd "$1" && pwd)"
key="$output/notary.p8"
trap 'rm -f "$key"' EXIT
cd "$(dirname "$0")/../.."

xcodebuild archive -project apps/apple/Homeward.xcodeproj -scheme Homeward -configuration Release \
  -destination 'generic/platform=macOS' -archivePath "$output/Homeward.xcarchive" \
  -packageAuthorizationProvider netrc -quiet \
  ARCHS=arm64 CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="${SIGNING_IDENTITY:-Developer ID Application}" \
  DEVELOPMENT_TEAM=QVX44SZ46V PROVISIONING_PROFILE_SPECIFIER='$(DEVELOPER_ID_PROFILE)'

xcodebuild -exportArchive -archivePath "$output/Homeward.xcarchive" \
  -exportPath "$output/export" -exportOptionsPlist apps/apple/MacExport.plist

app="$output/export/Homeward.app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" "$output/submission.zip"

(umask 077 && printf '%s\n' "$APPLE_KEY" > "$key")
xcrun notarytool submit "$output/submission.zip" --wait --timeout 45m --output-format json \
  --key "$key" --key-id "$APPLE_KEY_ID" --issuer "$APPLE_ISSUER_ID" > "$output/notary.json" || true
cat "$output/notary.json"
if [ "$(plutil -extract status raw "$output/notary.json")" != Accepted ]; then
  xcrun notarytool log "$(plutil -extract id raw "$output/notary.json")" \
    --key "$key" --key-id "$APPLE_KEY_ID" --issuer "$APPLE_ISSUER_ID"
  exit 1
fi

xcrun stapler staple "$app"
spctl --assess --type execute "$app"
ditto -c -k --keepParent "$app" "$output/Homeward.zip"
