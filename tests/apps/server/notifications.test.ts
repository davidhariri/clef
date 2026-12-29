import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationId, EntryId, Submission, SubmissionId } from "@earendil-works/pi-durable";
import { startServer } from "../../../apps/server/src/index.ts";
import { notifications } from "../../../apps/server/src/notifications/index.ts";
import { mockOllama } from "./fixtures/ollama.ts";

test("notifies only the sender without replaying retries on existing installations", () =>
  delivery(false));

test("encrypts the matching title, answer and color for an upgraded installation", () =>
  delivery(true));

function answered(id: number, answer = id): Submission {
  const result = {
    id: id as SubmissionId,
    conversationId: 1 as ConversationId,
    type: "input",
    status: "done",
    entry: id as EntryId,
    answer: answer as EntryId,
  } as const;
  return {
    id: result.id,
    status: async () => result,
    wait: async () => result,
    abort: async () => "settled",
  };
}

test("follow-ups keep the first installation across retries, acknowledgment and restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "homeward-follow-up-"));
  const sender = randomUUID();
  const other = randomUUID();
  const handle = "a".repeat(86);
  const original = globalThis.fetch;
  const calls: Request[] = [];
  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    return new Response(null, {
      status: 204,
    });
  }, original);

  const origin = answered(1);
  const followUp = answered(2);
  const sameAnswer = answered(3, 2);
  const fromReporter = answered(6);
  const open = () =>
    notifications(
      directory,
      {
        async submission(id) {
          return id === sameAnswer.id ? sameAnswer : answered(id);
        },
      },
      {
        has: () => true,
        isShared: () => false,
        alerted: () => [
          "owner",
        ],
        badge: async () => 0,
      },
      async () => ({
        title: "Agent",
        body: "Answer",
      }),
    );
  let push = open();
  try {
    push.register(
      {
        person: "owner",
      },
      sender,
      handle,
      null,
    );
    push.register(
      {
        person: "owner",
      },
      other,
      "b".repeat(86),
      null,
    );
    push.watch(origin, "1", sender);
    push.watch(origin, "1", other);
    await Bun.sleep(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${handle}`);
    push.close();

    push = open();
    push.watch(origin, "1", other);
    push.watchFollowUp(followUp, origin.id);
    push.close();

    push = open();
    await Bun.sleep(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers.get("authorization")).toBe(`Bearer ${handle}`);
    expect(await calls[1]?.json()).toEqual({
      conversationId: "1",
    });

    push.watchFollowUp(followUp, origin.id);
    push.watchFollowUp(sameAnswer, origin.id);
    push.watchFollowUp(answered(4), 99 as SubmissionId);
    await Bun.sleep(0);
    expect(calls).toHaveLength(2);

    push.watchFollowUp(answered(5), origin.id);
    push.register(
      {
        person: "owner",
      },
      sender,
      null,
      null,
    );
    await Bun.sleep(0);
    expect(calls).toHaveLength(2);

    push.register(
      {
        person: "owner",
      },
      sender,
      handle,
      null,
    );
    push.watchFollowUp(
      {
        ...fromReporter,
        async wait() {
          throw new Error("Reporter task ended");
        },
      },
      origin.id,
    );
    await Bun.sleep(0);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.headers.get("authorization")).toBe(`Bearer ${handle}`);
  } finally {
    push.close();
    globalThis.fetch = original;
    await rm(directory, {
      recursive: true,
      force: true,
    });
  }
});

async function delivery(enabled: boolean) {
  const key = enabled ? randomBytes(32) : undefined;
  const directory = await mkdtemp(join(tmpdir(), "homeward-push-"));
  const token = randomUUID();
  const installation = randomUUID();
  const handle = "a".repeat(86);
  const server = await startServer({
    dataDirectory: directory,
    host: "127.0.0.1",
    modelId: "ollama/example",
    token,
    port: 0,
  });
  const original = globalThis.fetch;
  const headers = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
  const calls: Request[] = [];
  const answer = Promise.withResolvers<void>();
  const notified = Promise.withResolvers<void>();
  const urls: string[] = [];

  globalThis.fetch = mockOllama(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    urls.push(url.pathname);
    if (url.pathname === "/v1/notifications") {
      calls.push(request);
      notified.resolve();
      return new Response(null, {
        status: 204,
      });
    }

    if (!url.pathname.endsWith("/chat/completions")) {
      return new Response(null, {
        status: 404,
      });
    }

    await answer.promise;
    const event = JSON.stringify({
      id: "example",
      object: "chat.completion.chunk",
      created: 100,
      model: "example",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            content: "Private answer",
          },
          finish_reason: "stop",
        },
      ],
    });
    return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
      headers: {
        "content-type": "text/event-stream",
      },
    });
  }, original);

  try {
    const request = async (path: string, init?: RequestInit) =>
      original(new URL(path, server.url), init);
    const registration = {
      method: "PUT",
      headers,
      body: JSON.stringify({
        installation,
        handle,
        previewKey: key?.toString("base64"),
      }),
    };
    expect(
      (
        await request("/v1/notifications", {
          method: "PUT",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await request("/v1/notifications", {
          ...registration,
          body: JSON.stringify({
            installation,
            handle: "invalid",
          }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request("/v1/notifications", {
          ...registration,
          body: JSON.stringify({
            installation,
            handle,
            previewKey: "invalid",
          }),
        })
      ).status,
    ).toBe(400);

    const { conversations } = await (
      await request("/v1/conversations", {
        headers,
      })
    ).json();
    const id = conversations[0].id;
    const colored = await request(`/v1/conversations/${id}/settings`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        tint: 0x8a2be2,
        shape: "suitcase",
      }),
    });
    expect(colored.status).toBe(200);
    const send = {
      method: "POST",
      headers: {
        ...headers,
        "idempotency-key": randomUUID(),
        "x-homeward-installation": installation,
      },
      body: JSON.stringify({
        text: "Private question",
      }),
    };
    const path = `/v1/conversations/${id}/messages`;
    expect((await request(path, send)).status).toBe(202);
    if (enabled) {
      expect(
        (
          await request("/v1/notifications", {
            ...registration,
            body: JSON.stringify({
              installation,
              handle,
            }),
          })
        ).status,
      ).toBe(204);
    }
    expect((await request("/v1/notifications", registration)).status).toBe(204);
    expect(
      (
        await request("/v1/notifications", {
          ...registration,
          body: JSON.stringify({
            installation: randomUUID(),
            handle: "b".repeat(86),
          }),
        })
      ).status,
    ).toBe(204);
    expect(calls).toHaveLength(0);
    answer.resolve();
    await Promise.race([
      notified.promise,
      Bun.sleep(1500),
    ]);
    expect(urls).toContain("/v1/notifications");
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${handle}`);
    const payload = await calls[0]?.json();
    if (key) {
      expect(Object.keys(payload).sort()).toEqual([
        "conversationId",
        "preview",
      ]);
      expect(payload.conversationId).toBe(id);
      const sealed = Buffer.from(payload.preview, "base64");
      const secret = await crypto.subtle.importKey("raw", key, "AES-GCM", false, [
        "decrypt",
      ]);
      const open = (chat: string) =>
        crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: sealed.subarray(0, 12),
            additionalData: Buffer.from(chat),
          },
          secret,
          sealed.subarray(12),
        );
      const decoded = new TextDecoder().decode(await open(id));
      expect(JSON.parse(decoded)).toEqual({
        title: "Chief",
        body: "Private answer",
        tint: 0x8a2be2,
        shape: "suitcase",
        badge: 1,
      });
      await expect(open("wrong-chat")).rejects.toThrow();
    } else {
      expect(payload).toEqual({
        conversationId: id,
      });
    }
    expect((await request(path, send)).status).toBe(202);
    expect(
      (
        await request("/v1/notifications", {
          ...registration,
          body: JSON.stringify({
            installation,
            handle: null,
          }),
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await request(path, {
          ...send,
          headers: {
            ...send.headers,
            "idempotency-key": randomUUID(),
          },
        })
      ).status,
    ).toBe(202);
    await Bun.sleep(100);
    expect(calls).toHaveLength(1);

    expect((await request("/v1/notifications", registration)).status).toBe(204);
    const removed = await request(`/v1/conversations/${id}`, {
      method: "DELETE",
      headers,
    });
    expect(removed.status).toBe(200);
    expect((await request(path, send)).status).toBe(404);
    const replacement = (await removed.json()).conversations[0].id;
    const greeting = await request(`/v1/conversations/${replacement}/greeting`, {
      ...send,
      body: JSON.stringify({
        utcOffsetMinutes: 60,
      }),
    });
    expect(greeting.status).toBe(204);
    await Bun.sleep(100);
    expect(calls).toHaveLength(1);
  } finally {
    answer.resolve();
    await server.close();
    globalThis.fetch = original;
    await rm(directory, {
      recursive: true,
      force: true,
    });
  }
}
