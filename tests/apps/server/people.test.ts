import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { peopleServer, until } from "./fixtures/people-server.ts";

const http = globalThis.fetch;
let server: Awaited<ReturnType<typeof peopleServer>>;

beforeEach(async () => {
  server = await peopleServer();
});

afterEach(() => server.close());

test("an invitation works once, starts the person with their own Chief and gives that device a token", async () => {
  const { body, status } = await server.owner.request("POST", "/people", {
    name: "Nora",
  });
  expect(status).toBe(201);
  const { code } = body.invitation;
  expect(body.person).toMatchObject({
    name: "Nora",
    joined: false,
    invitationExpires: body.invitation.expires,
  });

  const preview = await http(`${server.url()}/v1/join`, {
    method: "POST",
    body: JSON.stringify({
      code,
    }),
  });
  expect(await preview.json()).toEqual({
    name: "Nora",
    owner: "Owner",
    kind: "person",
  });

  const nora = await server.join(code, "Nora's iPhone");
  expect(nora.status).toBe(201);
  expect((await server.join(code)).status).toBe(404);
  expect((await server.join("wrong")).status).toBe(404);
  expect(await nora.get(`/people/${nora.id}/devices`)).toMatchObject({
    devices: [
      {
        name: "Nora's iPhone",
        current: true,
      },
    ],
  });

  const [chief, ...rest] = await nora.chats();
  expect(rest).toEqual([]);
  expect(chief.title).toBe("Chief");
  const own = await server.owner.chats();
  expect(own).toHaveLength(1);
  expect(own[0].id).not.toBe(chief.id);

  for (const file of await readdir(server.data)) {
    if (!file.startsWith("people.sqlite")) continue;
    const bytes = await readFile(join(server.data, file));
    expect(bytes.includes(code)).toBe(false);
    expect(bytes.includes(nora.token)).toBe(false);
  }

  await server.restart();
  expect(await nora.chats()).toHaveLength(1);
});

test("a private agent does not exist for anyone else, not even the owner", async () => {
  const nora = await server.invite("Nora");
  const [mine] = await server.owner.chats();
  const [hers] = await nora.chats();
  const { body: saved } = await nora.request("POST", "/secrets", {
    agent: hers.id,
    collection: "Shop",
    name: "Key",
    value: "secret",
  });
  expect(saved.secrets).toHaveLength(1);

  for (const [person, chat] of [
    [
      nora,
      mine.id,
    ],
    [
      server.owner,
      hers.id,
    ],
  ] as const) {
    const path = `/conversations/${chat}`;
    for (const [method, route, body] of [
      [
        "GET",
        path,
      ],
      [
        "GET",
        `${path}/events`,
      ],
      [
        "GET",
        `${path}/settings`,
      ],
      [
        "GET",
        `${path}/custom-instructions`,
      ],
      [
        "GET",
        `${path}/routines`,
      ],
      [
        "GET",
        `/connections?agent=${chat}`,
      ],
      [
        "GET",
        `/secrets?agent=${chat}`,
      ],
      [
        "GET",
        `/devices/${randomUUID()}/agents/${chat}`,
      ],
      [
        "DELETE",
        path,
      ],
      [
        "PATCH",
        path,
        {
          title: "Mine",
        },
      ],
      [
        "PATCH",
        `${path}/settings`,
        {
          shared: true,
        },
      ],
      [
        "POST",
        `${path}/messages`,
        {
          text: "Hello",
        },
      ],
      [
        "POST",
        `${path}/stop`,
      ],
      [
        "PUT",
        `${path}/read`,
        {
          messageId: "1",
        },
      ],
    ] as const)
      expect([
        method,
        route,
        (await person.request(method, route, body)).status,
      ]).toEqual([
        method,
        route,
        404,
      ]);
  }
  const taken = await server.owner.request("DELETE", `/secrets/${saved.secrets[0].id}`);
  expect(taken.status).toBe(409);
  expect((await nora.get(`/secrets?agent=${hers.id}`)).secrets).toHaveLength(1);
});

