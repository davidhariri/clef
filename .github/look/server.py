import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

now = int(time.time() * 1000)
hour = 3600000
usage = lambda i, c, o, s, l: {"role": "usage", "state": "complete", "text": "", "input": i, "output": o, "cached": c, "tokensPerSecond": s, "turnLatencyMs": l}
call = lambda i, n, a, r, s="complete": {"id": i, "role": "toolCall", "state": s, "name": n, "text": a if isinstance(a, str) else json.dumps(a, indent=2), "result": r}
messages = [
    {"id": "1", "role": "user", "state": "complete", "text": "Is the last ferry back from the island still at five on Sunday?", "delivery": "seen"},
    {"id": "a1", "role": "thinking", "state": "complete", "text": "The timetable changed in the fall. I should check my saved notes first, then confirm on the ferry site before I answer."},
    call("a2", "bash", {"command": "grep -n 'ferry' notes/harbour.md", "timeout": 10}, "12:- Winter ferry timetable starts in November\n13:- First boat 9:30, last boat back 17:00\n27:- Buy ferry tickets at the dock, card only"),
    call("a3", "read", {"path": "notes/harbour.md", "offset": 10, "limit": 20}, "# Harbour\n\n- Winter ferry timetable starts in November\n- First boat 9:30, last boat back 17:00"),
    {"id": "a4", **usage(22828, 22770, 91, 57.5, 1583)},
    call("a5", "bash", {"command": "curl -s https://ferry.example.com/times.json | jq '.sunday'"}, "curl: (28) Failed to connect to ferry.example.com port 443 after 10001 ms: Timeout was reached\nExit code 28", "error"),
    call("a6", "codemode", "const pages = await tools.search({ query: \"island ferry Sunday timetable\" });\nconst page = await tools.read({ url: pages[0].url });\nreturn page.text.slice(0, 2000);", "Sunday service\nDepartures from the island: 10:15, 12:15, 14:15, 17:00\nThe 17:00 boat is the last of the day."),
    {"id": "a7", **usage(24310, 22828, 148, 54.2, 4210)},
    {"id": "2", "role": "assistant", "state": "complete", "text": "Yes. The last boat back on Sunday leaves the island at 5:00 PM."},
    {"id": "u2", **usage(24612, 24310, 32, 61.3, 940)},
    {"id": "3", "role": "user", "state": "complete", "text": "Great, remind me on Sunday at three.", "delivery": "seen"},
    {"id": "c0", "role": "compaction", "state": "complete", "text": "Context compacted. A summary replaced older history."},
    {"id": "c1", "role": "cacheBreak", "state": "complete", "text": "", "previous": 24310, "cached": 2623},
    call("b1", "list_routines", {}, "[]"),
    {"id": "b2", **usage(8120, 2623, 77, 59.0, 2100)},
    {"id": "4", "role": "assistant", "state": "complete", "text": "Done. I’ll message you at 3:00 PM on Sunday."},
    {"id": "u3", **usage(8240, 8120, 21, 60.8, 710)},
]
agent = lambda i, t, tint, shape, last: {"id": i, "title": t, "tint": tint, "shape": shape, "status": "idle", "lastMessage": last, "activity": now - int(i) * hour}
agents = [
    agent("1", "Harbour", 0x00728B, "home", "Done. I’ll message you at 3:00 PM on Sunday."),
    agent("2", "Garden", 0x28784C, "cloud", "Water the tomatoes tonight."),
    agent("3", "Kitchen", 0xF3BF42, "mug", "Lemon pasta tonight?"),
    agent("4", "Workshop", 0xBA471B, "suitcase", "The shelf needs two 60 cm boards."),
]
model = lambda p, m, d, t: {"provider": p, "model": m, "displayName": d, "thinkingLevels": t, "supportsTools": True}
settings = {"tint": 0x00728B, "shape": "home", "provider": "openai", "model": "gpt-6", "thinkingLevel": "medium", "imageModel": None, "internet": True,
            "models": [model("openai", "gpt-6", "GPT-6", ["off", "low", "medium", "high", "xhigh"]), model("openai", "gpt-6-mini", "GPT-6 mini", ["off", "low"]), model("ollama", "qwen4:35b-a3b", "Qwen4 35B", ["off", "medium"])]}
