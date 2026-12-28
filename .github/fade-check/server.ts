const looks = [["Harbour",0x00728b,"home"],["Garden",0x28784c,"cloud"],["Kitchen",0xf3bf42,"mug"],["Garden",0xba471b,"suitcase"]];
const conversations = looks.map(([title, tint, shape], i) => ({ id: String(i + 1), title, tint, shape, status: "idle", lastMessage: "The tide turns at noon.", unread: i === 2 ? 2 : 0 }));
const messages: object[] = [];
const add = (role: string, text: string, more = {}) => messages.push({ id: String(messages.length + 1), role, text, state: "complete", ...more });
for (let i = 0; i < 14; i++) {
  add("user", ["Can I visit the island on Sunday?", "What about the market?", "Is it windy tomorrow?"][i % 3], { delivery: "seen" });
  add("assistant", "Yes, but it is a **short day**. The first boat leaves at 9:30 and the last one back leaves at five. ".repeat(1 + (i % 3)));
}
add("user", "Ask @Garden\u00a0#2 if the tomatoes need water", { delivery: "seen", mentions: [{ id: "2", name: "Garden" }] });
add("toAgent", "Do the tomatoes need water?", { agent: { id: "2", name: "Garden" } });
add("assistant", "I asked Garden. I will tell you what it says.");
Bun.serve({
  hostname: "127.0.0.1", port: 18787, idleTimeout: 60,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/conversations") return Response.json({ conversations });
    const id = path.match(/^\/v1\/conversations\/(\d+)\/events$/)?.[1];
    if (!id) return new Response(null, { status: 404 });
    const work = { helpers: { total: 1, remaining: 1 } };
    const data = JSON.stringify({ ...conversations[Number(id) - 1], messages, ...(process.env.BUSY ? work : {}) });
    return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`data: ${data}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
  },
});
