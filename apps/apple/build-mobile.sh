#!/bin/sh
set -eu

if [ $# -ne 1 ]; then
  echo "usage: apps/apple/build-mobile.sh <output directory>" >&2
  exit 64
fi

mkdir -p "$1"
output="$(cd "$1" && pwd)"
cd "$(dirname "$0")/../.."

xcodebuild archive -project apps/apple/Clef.xcodeproj -scheme Clef -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$output/Homeward.xcarchive" \
  -packageAuthorizationProvider netrc -quiet \
  CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="${SIGNING_IDENTITY:-Apple Distribution}" \
  DEVELOPMENT_TEAM=QVX44SZ46V 'PROVISIONING_PROFILE_SPECIFIER=Homeward App Store $(TARGET_NAME)'

xcodebuild -exportArchive -archivePath "$output/Homeward.xcarchive" \
  -exportPath "$output/export" -exportOptionsPlist apps/apple/MobileExport.plist

mv "$output/export/"*.ipa "$output/Homeward.ipa"
mkdir "$output/app"
ditto -x -k "$output/Homeward.ipa" "$output/app"
app="$(echo "$output"/app/Payload/*.app)"
codesign --verify --deep --strict "$app"

codesign -d --entitlements - --xml "$app" > "$output/entitlements.plist" 2>/dev/null
if [ "$(plutil -extract aps-environment raw "$output/entitlements.plist")" != production ]; then
  echo "error: The app is not signed for production notifications" >&2
  exit 1
fi
