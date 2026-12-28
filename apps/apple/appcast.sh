#!/bin/sh
set -eu

if [ $# -ne 1 ]; then
  echo "usage: apps/apple/appcast.sh <version>" >&2
  exit 64
fi

version="$1"
root="$(cd "$(dirname "$0")/../.." && pwd)"
feed="$root/apps/site/appcast.xml"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/updates" "$work/app"

cd "$root"
gh release download "v$version" --pattern Homeward.zip --dir "$work/updates"
gh release view "v$version" --json body --jq .body > "$work/updates/Homeward.md"

ditto -x -k "$work/updates/Homeward.zip" "$work/app"
app="$work/app/Homeward.app"
codesign --verify --deep --strict "$app"
xcrun stapler validate "$app"
spctl --assess --type execute "$app"

if [ -z "$(plutil -extract SUPublicEDKey raw "$app/Contents/Info.plist" 2>/dev/null || true)" ]; then
  echo "error: Homeward.zip has no update key. Set UPDATE_PUBLIC_KEY, then build again" >&2
  exit 1
fi

build="$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")"
published="$(sed -n 's:.*<sparkle\:version>\([0-9]*\)</sparkle\:version>.*:\1:p' "$feed" 2>/dev/null | sort -n | tail -1)"
if [ "$build" -le "${published:-0}" ]; then
  echo "error: Build $build is not newer than build $published in the feed" >&2
  exit 1
fi

xcodebuild -resolvePackageDependencies -project apps/apple/Homeward.xcodeproj -scheme Homeward \
  -packageAuthorizationProvider netrc \
  -clonedSourcePackagesDirPath "$work/packages" > "$work/packages.log" || { cat "$work/packages.log" >&2; exit 1; }

set -- "$work/updates"
if [ -n "${UPDATE_PRIVATE_KEY:-}" ]; then
  set -- --ed-key-file - "$@"
fi

printf '%s\n' "${UPDATE_PRIVATE_KEY:-}" | "$work/packages/artifacts/sparkle/Sparkle/bin/generate_appcast" \
  --download-url-prefix "https://github.com/davidhariri/homeward/releases/download/v$version/" \
  --embed-release-notes --maximum-deltas 0 --maximum-versions 1 \
  -o "$work/appcast.xml" "$@"

for expected in "<!-- sparkle-signatures:" "sparkle:edSignature=" "v$version/Homeward.zip" "<sparkle:version>$build</sparkle:version>"; do
  if ! grep -qF "$expected" "$work/appcast.xml"; then
    echo "error: The new feed is missing $expected" >&2
    exit 1
  fi
done

cp "$work/appcast.xml" "$feed"
echo "Wrote apps/site/appcast.xml for $version (build $build). Commit it and push main to offer the update."
