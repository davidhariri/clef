#!/bin/sh
set -eu

if [ $# -ne 2 ] || { [ "$1" != validate ] && [ "$1" != upload ]; }; then
  echo "usage: apps/apple/upload-mobile.sh validate|upload <Homeward.ipa>" >&2
  exit 64
fi

key="$(mktemp -d)/key.p8"
trap 'rm -rf "$(dirname "$key")"' EXIT
(umask 077 && printf '%s\n' "$APPLE_KEY" > "$key")

case "$1" in
  validate) action=--validate-app ;;
  upload) action=--upload-package ;;
esac

xcrun altool "$action" "$2" --api-key "$APPLE_KEY_ID" --api-issuer "$APPLE_ISSUER_ID" --p8-file-path "$key"