test("only the owner manages people and providers, and removing a device signs it out at once", async () => {
  const nora = await server.invite("Nora");
  const theo = await server.invite("Theo");
  expect(
    (
      await nora.request("POST", "/people", {
        name: "Sam",
      })
    ).status,
  ).toBe(403);
  expect((await nora.request("GET", "/providers/openai")).status).toBe(403);
  expect((await nora.request("GET", "/local-models")).status).toBe(403);
  expect((await nora.request("DELETE", `/people/${theo.id}`)).status).toBe(404);
  expect((await nora.request("DELETE", `/people/${nora.id}/devices/${randomUUID()}`)).status).toBe(
    404,
  );
  expect((await server.owner.request("DELETE", "/people/owner")).status).toBe(409);
  expect(
    (
      await server.owner.request("PATCH", `/people/${theo.id}`, {
        name: "nora",
      })
    ).status,
  ).toBe(409);

  const { code } = (await nora.request("POST", `/people/${nora.id}/devices`)).body;
  const tablet = await server.join(code, "iPad");
  expect(tablet.id).toBe(nora.id);
  const { devices } = await nora.get(`/people/${nora.id}/devices`);
  const added = devices.find(({ name }: { name: string }) => name === "iPad");

  const [chief] = await tablet.chats();
  const events = await http(`${server.url()}/v1/conversations/${chief.id}/events`, {
    headers: {
      authorization: `Bearer ${tablet.token}`,
    },
  });
  const ended = events.text().catch(() => "ended");
  expect(
    (await server.owner.request("DELETE", `/people/${nora.id}/devices/${added.id}`)).status,
  ).toBe(204);
  await ended;
  expect((await tablet.request("GET", "/conversations")).status).toBe(401);
  expect((await nora.request("GET", "/conversations")).status).toBe(200);
});

test("a server that cannot keep agents apart takes one person", async () => {
  await server.close();
  server = await peopleServer({
    separates: false,
  });
  expect((await server.owner.get("/people")).available).toBe(false);
  expect(
    (
      await server.owner.request("POST", "/people", {
        name: "Nora",
      })
    ).status,
  ).toBe(409);
  const [chief] = await server.owner.chats();
  expect(
    (
      await server.owner.request("PATCH", `/conversations/${chief.id}/settings`, {
        shared: true,
      })
    ).status,
  ).toBe(409);
});

async function kitchen() {
  const nora = await server.invite("Nora");
  const theo = await server.invite("Theo");
  const { body } = await server.owner.request("POST", "/conversations", {
    title: "Kitchen",
  });
  const id: string = body.id;
  await server.owner.say(id, "Before sharing");
  await idle(id);
  const shared = await server.owner.request("PATCH", `/conversations/${id}/settings`, {
    shared: true,
  });
  expect(shared.status).toBe(200);
  server.calls.length = 0;
  return {
    id,
    nora,
    theo,
  };
}

function idle(id: string, more = 0) {
  return until(async () => {
    const chat = await server.owner.get(`/conversations/${id}`);
    const answered = chat.messages.filter(
      ({ role }: { role: string }) => role === "assistant",
    ).length;
    return chat.status === "idle" && answered > more && chat;
  });
}

test("a shared agent hears everyone and answers only when mentioned or replied to", async () => {
  const { id, nora, theo } = await kitchen();
  await server.owner.request("POST", "/people", {
    name: "Not here yet",
  });
  expect((await nora.chats()).find((chat: { id: string }) => chat.id === id)).toMatchObject({
    shared: true,
    unread: 0,
    alerts: true,
    title: "Kitchen",
  });

  const key = randomUUID();
  expect((await nora.say(id, "We are out of milk", {}, key)).status).toBe(202);
  expect((await nora.say(id, "We are out of milk", {}, key)).status).toBe(202);
  await theo.say(id, "I can buy some");
  await Bun.sleep(50);
  expect(server.calls).toHaveLength(0);

  const people = await theo.get(`/conversations/${id}`);
  expect(people.group).toEqual({
    you: theo.id,
    people: [
      {
        id: "owner",
        name: "Owner",
      },
      {
        id: nora.id,
        name: "Nora",
      },
      {
        id: theo.id,
        name: "Theo",
      },
    ],
  });
  const rows = people.messages.map(
    ({
      role,
      text,
      from,
    }: {
      role: string;
      text: string;
      from?: {
        name: string;
      };
    }) => [
      role,
      text,
      from?.name,
    ],
  );
  expect(rows).toEqual([
    [
      "user",
      "Before sharing",
      "Owner",
    ],
    [
      "assistant",
      "Fine",
      undefined,
    ],
    [
      "user",
      "We are out of milk",
      "Nora",
    ],
    [
      "user",
      "I can buy some",
      undefined,
    ],
  ]);
  expect(people.messages[2].requestId).toBe(key);
  expect(people.messages[2].delivery).toBeUndefined();

  server.replies.push("Two litres");
  await nora.say(id, "@kitchen how much milk?");
  const answered = await idle(id, 1);
  expect(server.calls).toHaveLength(1);
  const [call] = server.calls;
  const heard = JSON.stringify(call?.messages);
  expect(heard).toContain('[From \\"Nora\\"]');
  expect(heard).toContain("I can buy some");
  expect(heard).toContain("This is a group chat");
  const tools = call?.tools?.map((tool) => tool.function.name);
  expect(tools).toContain("bash");
  expect(tools).not.toContain("message_agent");
  expect(tools).not.toContain("list_agents");

  const answer = answered.messages.at(-1);
  await theo.say(id, "And eggs?", {
    replyTo: answer.id,
  });
  await idle(id, 2);
  expect(server.calls).toHaveLength(2);
  expect((await nora.say(id, "mail me at foo@kitchen or @kitchenware")).status).toBe(202);
  await Bun.sleep(50);
  expect(server.calls).toHaveLength(2);
});

