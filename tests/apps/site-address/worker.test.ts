import { afterEach, expect, spyOn, test } from "bun:test";
import worker from "../../../apps/site-address/worker.ts";

const upstream = spyOn(globalThis, "fetch");

afterEach(() => {
  upstream.mockReset();
});

test("serves the published site at its own address", async () => {
  upstream.mockResolvedValue(
    new Response("feed", {
      headers: {
        "content-type": "application/xml",
      },
    }),
  );

  const response = await worker.fetch(
    new Request("https://homeward.example/appcast.xml?x=1", {
      headers: {
        "if-none-match": "tag",
        cookie: "private",
      },
    }),
  );

  expect(await response.text()).toBe("feed");
  expect(response.headers.get("content-type")).toBe("application/xml");
  const [url, options] = upstream.mock.calls[0] ?? [];
  expect(url).toBe("https://davidhariri.github.io/homeward/appcast.xml");
  expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
    "if-none-match": "tag",
  });
});

test("keeps redirects and their query on its own address", async () => {
  upstream.mockResolvedValue(
    new Response(null, {
      status: 301,
      headers: {
        location: "https://davidhariri.github.io/homeward/connected/",
      },
    }),
  );

  const response = await worker.fetch(new Request("https://homeward.example/connected?code=1"));

  expect(response.status).toBe(301);
  expect(response.headers.get("location")).toBe("https://homeward.example/connected/?code=1");
});

test("requires HTTPS and refuses writes", async () => {
  const insecure = await worker.fetch(new Request("http://homeward.example/privacy.html"));
  expect(insecure.headers.get("location")).toBe("https://homeward.example/privacy.html");

  const write = await worker.fetch(
    new Request("https://homeward.example/", {
      method: "POST",
    }),
  );
  expect(write.status).toBe(405);
  expect(upstream).not.toHaveBeenCalled();
});
