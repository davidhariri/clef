set -u
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
stamp() { echo "$(date +%T) $*"; }
root=$PWD; work=$RUNNER_TEMP/look; mkdir -p $work
bun .github/look/serve.ts > $work/serve.log 2>&1 &
for i in $(seq 60); do grep -q READY $work/serve.log && break; sleep 1; done; cat $work/serve.log
cp -R apps/apple/Homeward $work/sources
sed -i '' 's|^        false$|        url.scheme?.lowercased() == "http"|' $work/sources/Connection.swift
sed -i '' 's|address: connection.server, invited|address: URL(string: "https://sams-mac.tail1234.ts.net")!, invited|' $work/sources/Mobile/InvitationView.swift
rm $work/sources/HomewardApp.swift
show() { sips -s format jpeg -s formatOptions 62 -Z ${3:-1100} "$2" --out $work/$1.jpg > /dev/null; echo "PICTURE $1 $(base64 -i $work/$1.jpg | tr -d '\n')"; }

if [ "$1" = ios ]; then
LOOKS="light:rail light:chat light:mention light:unshared light:share light:shared light:member light:settings light:people light:person light:devices light:invite light:adddevice light:join light:signin light:connect light:membersettings dark:chat dark:shared dark:join"
app=build/Build/Products/Debug-iphonesimulator/Homeward.app
if [ -d $app ]; then
  probe=$work/Look.app; mkdir -p $probe
  cp $app/Assets.car $probe/
  cat > $probe/Info.plist <<P
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.homeward.look</string><key>CFBundleName</key><string>Look</string><key>CFBundleExecutable</key><string>Look</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1</string><key>CFBundleVersion</key><string>1</string><key>MinimumOSVersion</key><string>18.0</string><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer></array><key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>
P
  stamp compile
  within 600 xcrun --sdk iphonesimulator swiftc -Onone -j 3 -parse-as-library -swift-version 6 -target arm64-apple-ios18.0-simulator $(find $work/sources -name '*.swift') .github/look/Look.swift -o $probe/Look 2>&1 | grep -A4 error: | head -60
  stamp compiled; ls $probe
  codesign --force --sign - $probe
  device=$(xcrun simctl list devices available | grep -m1 "iPhone 17 (" | grep -oE '[0-9A-F-]{36}')
  within 60 xcrun simctl boot $device; within 300 xcrun simctl bootstatus $device | tail -1; sleep 20; stamp booted
  within 120 xcrun simctl install $device $probe
  start() { within 60 xcrun simctl shutdown $device; within 60 xcrun simctl boot $device; within 240 xcrun simctl bootstatus $device | tail -1; sleep 15; within 120 xcrun simctl install $device $probe; stamp started; }
  take() {
    within 30 xcrun simctl ui $device appearance $1
    SIMCTL_CHILD_LOOK=$2 within 40 xcrun simctl launch --terminate-running-process $device app.homeward.look > /dev/null 2>&1
    sleep ${3:-7}
    within 40 xcrun simctl io $device screenshot $work/$1-$2.png > /dev/null 2>&1
    [ -s $work/$1-$2.png ]
  }
  for look in $LOOKS; do
    mode=${look%%:*}; name=${look##*:}
    take $mode $name || { stamp retry $name; start; take $mode $name 12; } || continue
    show ios-$mode-$name $work/$mode-$name.png 900
  done
fi

exit 0
fi

mac=$work/LookMac.app/Contents; mkdir -p $mac/MacOS $mac/Resources
cat > $mac/Info.plist <<P
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.homeward.lookmac</string><key>CFBundleName</key><string>Homeward</string><key>CFBundleExecutable</key><string>Look</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1</string><key>CFBundleVersion</key><string>1</string><key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>
P
xcrun actool apps/apple/Homeward/Assets.xcassets --compile $mac/Resources --platform macosx --minimum-deployment-target 26.0 --accent-color AccentColor --output-partial-info-plist $work/partial.plist > /dev/null 2>&1
/usr/libexec/PlistBuddy -c "Add NSAccentColorName string AccentColor" $mac/Info.plist
frameworks=$(dirname "$(find build/SourcePackages/artifacts -path '*macos-*' -name Sparkle.framework | head -1)")
stamp compile
within 600 xcrun --sdk macosx swiftc -Onone -j 3 -parse-as-library -swift-version 6 -target arm64-apple-macos26.0 -F "$frameworks" -Xlinker -rpath -Xlinker "$frameworks" $(find $work/sources -name '*.swift') .github/look/Look.swift -o $mac/MacOS/Look 2>&1 | grep -A4 error: | head -60
stamp compiled; ls $mac/MacOS
within 60 codesign --force --sign - $work/LookMac.app
defaults write com.apple.universalaccess reduceTransparency -bool false; killall cfprefsd; stamp start
LOOK=flow within 90 $mac/MacOS/Look 2>&1 | grep FLOW
for name in window mention unshared share shared member people person join adddevice; do
  LOOK=$name $mac/MacOS/Look > $work/mac-$name.log 2>&1 & pid=$!
  sleep 8
  within 30 screencapture -x $work/mac-$name.png
  grep -E "FAILED|Fatal" $work/mac-$name.log
  show mac-$name $work/mac-$name.png 1300
  kill -9 $pid; stamp $name
done
exit 0
