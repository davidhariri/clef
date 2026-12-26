import dns from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export const photoLimit = 1024 * 1024;
const connect = globalThis.fetch;
let remaining = 3;

export function publicPage(value: string) {
  const url = new URL(value);
  const host = url.hostname.replace(/\.$/, "");
  if (
    url.href.length > 2048 ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    isIP(host) ||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ||
    /(?:^|\.)(?:localhost|local|internal|home|lan|arpa|onion|test|invalid|ts\.net)$/.test(host)
  ) {
    throw new Error("Use a public HTTPS page without credentials or a custom port");
  }

  url.hostname = host;
  url.hash = "";
  return url;
}

function publicAddress(address: string) {
  const ip = ipaddr.parse(address);
  return (
    ip.range() === "unicast" &&
    (ip instanceof ipaddr.IPv4 || ip.match(ipaddr.IPv6.parse("2000::"), 3))
  );
}

async function request(page: URL, signal: AbortSignal, searchBody?: string) {
  if (--remaining < 0) {
    throw new Error("Request limit reached");
  }

  const addresses = await dns.lookup(page.hostname, {
    all: true,
  });
  const destination = addresses.find((ip) => ip.family === 4) ?? addresses[0];
  if (!destination || !addresses.every((ip) => publicAddress(ip.address))) {
    throw new Error("Page must resolve to public addresses only");
  }

  const target = new URL(page);
  target.hostname = destination.family === 4 ? destination.address : `[${destination.address}]`;
  const options = {
    signal,
    ...(searchBody
      ? {
          method: "POST",
          body: searchBody,
        }
      : {}),
    headers: {
      ...(searchBody
        ? {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "x-exa-source": "pi-web-access",
          }
        : {}),
      host: page.hostname,
      "accept-encoding": "identity",
    },
    tls: {
      serverName: page.hostname,
    },
    keepalive: false,
    decompress: false,
    redirect: "manual" as const,
    credentials: "omit" as const,
  };

  return connect(target, options);
}

async function* readChunks(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader();
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      bytes += value.byteLength;
      if (bytes > limit) {
        throw new Error("Page too large. Try another source.");
      }

      yield value;
    }
  } finally {
    await reader.cancel();
  }
}

export async function downloadPhoto(url: string) {
  const response = await request(publicPage(url), AbortSignal.timeout(10_000));
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const encoding = response.headers.get("content-encoding");
  if (
    response.status !== 200 ||
    !response.body ||
    type !== "image/jpeg" ||
    (encoding && encoding !== "identity") ||
    Number(response.headers.get("content-length")) > photoLimit
  ) {
    await response.body?.cancel();
    throw new Error("Expected a direct JPEG photo");
  }

  const bytes = Buffer.allocUnsafe(photoLimit);
  let size = 0;
  for await (const chunk of readChunks(response.body, photoLimit)) {
    bytes.set(chunk, size);
    size += chunk.byteLength;
  }
  return bytes.subarray(0, size);
}

async function readBody(response: Response, limit: number, stream = false) {
  if (!response.ok || !response.body) {
    throw new Error(`Page returned HTTP ${response.status}. Try another source.`);
  }

  const encoding = response.headers.get("content-encoding");
  if (encoding && encoding !== "identity") {
    throw new Error("Unsupported page encoding");
  }

  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (
    !type ||
    (!(stream && type === "text/event-stream") &&
      ![
        "text/html",
        "application/xhtml+xml",
        "text/plain",
        "text/markdown",
        "application/json",
      ].includes(type))
  ) {
    throw new Error("Expected an HTML or text page");
  }

  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of readChunks(response.body, limit)) {
    text += decoder.decode(chunk, {
      stream: true,
    });
  }

  text += decoder.decode();
  if (!text.trim()) {
    throw new Error("Empty page. Try another source.");
  }

  return {
    text,
    type,
  };
}

export async function searchRequest(input: RequestInfo | URL, init?: RequestInit) {
  if (
    typeof input !== "string" ||
    !/^https:\/\/mcp\.exa\.ai\/mcp\?tools=web_search_(advanced_)?exa$/.test(input) ||
    init?.method !== "POST" ||
    typeof init.body !== "string" ||
    !init.signal
  ) {
    throw new Error("Unsupported search request");
  }

  const response = await request(new URL(input), init.signal, init.body);
  try {
    const { text } = await readBody(response, 512_000, true);
    return new Response(text);
  } finally {
    if (!response.bodyUsed) {
      await response.body?.cancel();
    }
  }
}

export async function download(url: URL, limit: number, signal: AbortSignal) {
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(10_000),
  ]);
  let page = publicPage(url.href);
  while (true) {
    const response = await request(page, deadline);
    try {
      const location = response.headers.get("location");
      if (
        location &&
        [
          301,
          302,
          303,
          307,
          308,
        ].includes(response.status)
      ) {
        page = publicPage(new URL(location, page).href);
        continue;
      }

      return {
        ...(await readBody(response, limit)),
        url: page.href,
      };
    } finally {
      if (!response.bodyUsed) {
        await response.body?.cancel();
      }
    }
  }
}