test("unread counts, reactions and pins belong to each person", async () => {
  const { id, nora, theo } = await kitchen();
  await nora.say(id, "First");
  await nora.say(id, "Second");
  const summary = async (person: typeof nora | typeof server.owner) =>
    (await person.chats()).find((chat: { id: string }) => chat.id === id);
  expect(await summary(theo)).toMatchObject({
    unread: 2,
    sender: "Nora",
    lastMessage: "Second",
  });
  expect(await summary(nora)).toMatchObject({
    unread: 0,
    sender: "You",
  });

  const { messages } = await theo.get(`/conversations/${id}`);
  const last = messages.at(-1).id;
  await theo.request("PUT", `/conversations/${id}/read`, {
    messageId: last,
  });
  expect((await summary(theo)).unread).toBe(0);
  expect((await summary(server.owner)).unread).toBe(3);

  await theo.request("PUT", `/conversations/${id}/messages/${last}/reaction`, {
    reaction: "👍",
  });
  await server.owner.request("PUT", `/conversations/${id}/messages/${last}/reaction`, {
    reaction: "❤️",
  });
  const seen = (await theo.get(`/conversations/${id}`)).messages.at(-1);
  expect(seen.reaction).toBe("👍");
  expect(seen.reactions).toEqual([
    {
      emoji: "❤️",
      person: {
        id: "owner",
        name: "Owner",
      },
    },
    {
      emoji: "👍",
      person: {
        id: theo.id,
        name: "Theo",
      },
    },
  ]);

  await theo.request("PUT", "/conversations/pinned", {
    ids: [
      id,
    ],
  });
  expect((await summary(theo)).pinned).toBe(0);
  expect((await summary(nora)).pinned).toBeNull();
  expect((await summary(server.owner)).pinned).toBeNull();
});

test("someone who joins later finds the shared chats already read, and their own Chief", async () => {
  const { id, nora } = await kitchen();
  await nora.say(id, "We are out of milk");

  const ana = await server.invite("Ana");
  expect(ana.status).toBe(201);
  const chats = await ana.chats();
  expect(chats).toHaveLength(2);
  expect(chats.find((chat: { id: string }) => chat.id === id)).toMatchObject({
    shared: true,
    unread: 0,
  });
  expect((await ana.get(`/conversations/${id}`)).messages.at(-1).text).toBe("We are out of milk");
});

test("members can chat but not change a shared agent, and the owner can take it back", async () => {
  const nora = await server.invite("Nora");
  const theo = await server.invite("Theo");
  const { body } = await nora.request("POST", "/conversations", {
    title: "Garden",
  });
  const path = `/conversations/${body.id}`;
  await nora.request("PATCH", `${path}/settings`, {
    shared: true,
  });

  expect(await theo.get(`${path}/settings`)).toMatchObject({
    shared: true,
    canManage: false,
    canRemove: false,
    creator: {
      name: "Nora",
    },
  });
  for (const person of [
    theo,
    server.owner,
  ])
    for (const [method, route, change] of [
      [
        "PATCH",
        `${path}/settings`,
        {
          internet: true,
        },
      ],
      [
        "PATCH",
        path,
        {
          title: "Mine",
        },
      ],
      [
        "GET",
        `${path}/custom-instructions`,
      ],
      [
        "POST",
        "/secrets",
        {
          agent: body.id,
          collection: "Shop",
          name: "Key",
          value: "secret",
        },
      ],
      [
        "PUT",
        `/devices/${randomUUID()}/agents/${body.id}`,
        {
          name: "iPhone",
          kind: "iPhone",
          capabilities: [],
        },
      ],
    ] as const)
      expect((await person.request(method, route, change)).status).toBe(403);

  expect((await theo.request("DELETE", path)).status).toBe(403);
  expect(
    (
      await theo.request("PATCH", `${path}/settings`, {
        shared: false,
      })
    ).status,
  ).toBe(403);
  const muted = await theo.request("PATCH", `${path}/settings`, {
    alerts: false,
  });
  expect(muted.body.alerts).toBe(false);
  expect((await nora.get(`${path}/settings`)).alerts).toBe(true);

  await server.owner.request("PATCH", `${path}/settings`, {
    shared: false,
  });
  expect((await theo.request("GET", path)).status).toBe(404);
  expect((await server.owner.request("GET", path)).status).toBe(404);
  expect((await nora.request("GET", path)).status).toBe(200);
});

