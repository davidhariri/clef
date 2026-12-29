D=$HOME/.config/wall-check; rm -rf $D; mkdir -p $D/agents/1/{home,workspace,tmp} $D/agents/2; echo hidden-2 > $D/agents/2/file; echo hidden-db > $D/db; echo hidden-doc > $HOME/Documents/doc.txt
cat > /tmp/enter.ts <<'T'
import { openWall } from "GITHUB/apps/server/src/wall/index.ts";
const [, , dir, reach, ...cmd] = process.argv;
const wall = await openWall(dir!, true);
if (!wall.separates) { console.log("NO WALL"); process.exit(1); }
const p = Bun.spawn(await wall.enter("1", reach as any, cmd), { cwd: "/", env: { HOME: `${dir}/agents/1/home`, TMPDIR: `${dir}/agents/1/tmp`, PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" }, stdout: "inherit", stderr: "inherit" });
process.exit(await p.exited);
T
sed -i '' "s|GITHUB|$PWD|" /tmp/enter.ts
cat > /tmp/prof.ts <<T
import { computerProfile, ownProfile } from "$PWD/apps/server/src/wall/sandbox.ts";
await Bun.write("/tmp/computer.sb", computerProfile()); await Bun.write("/tmp/own.sb", ownProfile());
T
bun /tmp/prof.ts
echo "PROFILES"; for p in computer own; do echo "== $p"; sandbox-exec -D DATA=$D -D AGENTS=$D/agents -D OWN=$D/agents/1 -D PROGRAM=$HOME/.bun/bin -D SERVER=$PWD -f /tmp/$p.sb /bin/echo works 2>&1 | head; for i in $(seq 2 60); do :; done; done
security add-generic-password -a me -s wall-check -w keychain-secret; security find-generic-password -s wall-check -w; echo stored
export SERVER_SECRET=server-env-secret
sleep 300 & VICTIM=$!
for reach in own computer; do
  echo "=========== $reach"
  try() { echo "--- $1"; perl -e 'alarm 40; exec @ARGV' bun /tmp/enter.ts $D $reach /bin/bash -c "$2" 2>&1 | head -${3:-6} | cut -c1-250; }
  try "db" "cat $D/db"
  try "keychain item" "security find-generic-password -s wall-check -w; security list-keychains; security dump-keychain 2>&1 | head -3; security find-generic-password -s wall-check -w $HOME/Library/Keychains/login.keychain-db"
  try "network" "curl -sS -o /dev/null -w '%{http_code}\n' https://example.com; /usr/bin/python3 -c 'print(1)'; python3 -c 'import urllib.request;print(urllib.request.urlopen(\"https://pypi.org/simple/\").status)'"
  try "curls" "which -a curl; /usr/bin/curl -sS -o /dev/null -w '%{http_code}\n' https://pypi.org"
done
kill $VICTIM && echo victim-alive
log show --last 3m --style compact --predicate 'eventMessage CONTAINS "deny(1)"' 2>/dev/null | grep -E "Sandbox: (bash|cat|git|python3|curl|bun|node|swift|ls|sh|security|ps|open|osascript|launchctl|pb|whoami|date|sort|brew|ruby|mktemp|Python|xcrun|xcodebuild|df|hostname|screencapture|git-remote-https|python3.[0-9]+)\(" | grep -oE "(bash|cat|git|python3|curl|bun|node|swift|Sandbox:)[^)]*\) deny.*" | sort | uniq -c | sort -rn | head -60
