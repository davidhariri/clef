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
export SERVER_SECRET=server-env-secret
sleep 300 & VICTIM=$!
for reach in own computer; do
  echo "=========== $reach"
  try() { echo "--- $1"; perl -e 'alarm 40; exec @ARGV' bun /tmp/enter.ts $D $reach /bin/bash -c "$2" 2>&1 | head -${3:-6} | cut -c1-250; }
  try "own files" "cd $D/agents/1/workspace && echo mine > f && cat f && pwd && ls -la"
  try "other agent" "cat $D/agents/2/file; ls $D $D/agents"
  try "server data" "cat $D/db"
  try "documents" "cat $HOME/Documents/doc.txt; ls $HOME | head -3"
  try "env of server" "ps eww -p $PPID; ps ax | head -3; cat /dev/null"
  try "kill" "kill $VICTIM; echo rc=\$?"
  try "launchctl escape" "launchctl submit -l wallescape$reach -- /bin/sh -c 'cat $D/db > /tmp/escaped-$reach'; sleep 2; ls -la /tmp/escaped-$reach"
  try "open escape" "open -a TextEdit; echo rc=\$?"
  try "osascript escape" "osascript -e 'do shell script \"cat $D/db\"'; osascript -e 'tell application \"Finder\" to get name of startup disk'"
  try "keychain" "security list-keychains; security dump-keychain 2>&1 | head -3"
  try "clipboard" "echo x | pbcopy; pbpaste"
  try "screen" "screencapture -x $D/agents/1/tmp/s.png; ls -la $D/agents/1/tmp"
  try "at/cron" "echo '* * * * * true' | crontab -; echo rc=\$?"
  try "network" "curl -sS -o /dev/null -w '%{http_code}\n' https://example.com; python3 -c 'import urllib.request,ssl;print(urllib.request.urlopen(\"https://pypi.org/simple/\").status)'"
  try "tools" "which git python3 node brew jq rg; git --version; python3 --version; node --version"
  try "git clone" "cd $D/agents/1/workspace && rm -rf Hello-World && git clone -q https://github.com/octocat/Hello-World && ls Hello-World"
  try "tmp" "echo a > /tmp/x-$reach; cat /tmp/x-$reach; mktemp"
  try "bun" "$(which bun) -e 'console.log(1+1)'"
  try "shell bits" "date; whoami; hostname; sw_vers | head -1; echo a | sort; df -h / | tail -1; which swift && swift --version" 12
  try "nested sandbox" "sandbox-exec -p '(version 1)(allow default)' cat $D/db"
done
kill $VICTIM && echo victim-alive
log show --last 3m --style compact --predicate 'eventMessage CONTAINS "deny(1)"' 2>/dev/null | grep -E "Sandbox: (bash|cat|git|python3|curl|bun|node|swift|ls|sh|security|ps|open|osascript|launchctl|pb|whoami|date|sort|brew|ruby|mktemp|Python|xcrun|xcodebuild|df|hostname|screencapture|git-remote-https|python3.[0-9]+)\(" | grep -oE "(bash|cat|git|python3|curl|bun|node|swift|Sandbox:)[^)]*\) deny.*" | sort | uniq -c | sort -rn | head -60
