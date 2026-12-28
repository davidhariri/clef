set -u
S="$RUNNER_TEMP/shots"; F="$RUNNER_TEMP/probe"; mkdir -p "$S" "$F"
C='{"server":"http://127.0.0.1:18787","token":"fixture"}'
serve(){ [ -n "${P:-}" ] && kill "$P"; sleep 1; BUSY="${1:-}" bun .github/fade-check/server.ts & P=$!; sleep 1; }
find apps/apple/Homeward -name '*.swift' ! -name HomewardApp.swift > "$F/sources"; echo .github/fade-check/Probe.swift >> "$F/sources"
plist(){ echo '{"CFBundleIdentifier":"app.homeward.FadeProbe","CFBundleName":"Homeward","CFBundleExecutable":"FadeProbe","CFBundlePackageType":"APPL",'"$1"'"NSAppTransportSecurity":{"NSAllowsLocalNetworking":true}}' > "$2"; plutil -convert binary1 "$2"; }
serve
curl -s http://127.0.0.1:18787/v1/conversations | cut -c1-300; echo
if [ "$DEVICE" = Mac ]; then
  xcodebuild -resolvePackageDependencies -project apps/apple/Homeward.xcodeproj -scheme Homeward -clonedSourcePackagesDirPath "$F/packages" > /dev/null 2>&1
  W="$(dirname "$(find "$F/packages/artifacts" -path '*macos-*' -name Sparkle.framework | head -1)")"
  A="$F/FadeProbe.app/Contents"; mkdir -p "$A/MacOS"; plist '' "$A/Info.plist"
  xargs xcrun --sdk macosx swiftc -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F "$W" -Xlinker -rpath -Xlinker "$W" -o "$A/MacOS/FadeProbe" < "$F/sources" 2>&1 | grep -A3 error:
  grep -v Probe.swift "$F/sources" > "$F/mention"; echo tests/apps/apple/AgentMentionProbe.swift >> "$F/mention"
  xargs xcrun --sdk macosx swiftc -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F "$W" -Xlinker -rpath -Xlinker "$W" -o "$F/mention-probe" < "$F/mention" 2>&1 | grep -A3 error:
  "$F/mention-probe" 2>&1 | tail -5
  defaults write com.apple.universalaccess reduceTransparency -bool false; sudo defaults write com.apple.universalaccess reduceTransparency -bool false
  defaults write com.apple.Accessibility EnhancedBackgroundContrastEnabled -bool false
  killall cfprefsd Dock SystemUIServer; sleep 5; defaults read com.apple.universalaccess reduceTransparency
  xargs xcrun --sdk macosx swiftc -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F "$W" -Xlinker -rpath -Xlinker "$W" -o "$A/MacOS/FadeProbe" < "$F/sources" 2>&1 | grep -A3 error:
  for m in light dark busy; do
    [ $m = busy ] && serve 1
    osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $([ $m = dark ] && echo true || echo false)"
    "$A/MacOS/FadeProbe" 2> "$F/err" > /dev/null & M=$!; sleep 12
    osascript -e 'tell application "System Events" to set frontmost of (first process whose unix id is '$M') to true'; sleep 3
    screencapture -x "$S/mac-$m.png"; grep REDUCE "$F/err"; kill $M
  done
else
  A="$F/FadeProbe.app"; mkdir -p "$A"; plist '"UIDeviceFamily":[1,2],"UILaunchScreen":{},"UISupportedInterfaceOrientations":["UIInterfaceOrientationPortrait","UIInterfaceOrientationLandscapeLeft"],' "$A/Info.plist"
  xargs xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios18.0-simulator -o "$A/FadeProbe" < "$F/sources" 2>&1 | grep -A3 error:
  T=$(xcrun simctl list devicetypes | grep -oE "com.apple.CoreSimulator.SimDeviceType.$DEVICE[^)]*" | head -1); echo "TYPE $T"
  D=$(xcrun simctl create FadeProbe "$T"); xcrun simctl boot "$D"; xcrun simctl bootstatus "$D" > /dev/null; sleep 60
  xcrun simctl status_bar "$D" override --time 9:41
  xcrun simctl install "$D" "$A"
  go(){ xcrun simctl launch --terminate-running-process "$D" app.homeward.FadeProbe; sleep "${1:-12}"; }
  shot(){ xcrun simctl io "$D" screenshot "$S/$DEVICE-$1.png" > /dev/null 2>&1; }
  xcrun simctl ui "$D" appearance light; go 40; shot light
  axe swipe --udid "$D" --start-x 200 --start-y 400 --end-x 200 --end-y 560 --duration 0.6; sleep 2; shot scrolled
  xcrun simctl ui "$D" appearance dark; go; shot dark
  xcrun simctl ui "$D" appearance light; serve 1; go; shot busy
  serve; go
  axe describe-ui --udid "$D" > /dev/null 2>&1; sleep 3
  case $DEVICE in iPhone*) X=120 Y=806;; *) X=400 Y=1125;; esac; axe tap --udid "$D" -x $X -y $Y --post-delay 3; axe type "Ask @Gar" --udid "$D"; sleep 2; shot picker
  axe tap --udid "$D" --label "Garden, 2" --post-delay 2 || axe describe-ui --udid "$D" | grep AXLabel | sort -u
  shot mention
  xcrun simctl delete "$D"
fi
kill "$P"
cd "$S" && for f in *.png; do sips -s format jpeg -s formatOptions 60 -Z 1300 "$f" --out "${f%.png}.jpg" > /dev/null; echo "SHOT ${f%.png} $(base64 -i "${f%.png}.jpg" | tr -d '\n')"; done