test("removing a person deletes their private agents and hands shared ones to the owner", async () => {
  const nora = await server.invite("Nora");
  const { body } = await nora.request("POST", "/conversations", {
    title: "Garden",
  });
  const path = `/conversations/${body.id}`;
  await nora.say(body.id, "Remember the roses");
  await until(async () => (await nora.get(path)).messages.length > 1);
  await until(async () => (await nora.get(path)).status === "idle");
  await nora.request("PATCH", `${path}/settings`, {
    shared: true,
  });
  const [mine] = await server.owner.chats();

  expect((await server.owner.request("DELETE", `/people/${nora.id}`)).status).toBe(204);
  expect((await nora.request("GET", "/conversations")).status).toBe(401);
  const left = await server.owner.chats();
  expect(left.map((chat: { id: string }) => chat.id).toSorted()).toEqual(
    [
      mine.id,
      body.id,
    ].toSorted(),
  );
  expect((await server.owner.get(`${path}/settings`)).canManage).toBe(true);
  expect((await server.owner.get(path)).messages[0].from.name).toBe("Nora");
  await server.restart();
  expect(await server.owner.chats()).toHaveLength(2);
});

test("alerts reach everyone in a shared chat except the sender and people who muted it", async () => {
  const { id, nora, theo } = await kitchen();
  const handles = new Map<string, string>();
  for (const [name, person] of Object.entries({
    owner: server.owner,
    nora,
    theo,
  })) {
    const handle = name.padEnd(86, "a");
    handles.set(handle, name);
    await person.request("PUT", "/notifications", {
      installation: person.installation,
      handle,
    });
  }
  const alerted = async (count: number) => {
    await until(() => server.alerts.length >= count);
    await Bun.sleep(50);
    return server.alerts
      .splice(0)
      .map(({ handle }) => handles.get(handle))
      .toSorted();
  };

  await nora.say(id, "Dinner at six");
  expect(await alerted(2)).toEqual([
    "owner",
    "theo",
  ]);

  await theo.request("PATCH", `/conversations/${id}/settings`, {
    alerts: false,
  });
  await nora.say(id, "Or seven");
  expect(await alerted(1)).toEqual([
    "owner",
  ]);
  await nora.say(id, "@Theo is seven fine?", {
    mentions: [
      {
        id: theo.id,
        name: "Theo",
        offset: 0,
      },
    ],
  });
  expect(await alerted(2)).toEqual([
    "owner",
    "theo",
  ]);

  await nora.say(id, "@Kitchen set a timer");
  expect(await alerted(3)).toEqual([
    "nora",
    "owner",
    "owner",
  ]);

  const [chief] = await nora.chats();
  await nora.say(chief.id, "Private");
  expect(await alerted(1)).toEqual([
    "nora",
  ]);
});

test("only the person who made a shared agent can have it change its connections", async () => {
  const { id, nora } = await kitchen();
  const change = {
    name: "manage_connections",
    arguments: JSON.stringify({
      action: "remove",
      name: "Shop",
    }),
  };
  server.replies.push(change, "Done");
  await nora.say(id, "@Kitchen disconnect Shop");
  await idle(id, 1);
  expect(JSON.stringify(server.calls.at(-1)?.messages)).toContain(
    "Only the person who made this agent",
  );

  server.replies.push(change, "Done");
  await server.owner.say(id, "@Kitchen disconnect Shop");
  await idle(id, 2);
  expect(JSON.stringify(server.calls.at(-1)?.messages)).toContain("Nothing is connected yet");
});

test("agents of different people cannot find or mention each other", async () => {
  const { id, nora } = await kitchen();
  const [chief] = (await nora.chats()).filter((chat: { id: string }) => chat.id !== id);
  const [mine] = (await server.owner.chats()).filter((chat: { id: string }) => chat.id !== id);
  server.replies.push(
    {
      name: "list_agents",
      arguments: "{}",
    },
    "None",
  );
  await nora.say(chief.id, "Who else is there?");
  await until(async () => (await nora.get(`/conversations/${chief.id}`)).messages.length > 1);
  expect(JSON.stringify(server.calls.at(-1)?.messages)).toContain("There are no other agents");
  for (const target of [
    mine.id,
    id,
  ]) {
    const mention = await nora.say(chief.id, "@Chief hello", {
      mentions: [
        {
          id: target,
          name: "Chief",
          offset: 0,
        },
      ],
    });
    expect(mention.status).toBe(404);
  }
});
