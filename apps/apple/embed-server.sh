#!/bin/sh
set -eu

[ "$PLATFORM_NAME" = macosx ] || exit 0

root="$SRCROOT/../.."
engine="$root/node_modules/@oven/bun-darwin-aarch64/bin"
helpers="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH/Helpers"
server="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/server"
agents="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH/Library/LaunchAgents"

if [ ! -x "$engine/bun" ]; then
  echo "error: Run bun install in the repository, then build again"
  exit 1
fi

mkdir -p "$helpers" "$agents" "$server"
rm -f "$server"/*

cd "$root"
PATH="$engine:$PATH" "$engine/bun" run pack "$server"
sed "s/BUNDLE_IDENTIFIER/$PRODUCT_BUNDLE_IDENTIFIER/" "$SRCROOT/ServerAgent.plist" > "$agents/$PRODUCT_BUNDLE_IDENTIFIER.server.plist"
cp -f "$engine/bun" "$helpers/homeward-server"

if [ "${CODE_SIGNING_ALLOWED:-NO}" = YES ]; then
  codesign --force --options runtime --timestamp=none --identifier "$PRODUCT_BUNDLE_IDENTIFIER.server" \
    --entitlements "$SRCROOT/ServerEngine.entitlements" --sign "${EXPANDED_CODE_SIGN_IDENTITY:--}" "$helpers/homeward-server"
fi
