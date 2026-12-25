import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../../../apps/server/src/index.ts";

test("notifies only the sender without replaying retries on existing installations", () =>
  delivery(false));

test("encrypts the matching title and answer for an upgraded installation", () => delivery(true));

async function delivery(enabled: boolean) {
  const key = enabled ? randomBytes(32) : undefined;
  const directory = await mkdtemp(join(tmpdir(), "clef-push-"));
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

  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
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
    const send = {
      method: "POST",
      headers: {
        ...headers,
        "idempotency-key": randomUUID(),
        "x-clef-installation": installation,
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
        title: "Private question",
        body: "Private answer",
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
