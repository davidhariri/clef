set -u
S="$RUNNER_TEMP/shots"; F="$RUNNER_TEMP/probe"; A="$F/ExaProbe.app"; mkdir -p "$S" "$A" "$RUNNER_TEMP/home"
T=$(openssl rand -hex 24)
HOMEWARD_HOME="$RUNNER_TEMP/home" HOMEWARD_PORT=18787 HOMEWARD_TOKEN=$T HOMEWARD_PROVIDER_KEY=$(openssl rand -hex 32) HOMEWARD_MODEL=ollama/example bun --no-env-file apps/server/src/main.ts &
D=$(xcrun simctl create ExaProbe com.apple.CoreSimulator.SimDeviceType.iPhone-17)
xcrun simctl boot "$D"
cat > "$A/Info.plist" <<P
{"CFBundleIdentifier":"app.homeward.ExaProbe","CFBundleName":"Homeward","CFBundleExecutable":"ExaProbe","CFBundlePackageType":"APPL","UIDeviceFamily":[1],"UILaunchScreen":{},"NSAppTransportSecurity":{"NSAllowsLocalNetworking":true}}
P
plutil -convert binary1 "$A/Info.plist"
date
find apps/apple/Homeward -name '*.swift' ! -name HomewardApp.swift -print0 | xargs -0 xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -module-cache-path "$F/modules" -target arm64-apple-ios18.0-simulator .github/exa-check/Probe.swift -o "$A/ExaProbe" 2>&1 | grep -E 'error|SearchAccount' 
date
xcrun simctl bootstatus "$D" > /dev/null
curl -s -X PATCH -H "authorization: Bearer $T" -H 'content-type: application/json' -d '{"internet":true}' http://127.0.0.1:18787/v1/permissions; echo
xcrun simctl install "$D" "$A" && xcrun simctl launch "$D" app.homeward.ExaProbe "{\"server\":\"http://127.0.0.1:18787\",\"token\":\"$T\"}"
shot(){ xcrun simctl io "$D" screenshot "$S/$1.png" > /dev/null 2>&1; echo "== $1 $(date)"; axe describe-ui --udid "$D" 2>/dev/null | grep -E '"AXLabel"' | sort -u | cut -c1-160 | head -40; }
wait_for(){ for _ in $(seq 40); do axe describe-ui --udid "$D" 2>/dev/null | grep -q "$1" && return 0; sleep 3; done; echo "MISSING $1"; return 1; }
wait_for 'Gemini'; sleep 3; shot 1-top
axe swipe --udid "$D" --start-x 200 --start-y 700 --end-x 200 --end-y 150; sleep 2
axe swipe --udid "$D" --start-x 200 --start-y 700 --end-x 200 --end-y 150; sleep 3
wait_for 'Sign in to Exa'; shot 2-section
axe tap --udid "$D" --label 'Sign in to Exa'; sleep 8; shot 3-prompt
axe tap --udid "$D" --label 'Continue' || axe tap --udid "$D" -x 270 -y 480; sleep 20; shot 4-exa
curl -s -H "authorization: Bearer $T" http://127.0.0.1:18787/v1/connections; echo
axe tap --udid "$D" --label 'Cancel' || axe tap --udid "$D" --label 'Close'; sleep 5; shot 5-back
cd "$S" && for f in *.png; do sips -s format jpeg -s formatOptions 50 -Z 900 "$f" --out "${f%.png}.jpg" > /dev/null; echo "SHOT ${f%.png} $(base64 -i "${f%.png}.jpg" | tr -d '\n')"; done
