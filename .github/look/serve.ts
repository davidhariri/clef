import { peopleServer, until } from "../../tests/apps/server/fixtures/people-server.ts";

const server = await peopleServer();
const { owner, replies } = server;
await owner.request("PATCH", "/people/owner", { name: "Sam" });
const nora = await server.invite("Nora");
const theo = await server.invite("Theo");
const devices = (await nora.request("POST", `/people/${nora.id}/devices`)).body;
await server.join(devices.code, "iPad");
await server.join((await owner.request("POST", "/people/owner/devices")).body.code, "iPhone");

async function agent(title: string, tint: number, shape: string) {
  const { body } = await owner.request("POST", "/conversations", { title });
  await owner.request("PATCH", `/conversations/${body.id}/settings`, { tint, shape });
  return body.id as string;
}
const idle = (id: string) => until(async () => (await owner.get(`/conversations/${id}`)).status === "idle");
async function ask(who: typeof owner, id: string, text: string, reply: string, more: object = {}) {
  replies.push(reply);
  await who.say(id, text, more);
  await until(async () => (await owner.get(`/conversations/${id}`)).messages.at(-1)?.text === reply);
  await idle(id);
}
await ask(owner, "1", "How does my week look?", "Your week looks clear until Thursday.");
await owner.request("PUT", "/conversations/pinned", { ids: ["1"] });
const workshop = await agent("Workshop", 0xba471b, "suitcase");
await ask(owner, workshop, "How many boards?", "The shelf needs two 60 cm boards.");
const garden = await agent("Garden", 0x28784c, "cloud");
await ask(owner, garden, "Anything for today?", "Water the tomatoes tonight.");
const trips = await agent("Trips", 0xb54258, "suitcase");
await ask(owner, trips, "Find trains to the coast", "The 9:40 train is the better choice.");
const kitchen = await agent("Kitchen", 0xf3bf42, "mug");
await owner.request("PUT", `/conversations/${kitchen}/custom-instructions`, { text: "Plan meals and keep the list" });
await owner.request("POST", "/secrets", { agent: kitchen, collection: "Groceries", name: "Store card number", value: "made up" });
const unshared = await agent("Pantry", 0x7446b8, "mug");
await owner.request("POST", "/secrets", { agent: unshared, collection: "Groceries", name: "Store card number", value: "made up" });
await ask(owner, unshared, "What is left?", "Rice, beans and two tins of tomatoes.");
for (const id of [trips, kitchen]) {
  const shared = await owner.request("PATCH", `/conversations/${id}/settings`, { shared: true });
  if (shared.status !== 200) console.log("SHARE", shared);
}
await nora.say(trips, "The 9:40 train works for me");
await nora.say(kitchen, "We’re out of olive oil again");
await theo.say(kitchen, "I finished it, sorry");
await ask(nora, kitchen, "@Kitchen add it to the list", "Added. That makes seven things for Saturday.", {
  mentions: [{ id: kitchen, name: "Kitchen", offset: 0 }],
});
await ask(owner, kitchen, "@Kitchen what can we cook tonight without it?", "Lemon pasta with butter. You have everything for it, and it takes 20 minutes.", {
  mentions: [{ id: kitchen, name: "Kitchen", offset: 0 }],
});
replies.push("👍", "👍");
const { messages } = await owner.get(`/conversations/${kitchen}`);
await nora.request("PUT", `/conversations/${kitchen}/messages/${messages.at(-1).id}/reaction`, { reaction: "❤️" });
await owner.request("PUT", `/conversations/${kitchen}/messages/${messages.at(-1).id}/reaction`, { reaction: "👍" });
await until(() => replies.length === 0);
await idle(kitchen);
await theo.say(kitchen, "yes to pasta");
await theo.say(kitchen, "I can cook");
const invited = (await owner.request("POST", "/people", { name: "Ana" })).body;
const invite2 = (await owner.request("POST", "/people", { name: "Ben" })).body;
const own = (await owner.request("POST", "/people/owner/devices")).body;
await Bun.write(
  "/tmp/demo.json",
  JSON.stringify({
    url: server.url(), owner: owner.token, nora: nora.token, noraId: nora.id, kitchen, unshared,
    invitation: invited.invitation.code, leaving: invite2.invitation.code, device: own.code,
  }),
);
console.log("READY", server.url());
