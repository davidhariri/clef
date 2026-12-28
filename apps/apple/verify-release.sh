#!/bin/sh
set -eu

fail() {
  echo "error: $1" >&2
  exit 1
}

if [ $# -ne 1 ]; then
  echo "usage: apps/apple/verify-release.sh <tag>" >&2
  exit 64
fi

tag="$1"
version="${tag#v}"
cd "$(dirname "$0")/../.."
project=apps/apple/Homeward.xcodeproj/project.pbxproj

git merge-base --is-ancestor "$tag^{commit}" origin/main || fail "$tag is not on main"
[ "$(git cat-file -t "$tag")" = tag ] || fail "$tag has no release notes. Use an annotated tag"
[ -n "$(git tag --list --format='%(contents:body)' "$tag")" ] || fail "$tag has a title but no release notes below it"
if git tag --list --format='%(contents:body)' "$tag" | perl -CS -ne '$found ||= /[\p{Emoji_Presentation}\x{FE0F}]/; END { exit !$found }'; then
  fail "The release notes contain an emoji, which TestFlight refuses"
fi

for manifest in package.json apps/*/package.json; do
  found="$(sed -n 's/^  "version": "\(.*\)",*$/\1/p' "$manifest")"
  [ "$found" = "$version" ] || fail "$manifest has version $found, not $version"
done

case "$version" in
  *-alpha.*) base="${version%%-*}"; shown="${base%.*}.${version##*.}" ;;
  *) shown="$version" ;;
esac
[ "$(grep -cF "\"MARKETING_VERSION[sdk=macosx*]\" = $shown;" "$project")" = 2 ] || fail "The macOS MARKETING_VERSION is not $shown"

build="$(sed -n 's/.*CURRENT_PROJECT_VERSION = \([0-9]*\);.*/\1/p' "$project" | sort -u)"
published="$(git show origin/main:apps/site/appcast.xml 2>/dev/null | sed -n 's:.*<sparkle\:version>\([0-9]*\)</sparkle\:version>.*:\1:p' | sort -n | tail -1)"
[ "$build" -gt "${published:-0}" ] || fail "Build $build is not newer than build $published. Increase CURRENT_PROJECT_VERSION"

echo "$tag is ready: version $shown, build $build"
