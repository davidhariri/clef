#!/bin/bash
set -u
app=/Applications/Homeward.app
mkdir -p shots
shot() { screencapture -x "/tmp/$1.png"; sips -s format jpeg -s formatOptions 60 -Z 1400 "/tmp/$1.png" --out "shots/$1.jpg" >/dev/null; }
key() {
  osascript -e 'tell application "Homeward" to activate' -e 'delay 1' -e "tell application \"System Events\" to key code $1" 2>&1
}
press() {
  osascript -e "tell application \"System Events\" to tell process \"Homeward\"
set found to entire contents of window 1
repeat with i from 1 to count of found
set e to item i of found
try
if (name of e is \"$1\") or (description of e is \"$1\") or (value of e is \"$1\") then
click e
return \"pressed $1\"
end if
end try
end repeat
return \"no $1\"
end tell" 2>&1
}
look() {
  osascript -e 'tell application "System Events" to tell process "Homeward"
set found to entire contents of window 1
set seen to ""
repeat with i from 1 to count of found
set e to item i of found
try
set seen to seen & (role of e) & " | " & (name of e) & " | " & (value of e) & linefeed
end try
end repeat
return seen
end tell' 2>&1 | grep -v 'missing value | missing value' | cut -c1-200 | head -60
}
api() { curl -s -m 10 -H "Authorization: Bearer $(plutil -extract token raw -o - /tmp/keychain-localServer 2>/dev/null || python3 -c 'import json;print(json.load(open("/tmp/keychain-localServer"))["token"])')" "http://127.0.0.1:$(grep -ho "127.0.0.1:[0-9]*" ~/Library/Logs/Homeward/* | tail -1 | cut -d: -f2)/v1/$1"; echo; }

for memory in 8 24; do
  echo "== $memory GB"
  python3 -c "print($memory*1024**3)" > /tmp/memory
  open "$app" || exit 1; sleep 8
  pgrep -x Homeward || { echo "did not start"; exit 1; }
  shot "$memory-1-place"
  key 36; sleep 12
  shot "$memory-2-model"; look
  api local-models | cut -c1-600
  if [ $memory = 8 ]; then
    osascript -e 'quit app "Homeward"' || true; sleep 2; pkill -x Homeward; pkill -f homeward-server; launchctl bootout "gui/$(id -u)/app.clef.chat.server" 2>&1; rm -rf ~/.config/homeward /tmp/keychain-*; defaults delete app.clef.chat 2>/dev/null; sleep 3
  fi
done
key 36; sleep 12
shot 24-3-download; api local-models | cut -c1-500
key 53; sleep 5
shot 24-4-cancelled; api local-models | cut -c1-300
key 36
for i in $(seq 1 60); do sleep 5; case "$(api local-models)" in *'"installing"'*) ;; *) break;; esac; done
sleep 8; shot 24-5-done; api local-models | cut -c1-400
api conversations | cut -c1-300
id=$(api conversations | python3 -c 'import json,sys;print(json.load(sys.stdin)["conversations"][0]["id"])')
api "conversations/$id/settings"; echo
osascript -e 'tell application "Homeward" to activate' -e 'tell application "System Events" to keystroke "," using command down'; sleep 4
shot 24-6-settings; press Providers; sleep 5; shot 24-7-providers; look
cat ~/Library/Logs/Homeward/* | tail -30
