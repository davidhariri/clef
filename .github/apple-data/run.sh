W=$RUNNER_TEMP/look; mkdir -p $W/shots; export SCREENSHOTS=$W/shots
cp .github/apple-data/Probe.swift apps/apple/Homeward/Probe.swift
python3 - <<'P'
p='apps/apple/Homeward/HomewardApp.swift';s=open(p).read()
s=s.replace('let server = Server()','let server = Server(connection: probeConnection)')
s=s.replace('            RootView(server: server)\n','            ProbeView(server: server)\n')
s=s.replace('        ReplyWatch(server: server).start()\n        Updates.start()\n','')
open(p,'w').write(s)
P
b() { xcodebuild build -project apps/apple/Homeward.xcodeproj -scheme Homeward -configuration Debug -derivedDataPath $W/$1 -packageAuthorizationProvider netrc "${@:2}" > $W/$1.log 2>&1; r=$?; grep -E "(error|warning):" $W/$1.log | grep -v "appintents\|note:" | sort -u | head -40; echo "BUILD $1 $r"; return $r; }
b phone -destination 'generic/platform=iOS Simulator' ARCHS=arm64; P=$?
b mac -destination 'generic/platform=macOS' ARCHS=arm64 CODE_SIGNING_ALLOWED=NO; M=$?
[ $M = 0 ] || tail -20 $W/mac.log
[ $P = 0 ] || tail -20 $W/phone.log
[ $P = 0 ] || exit 1
cp .github/apple-data/ShareTest.swift tests/apps/apple/ShareTest/ShareTest.swift
[ $M = 0 ] && export MAC=$W/mac/Build/Products/Debug/Homeward.app
APP=$W/phone/Build/Products/Debug-iphonesimulator/Homeward.app bun .github/apple-data/check.ts
cd $W/shots; for f in *.png; do sips -Z 1000 -s format jpeg -s formatOptions 75 $f --out ${f%.png}.jpg >/dev/null; echo "SHOT ${f%.png} $(base64 -i ${f%.png}.jpg | tr -d '\n')"; done
