set -x
W=$RUNNER_TEMP/look; mkdir -p $W/Mac.app/Contents/MacOS $W/Phone.app $W/shots
SRC="$(find apps/apple/Homeward -name '*.swift' ! -name HomewardApp.swift) .github/look/LookProbe.swift"
plist() { printf '{"CFBundleIdentifier":"app.homeward.LookProbe","CFBundleName":"LookProbe","CFBundleExecutable":"LookProbe","CFBundlePackageType":"APPL","NSHighResolutionCapable":true,"UIDeviceFamily":[1,2],"UILaunchScreen":{}}' > "$1"; plutil -convert binary1 "$1"; }
plist $W/Mac.app/Contents/Info.plist; plist $W/Phone.app/Info.plist
xcodebuild -resolvePackageDependencies -project apps/apple/Homeward.xcodeproj -scheme Homeward -clonedSourcePackagesDirPath $W/p >/dev/null
F=$(dirname "$(find $W/p/artifacts -path '*macos-*' -name Sparkle.framework | head -1)")
xcrun --sdk macosx swiftc -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F "$F" -Xlinker -rpath -Xlinker "$F" $SRC -o $W/Mac.app/Contents/MacOS/LookProbe 2>&1 | grep error:
for d in NO YES; do
  rm -f /tmp/window; $W/Mac.app/Contents/MacOS/LookProbe -dark $d & p=$!
  for i in $(seq 20); do [ -f /tmp/window ] && break; sleep 1; done; sleep 1
  screencapture -x -o -l "$(cat /tmp/window)" $W/shots/mac-$d.png; kill $p
done
xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios18.0-simulator $SRC -o $W/Phone.app/LookProbe 2>&1 | grep error:
D=$(xcrun simctl create LookProbe com.apple.CoreSimulator.SimDeviceType.iPhone-17); xcrun simctl boot $D; xcrun simctl bootstatus $D >/dev/null; xcrun simctl install $D $W/Phone.app
for d in NO YES; do xcrun simctl launch --terminate-running-process $D app.homeward.LookProbe -dark $d; sleep 7; xcrun simctl io $D screenshot $W/shots/phone-$d.png; done
xcrun simctl delete $D
set +x
cd $W/shots; for f in *.png; do sips -g pixelWidth -g pixelHeight $f; [ "${f%%-*}" = phone ] && sips -Z 1400 $f >/dev/null; sips -s format jpeg -s formatOptions 80 $f --out ${f%.png}.jpg >/dev/null; echo "SHOT ${f%.png} $(base64 -i ${f%.png}.jpg | tr -d '\n')"; done
