W=$RUNNER_TEMP/look; mkdir -p $W/Mac.app/Contents/MacOS $W/Phone.app $W/shots
SRC="$(find apps/apple/Homeward -name '*.swift' ! -name HomewardApp.swift) .github/look/LookProbe.swift"
plist() { printf '{"CFBundleIdentifier":"app.homeward.LookProbe","CFBundleName":"LookProbe","CFBundleExecutable":"LookProbe","CFBundlePackageType":"APPL","NSHighResolutionCapable":true,"UIDeviceFamily":[1,2],"UILaunchScreen":{}}' > "$1"; plutil -convert binary1 "$1"; }
plist $W/Mac.app/Contents/Info.plist; plist $W/Phone.app/Info.plist
xcodebuild -resolvePackageDependencies -project apps/apple/Homeward.xcodeproj -scheme Homeward -clonedSourcePackagesDirPath $W/p >/dev/null
F=$(dirname "$(find $W/p/artifacts -path '*macos-*' -name Sparkle.framework | head -1)")
if [ $1 = mac ]; then
xcrun --sdk macosx swiftc -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F "$F" -Xlinker -rpath -Xlinker "$F" $SRC -o $W/Mac.app/Contents/MacOS/LookProbe 2>&1 | grep -A4 error:
[ -x $W/Mac.app/Contents/MacOS/LookProbe ] || exit 1
swiftc .github/look/mouse.swift -o $W/mouse
which bun npm node; command -v bun || { npm i -g bun@1.5.0 >/dev/null 2>&1 || brew install bun >/dev/null; }
bun install --frozen-lockfile >/dev/null 2>&1
HOMEWARD_HOME=$W/home HOMEWARD_TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef HOMEWARD_PORT=8799 HOMEWARD_MODEL=ollama/example bun --no-env-file apps/server/src/main.ts > $W/server.log 2>&1 & S=$!
sleep 5; cat $W/server.log; bun --version
api() { curl -s -X "$1" -H "authorization: Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" -H "content-type: application/json" -H "idempotency-key: $(uuidgen)" "http://127.0.0.1:8799/v1/conversations$2" ${3:+-d "$3"}; }
for t in Shopper Research "Trip planning" Garden; do api POST "" "{\"title\":\"$t\"}" >/dev/null; done
state() { echo "STATE $1 $(api GET "" | python3 -c 'import json,sys; print([(c["title"],c["pinned"]) for c in json.load(sys.stdin)["conversations"]])')"; }
ids() { api GET "" | python3 -c 'import json,sys; d={c["title"]:c["id"] for c in json.load(sys.stdin)["conversations"]}; print(json.dumps({"ids":[d[t] for t in sys.argv[1:]]}))' "$@"; }
sudo defaults write com.apple.universalaccess reduceTransparency -bool false; killall cfprefsd
shot() { screencapture -x -o -l "$(head -1 /tmp/rows)" $W/shots/$1.png; }
screen() { screencapture -x $W/shots/$1.png; }
row() { sed -n "$(($1 + 2))p" /tmp/rows | cut -d' ' -f1,2; }
$W/Mac.app/Contents/MacOS/LookProbe & P=$!
sleep 12; state start; cat /tmp/rows; shot mac-none
$W/mouse right $(row 2); sleep 1; screen mac-menu
read x y <<< "$(row 2)"; $W/mouse click $((x + 30)) $((y + 14)); sleep 2; state after-menu-pin; shot mac-after-menu
api PUT /pinned "$(ids Chief Research Garden)"; state seeded; kill $P; sleep 1
$W/Mac.app/Contents/MacOS/LookProbe & P=$!
sleep 10; cat /tmp/rows; shot mac-pinned
read x y <<< "$(row 3)"; read x2 y2 <<< "$(row 1)"; $W/mouse drag $x $y $x2 $((y2 - 18)); sleep 2; state after-drag; shot mac-dragged
osascript -e 'tell application "System Events" to tell process "LookProbe" to click menu item "Unpin" of menu "Agent" of menu bar item "Agent" of menu bar 1'; sleep 2; state after-menubar-unpin; shot mac-unpinned
kill $P; sleep 1; $W/Mac.app/Contents/MacOS/LookProbe -dark YES & P=$!
sleep 10; shot mac-dark; kill $P; kill $S
else
xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios18.0-simulator $SRC -o $W/Phone.app/LookProbe 2>&1 | grep -A4 error:
[ -x $W/Phone.app/LookProbe ] || exit 1
cp .github/look/PinTest.swift tests/apps/apple/ShareTest/ShareTest.swift
xcodebuild build-for-testing -project tests/apps/apple/ShareTest.xcodeproj -scheme ShareTest -destination "generic/platform=iOS Simulator" -derivedDataPath $W/t -quiet 2>&1 | grep error:
D=$(xcrun simctl create LookPin com.apple.CoreSimulator.SimDeviceType.iPhone-17); xcrun simctl boot $D; xcrun simctl bootstatus $D >/dev/null; xcrun simctl install $D $W/Phone.app
TEST_RUNNER_SHOTS=$W/shots xcodebuild test-without-building -project tests/apps/apple/ShareTest.xcodeproj -scheme ShareTest -destination id=$D -derivedDataPath $W/t 2>&1 | grep -E "error:|passed|failed|PINLOG"
fi
cd $W/shots; for f in *.png; do sips -Z 1300 $f >/dev/null; sips -s format jpeg -s formatOptions 75 $f --out ${f%.png}.jpg >/dev/null; echo "SHOT ${f%.png} $(base64 -i ${f%.png}.jpg | tr -d '\n')"; done
