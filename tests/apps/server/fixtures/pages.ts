import dns from "node:dns/promises";
import { jpeg } from "./jpeg.ts";
import { mockOllama } from "./ollama.ts";

const address = "93.184.216.34";
Object.assign(dns, {
  lookup(host: string) {
    const publicIP = {
      address,
      family: 4,
    };
    if (host === "private.example.com") {
      return [
        publicIP,
        {
          address: "192.168.1.1",
          family: 4,
        },
      ];
    }

    if (host === "local.example.com") {
      return [
        {
          address: "::1",
          family: 6,
        },
      ];
    }

    if (host === "mapped.example.com") {
      return [
        {
          address: "::ffff:127.0.0.1",
          family: 6,
        },
      ];
    }

    if (host !== "news.example.com" && host !== "mcp.exa.ai") {
      throw new Error("Unexpected host");
    }

    return [
      publicIP,
    ];
  },
});

function search(query: string) {
  if (query === "rate limited") {
    return Response.json({
      result: {
        _meta: {
          "ai.exa/rateLimited": true,
        },
      },
    });
  }
  if (query === "unavailable") {
    return new Response("Private error detail", {
      status: 503,
    });
  }
  if (query === "blocked") {
    return Response.redirect("https://news.example.com/start");
  }
  const pages = [
    {
      url: "https://news.example.com/start",
      title: "Weekly news",
      text: "The river reopened.",
    },
    {
      url: "https://localhost/private",
      title: "Local",
      text: "Private page",
    },
  ];
  const text = JSON.stringify({
    results: pages,
  });
  const message = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [
        {
          type: "text",
          text,
        },
      ],
    },
  });
  return new Response(`data: ${message}\n\n`, {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}

const html = `<html><head><title>Weekly news</title>
<meta property="og:image" content="https://internal.local/photo.jpg">
<meta property="og:image" content="https://news.example.com/photo.jpg?key=private">
<meta name="twitter:image" content="./river.jpg">
</head>
<body><nav>Site navigation</nav><article><h1>Weekly news</h1>
<p>The river reopened on Monday after a week of rain. <strong>Details</strong> are available in the <a href="./report">full report</a>.</p>
<script>throw new Error("hidden script")</script></article></body></html>`;

globalThis.fetch = mockOllama(
  async (
    input: URL,
    options: RequestInit & {
      tls: {
        serverName: string;
      };
    },
  ) => {
    const host = new Headers(options.headers).get("host");
    if (
      input.hostname !== address ||
      options.redirect !== "manual" ||
      options.credentials !== "omit" ||
      host !== options.tls.serverName
    ) {
      throw new Error("Expected a pinned, credential-free request");
    }

    if (host === "mcp.exa.ai") {
      const { method, params } = JSON.parse(String(options.body));
      if (
        options.method !== "POST" ||
        method !== "tools/call" ||
        params.name !== input.searchParams.get("tools") ||
        new Headers(options.headers).has("authorization") ||
        new Headers(options.headers).has("x-api-key")
      ) {
        throw new Error("Expected keyless Exa search");
      }

      return search(params.arguments.query);
    }

    if (input.pathname.endsWith(".jpg")) {
      const headers = new Headers(options.headers);
      if (headers.has("authorization") || headers.has("cookie") || headers.has("referer"))
        throw new Error("Unexpected credentials");

      const bytes = Buffer.from(jpeg, "base64");
      const photo = {
        headers: {
          "content-type": "image/jpeg",
        },
      };
      switch (input.pathname) {
        case "/river.jpg":
          return new Response(bytes, photo);
        case "/redirect.jpg":
          return Response.redirect("https://news.example.com/river.jpg");
        case "/large.jpg":
          return new Response(Buffer.alloc(1024 * 1024 + 1), photo);
        case "/invalid.jpg":
          return new Response("not a photo", photo);
        case "/wrong.jpg":
          return new Response(bytes, {
            headers: {
              "content-type": "text/plain",
            },
          });
        case "/slow.jpg":
          await Bun.sleep(5000);
          return new Response(bytes, photo);
      }
    }

    switch (input.pathname) {
      case "/start":
        return Response.redirect("https://news.example.com/weekly/index");
      case "/private":
        return Response.redirect("https://private.example.com/");
      case "/repeat":
        return Response.redirect("https://news.example.com/repeat");
      case "/insecure":
        return Response.redirect("http://news.example.com/");
      case "/large":
      case "/long":
        return new Response("x".repeat(input.pathname === "/large" ? 2_000_001 : 100_000), {
          headers: {
            "content-type": "text/plain",
          },
        });
      case "/missing":
        return new Response("Not found", {
          status: 404,
        });
      case "/block":
        return new Response(
          "<html><head><title>Just a moment...</title></head><body>Please wait</body></html>",
          {
            headers: {
              "content-type": "text/html",
            },
          },
        );
      case "/weekly/index":
        return new Response(html, {
          headers: {
            "content-type": "text/html; charset=UTF-8",
          },
        });
      default:
        throw new Error("Unexpected page");
    }
  },
  globalThis.fetch,
);