uid = lambda n: f"00000000-0000-4000-8000-{n:012d}"
routines = [
    {"id": uid(1), "name": "Morning ferry check", "prompt": "Check the wind forecast and the ferry site. Message me only if a boat might be cancelled today.", "intervalMinutes": 1440, "dailyTime": "07:30", "timeZone": "America/Toronto", "script": "curl -fs https://ferry.example.com/status | grep -q cancelled", "nextAt": now + 9 * hour, "lastAt": now - 15 * hour, "status": "done", "needsApproval": False,
     "history": [{"at": now - 15 * hour, "status": "done"}, {"at": now - 39 * hour, "status": "skip"}, {"at": now - 63 * hour, "status": "timeout"}]},
    {"id": uid(2), "name": "Weekend plan", "prompt": "Suggest a plan for the weekend.", "intervalMinutes": 10080, "nextAt": None, "lastAt": now - 80 * hour, "status": "done", "needsApproval": False, "history": []},
    {"id": uid(3), "name": "Watch the tide table", "prompt": "Tell me when the tide table changes.", "intervalMinutes": 360, "nextAt": now + 2 * hour, "lastAt": now - 4 * hour, "status": "scriptError", "script": "true", "needsApproval": False, "history": []},
]
link = lambda n, name, host, status, can, signed: {"id": uid(n), "name": name, "url": f"https://{host}/mcp", "site": host, "status": status, "canSignIn": can, "signedIn": signed, "usesKey": False, "addedBy": {"id": "1", "name": "Harbour"} if n == 11 else None}
routes = {
    "/messages": messages,
    "/v1/conversations": {"conversations": agents},
    "/v1/conversations/1/settings": settings,
    "/v1/conversations/1/custom-instructions": {"text": "# How to help\n\nKeep answers short. Use 24-hour times for boats.\n\n- Check the wind before suggesting a trip\n- Ask before booking anything"},
    "/v1/conversations/1/routines": {"routines": routines},
    "/v1/permissions": {"internet": True},
    "/v1/secrets": {"secrets": [{"id": uid(21), "collection": "Weather", "name": "API key"}, {"id": uid(22), "collection": "GitHub", "name": "Token"}, {"id": uid(23), "collection": "GitHub", "name": "Webhook secret"}]},
    "/v1/connections": {"connections": [link(11, "Tasks", "tasks.example.com", "ready", True, True), link(12, "Calendar", "calendar.example.com", "signIn", True, False), link(13, "Library", "library.example.com", "error", False, False)], "search": {"name": "Exa", "url": "https://mcp.exa.ai/mcp", "site": "exa.ai"}},
    "/v1/search-only": {"connections": [], "search": {"name": "Exa", "url": "https://mcp.exa.ai/mcp", "site": "exa.ai"}},
    "/v1/providers/openai": {"status": "connected", "email": "sam@example.com"},
    "/v1/providers/anthropic": {"status": "disconnected"},
    "/v1/providers/google": {"status": "connected"},
}

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def do_PATCH(self): self.do_GET()
    do_PUT = do_POST = do_DELETE = do_PATCH
    def do_GET(self):
        size = int(self.headers.get("Content-Length") or 0)
        if size: self.rfile.read(size)
        path = self.path.split("?")[0]
        if path == "/v1/connections" and "agent=" not in self.path: path = "/v1/search-only"
        if path == "/v1/conversations/1/events":
            self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.send_header("Connection", "close"); self.end_headers()
            self.wfile.write(("data: " + json.dumps({**agents[0], "messages": messages}) + "\n\n").encode()); self.wfile.flush()
            time.sleep(120); return
        body = json.dumps(routes[path]).encode() if path in routes else b"{}"
        self.send_response(200 if path in routes else 404)
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
