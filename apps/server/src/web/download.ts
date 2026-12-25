import dns from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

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

async function request(page: URL, signal: AbortSignal) {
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
    headers: {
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

  return fetch(target, options);
}

async function readBody(response: Response, limit: number) {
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
    ![
      "text/html",
      "application/xhtml+xml",
      "text/plain",
      "text/markdown",
      "application/json",
    ].includes(type)
  ) {
    throw new Error("Expected an HTML or text page");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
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

      text += decoder.decode(value, {
        stream: true,
      });
    }
  } finally {
    await reader.cancel();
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

export async function download(url: URL, limit: number, signal: AbortSignal, consume: () => void) {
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
        consume();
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
