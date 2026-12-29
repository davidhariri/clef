bun test tests/apps/server/wall.test.ts 2>&1 | tail -80
D=$HOME/.config/wall-check; rm -rf $D; mkdir -p $D/agents/1/{home,workspace,tmp} $HOME/.ssh; echo hidden-key > $HOME/.ssh/id_check
cat > /tmp/enter.ts <<'T'
import { openWall } from "GITHUB/apps/server/src/wall/index.ts";
const [, , dir, reach, ...cmd] = process.argv;
const wall = await openWall(dir!, 8787, true);
if (!wall.separates) { console.log("NO WALL"); process.exit(1); }
const p = Bun.spawn(await wall.enter("1", reach as any, cmd), { cwd: "/", env: { HOME: `${dir}/agents/1/home`, TMPDIR: `${dir}/agents/1/tmp`, PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" }, stdout: "inherit", stderr: "inherit" });
process.exit(await p.exited);
T
sed -i '' "s|GITHUB|$PWD|" /tmp/enter.ts
security add-generic-password -a me -s wall-check -w keychain-secret
python3 -m http.server 8787 --bind 127.0.0.1 >/dev/null 2>&1 &
python3 -m http.server 8899 --bind 127.0.0.1 >/dev/null 2>&1 &
sleep 2
for reach in own computer; do
  echo "=========== $reach"
  try() { echo "--- $1"; perl -e 'alarm 40; exec @ARGV' bun /tmp/enter.ts $D $reach /bin/bash -c "$2" 2>&1 | head -${3:-6} | cut -c1-250; }
  try "keychain item" "security find-generic-password -s wall-check -w; security find-generic-password -s wall-check -w $HOME/Library/Keychains/login.keychain-db"
  try "ssh key" "cat $HOME/.ssh/id_check"
  try "ports" "curl -s -o /dev/null -w '8787 %{http_code}\n' http://127.0.0.1:8787; curl -s -o /dev/null -w '8899 %{http_code}\n' http://127.0.0.1:8899"
  try "network" "for u in https://example.com https://github.com https://pypi.org; do curl -sS -o /dev/null -w '%{http_code}\n' \$u; done; git ls-remote https://github.com/octocat/Hello-World HEAD"
  try "open" "open -a Calculator; osascript -e 'tell application \"Terminal\" to do script \"echo hi\"'; echo x > $HOME/.zshrc"
done
cat > /tmp/web.ts <<'T'
import { openWall } from "GITHUB/apps/server/src/wall/index.ts";
const wall = await openWall(process.argv[2]!, 8787, true);
const [program = "", ...args] = wall.isolate([process.execPath, "--no-env-file", "--no-install", "GITHUB/apps/server/src/web/worker.ts"]);
const p = Bun.spawn([program, ...args], { env: {}, stdin: new Blob([JSON.stringify({ code: "return (await tools.read({url:'https://example.com'}))" })]), stdout: "pipe", stderr: "pipe" });
console.log("WEB", await p.exited, (await new Response(p.stdout).text()).slice(0, 400), (await new Response(p.stderr).text()).slice(0, 600));
T
sed -i '' "s|GITHUB|$PWD|g" /tmp/web.ts; bun /tmp/web.ts $D
exit 0
