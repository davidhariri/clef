import dns from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export const pictureLimit = 8 * 1024 * 1024;
export const iconLimit = 256 * 1024;
const iconSide = 96;
const cardSide = 1000;
const headLimit = 1024 * 1024;
const pictureFormats = [
  "jpeg",
  "png",
  "gif",
  "webp",
];
const pictureTypes = pictureFormats.map((format) => `image/${format}`).join(", ");
const connect = globalThis.fetch;
let remaining = 10;
let searchLimited = false;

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

type RequestOptions = {
  searchBody?: string;
  accept?: string;
};

export function countRequest() {
  if (--remaining < 0) {
    throw new Error("Request limit reached");
  }
}

async function request(
  page: URL,
  signal: AbortSignal,
  { searchBody, accept }: RequestOptions = {},
) {
  countRequest();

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
      ...(accept && {
        accept,
      }),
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
        throw new Error("Too large. Try another source.");
      }

      yield value;
    }
  } finally {
    await reader.cancel();
  }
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

  if (searchLimited) {
    throw new Error("Exa rate limit reached");
  }

  const response = await request(new URL(input), init.signal, {
    searchBody: init.body,
  });
  try {
    searchLimited ||= response.status === 429;
    const { text } = await readBody(response, 512_000, true);
    searchLimited ||= /"ai\.exa\/rateLimited"\s*:\s*true/.test(text);
    return new Response(text);
  } finally {
    if (!response.bodyUsed) {
      await response.body?.cancel();
    }
  }
}

async function follow<Result>(
  url: string,
  signal: AbortSignal,
  read: (response: Response, page: string) => Promise<Result>,
  options?: RequestOptions,
) {
  let page = publicPage(url);
  while (true) {
    const response = await request(page, signal, options);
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

      return await read(response, page.href);
    } finally {
      if (!response.bodyUsed) {
        await response.body?.cancel();
      }
    }
  }
}

export function download(url: string, limit: number, signal: AbortSignal) {
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(10_000),
  ]);
  return follow(url, deadline, async (response, page) => ({
    ...(await readBody(response, limit)),
    url: page,
  }));
}

async function readBytes(body: ReadableStream<Uint8Array>, limit: number) {
  const chunks: Uint8Array[] = [];
  for await (const chunk of readChunks(body, limit)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readPicture(response: Response) {
  if (!response.ok || !response.body) {
    throw new Error(`Picture returned HTTP ${response.status}. Try another one.`);
  }

  if (Number(response.headers.get("content-length")) > pictureLimit) {
    throw new Error("Picture too large. Choose one under 8 MB.");
  }

  const bytes = await readBytes(response.body, pictureLimit);
  const info = await new Bun.Image(bytes, {
    maxPixels: 40_000_000,
  })
    .metadata()
    .catch(() => undefined);
  if (!info || !pictureFormats.includes(info.format)) {
    throw new Error("Not a JPEG, PNG, GIF or WebP file. Use the address of the picture itself.");
  }

  return {
    type: `image/${info.format}`,
    width: info.width,
    height: info.height,
    bytes,
  };
}

export function downloadPicture(url: string) {
  return follow(url, AbortSignal.timeout(15_000), readPicture, {
    accept: pictureTypes,
  });
}

async function readIcon(response: Response) {
  if (!response.ok || !response.body) {
    throw new Error(`Icon returned HTTP ${response.status}`);
  }

  const bytes = await readBytes(response.body, iconLimit);
  if (bytes.readUInt32BE(0) === 0x00000100) return bytes;

  return new Bun.Image(bytes, {
    maxPixels: 4_000_000,
  })
    .resize(iconSide, iconSide, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .buffer();
}

export async function downloadIcon(host: string) {
  remaining = 6;
  const signal = AbortSignal.timeout(8_000);
  const home = `https://${host}/`;
  const listed = await download(home, 2_000_000, signal).then(
    async ({ text, url }) => (await import("./article.ts")).pageIcons(text, url),
    () => [],
  );

  for (const source of [
    ...listed.slice(0, 2),
    `${home}favicon.ico`,
  ]) {
    const icon = await follow(source, signal, readIcon, {
      accept: "image/*",
    }).catch(() => undefined);
    if (icon) return icon;
  }

  throw new Error("Icon unavailable");
}

async function readHead(response: Response, url: string) {
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !response.body || !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type))
    throw new Error("Expected an HTML page");

  const decoder = new TextDecoder();
  let html = "";
  for await (const chunk of readChunks(response.body, Number.POSITIVE_INFINITY)) {
    html += decoder.decode(chunk, {
      stream: true,
    });
    if (html.length > headLimit || /<\/head>|<body[\s>]/i.test(html)) break;
  }
  return (await import("./article.ts")).pagePictures(html, url);
}

export type PicturedLink = {
  url: string;
  imageUrl?: string;
};

export type WebPicture = {
  type: string;
  width: number;
  height: number;
  source: string;
  bytes: Buffer;
};

export async function downloadLinkPictures(links: readonly PicturedLink[]) {
  remaining = links.length * 6;
  const signal = AbortSignal.timeout(10_000);
  let decoding: Promise<unknown> = Promise.resolve();

  async function cardPicture(source: string): Promise<WebPicture> {
    const original = await follow(source, signal, readPicture, {
      accept: pictureTypes,
    });
    const encoded = decoding.then(() =>
      new Bun.Image(original.bytes, {
        maxPixels: 40_000_000,
      })
        .resize(cardSide, cardSide, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({
          quality: 82,
        })
        .buffer(),
    );
    decoding = encoded.catch(() => undefined);
    const bytes = await encoded;
    const { width, height } = await new Bun.Image(bytes).metadata();
    return {
      type: "image/webp",
      width,
      height,
      source,
      bytes,
    };
  }

  async function firstPicture(sources: readonly string[]) {
    for (const source of sources) {
      const picture = await cardPicture(source).catch(() => undefined);
      if (picture) return picture;
    }
    return null;
  }

  return Promise.all(
    links.map(async ({ url, imageUrl }) => {
      const given =
        imageUrl &&
        (await firstPicture([
          imageUrl,
        ]));
      if (given) return given;

      const listed = await follow(url, signal, readHead).catch(() => []);
      return firstPicture(listed.slice(0, 2));
    }),
  );
}
