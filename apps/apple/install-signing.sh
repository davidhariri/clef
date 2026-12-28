#!/bin/sh
set -eu

: "${CI:?Run this only on a build machine that is thrown away}"

keychain="$RUNNER_TEMP/release.keychain-db"
certificate="$RUNNER_TEMP/certificate.p12"
password="$(uuidgen)"
profiles="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
trap 'rm -f "$certificate"' EXIT

printf %s "$CERTIFICATE" | base64 --decode > "$certificate"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$certificate" -P "$CERTIFICATE_PASSWORD" -f pkcs12 -k "$keychain" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" > /dev/null
security list-keychains -d user -s "$keychain" login.keychain-db

mkdir -p "$profiles"
printf %s "$PROFILE" | base64 --decode > "$profiles/app.$PROFILE_EXTENSION"
if [ -n "${EXTENSION_PROFILE:-}" ]; then
  printf %s "$EXTENSION_PROFILE" | base64 --decode > "$profiles/extension.$PROFILE_EXTENSION"
fi
