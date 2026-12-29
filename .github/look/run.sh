W=$RUNNER_TEMP/look; mkdir -p $W/Mac.app/Contents/MacOS $W/Phone.app $W/shots
. .github/look/screens
if [ "$1" = mac ]; then PHONE=; PAD=; else MAC=; fi
if [ "$1" = mini ]; then PHONE="activity activity-usage"; fi
if [ "$1" = pad ]; then PHONE=; PAD="agent settings activity"; fi
if [ "$1" = before ]; then git fetch -q --depth 1 origin 96599cef5ce67d29d04c55285f0d1db0ca8efb59; rm -r apps/apple/Homeward; git checkout -q FETCH_HEAD -- apps/apple; MAC="settings:0 settings:1 settings:2 settings:5 activity activity-call activity-usage"; PHONE=; PAD=; FLAGS="-D BEFORE"; fi
defaults write com.apple.universalaccess reduceTransparency -bool false; killall cfprefsd
python3 .github/look/server.py 8799 & 
python3 - <<'P'
p='apps/apple/Homeward/KeychainItem.swift';s=open(p).read()
s=s.replace('        var query = key\n','        let file = URL(filePath: NSTemporaryDirectory() + "keychain-\\(rawValue)")\n        if true { return (try? Data(contentsOf: file)).map { ($0, false) } }\n        var query = key\n')
s=s.replace('        var values: [String: Any] = [\n            kSecValueData','        if true { return try data.write(to: URL(filePath: NSTemporaryDirectory() + "keychain-\\(rawValue)")) }\n        var values: [String: Any] = [\n            kSecValueData');open(p,'w').write(s)
P
SRC="$(find apps/apple/Homeward -name '*.swift' ! -name HomewardApp.swift) .github/look/LookProbe.swift"
plist() { printf '{"CFBundleIdentifier":"app.homeward.LookProbe","CFBundleName":"LookProbe","CFBundleExecutable":"LookProbe","CFBundlePackageType":"APPL","NSAccentColorName":"AccentColor","NSHighResolutionCapable":true,"NSAppTransportSecurity":{"NSAllowsArbitraryLoads":true},"UIDeviceFamily":[1,2],"UILaunchScreen":{}}' > "$1"; plutil -convert binary1 "$1"; }
plist $W/Mac.app/Contents/Info.plist; plist $W/Phone.app/Info.plist
if [ -n "$PHONE$PAD" ]; then
  xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios18.0-simulator $SRC -o $W/Phone.app/LookProbe 2>&1 | grep -A6 error: | head -80
  [ -f $W/Phone.app/LookProbe ] || exit 1
fi
if [ -n "$MAC" ]; then
  xcodebuild -resolvePackageDependencies -project apps/apple/Homeward.xcodeproj -scheme Homeward -clonedSourcePackagesDirPath $W/p >/dev/null 2>&1
  F=$(dirname "$(find $W/p/artifacts -path '*macos-*' -name Sparkle.framework | head -1)")
  mkdir -p $W/assets; xcrun actool apps/apple/Homeward/Assets.xcassets --compile $W/assets --platform macosx --minimum-deployment-target 26.0 --accent-color AccentColor --output-partial-info-plist $W/a.plist >/dev/null 2>&1; mkdir -p $W/Mac.app/Contents/Resources; cp -R $W/assets/ $W/Mac.app/Contents/Resources/
  xcrun --sdk macosx swiftc $FLAGS -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F "$F" -Xlinker -rpath -Xlinker "$F" $SRC -o $W/Mac.app/Contents/MacOS/LookProbe 2>&1 | grep -A6 error: | head -80
  [ -f $W/Mac.app/Contents/MacOS/LookProbe ] || exit 1
  for d in NO YES; do for s in $MAC; do
    name=${s%%:*}; tab=${s##*:}; [ "$tab" = "$s" ] && tab=0
    rm -f /tmp/window $TMPDIR/keychain-*
    open -n $W/Mac.app --args -screen $name -tab $tab -dark $d -port 8799 -nerdMode YES -ApplePersistenceIgnoreState YES
    for i in $(seq 20); do [ -f /tmp/window ] && break; sleep 0.5; done; sleep 0.5
    screencapture -x -o -l "$(cat /tmp/window)" $W/shots/mac-$name-$tab-$d.png; cat /tmp/window-list; pkill -x LookProbe; sleep 0.3
  done; done
fi
sim() {
  mkdir -p $W/ios; xcrun actool apps/apple/Homeward/Assets.xcassets --compile $W/Phone.app --platform iphonesimulator --minimum-deployment-target 18.0 --accent-color AccentColor --output-partial-info-plist $W/b.plist >/dev/null 2>&1
  D=$(xcrun simctl create Look$1 $2); xcrun simctl boot $D; xcrun simctl bootstatus $D >/dev/null; xcrun simctl install $D $W/Phone.app
  [ -n "$SIZE" ] && xcrun simctl ui $D content_size $SIZE
  for d in NO YES; do for s in $3; do rm -f /tmp/window
    xcrun simctl launch --terminate-running-process $D app.homeward.LookProbe -screen $s -dark $d -port 8799 -nerdMode YES >/dev/null; for i in $(seq 25); do [ -f /tmp/window ] && break; sleep 1; done; xcrun simctl io $D screenshot $W/shots/$1-$s-$d.png >/dev/null 2>&1
  done; done
  xcrun simctl delete $D
}
[ -n "$PHONE" ] && sim phone com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$PHONE"
[ -n "$PAD" ] && SIZE=accessibility-large sim big com.apple.CoreSimulator.SimDeviceType.iPhone-17 "agent agent-connections settings activity activity-usage"
[ -n "$PAD" ] && sim pad com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M5-12GB "$PAD"
cd $W/shots; ls -la
for f in *.png; do case $f in phone*|pad*|big*) sips -Z 1300 $f >/dev/null;; esac; sips -s format jpeg -s formatOptions 82 $f --out ${f%.png}.jpg >/dev/null; echo "SHOT ${f%.png} $(base64 -i ${f%.png}.jpg | tr -d '\n')"; done
