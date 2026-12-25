import dns from "node:dns/promises";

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

    if (host !== "news.example.com" && host !== "api.mwmbl.org") {
      throw new Error("Unexpected host");
    }

    return [
      publicIP,
    ];
  },
});

const html = `<html><head><title>Weekly news</title></head>
<body><nav>Site navigation</nav><article><h1>Weekly news</h1>
<p>The river reopened on Monday after a week of rain. <strong>Details</strong> are available in the <a href="./report">full report</a>.</p>
<script>throw new Error("hidden script")</script></article></body></html>`;

globalThis.fetch = Object.assign(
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

    if (host === "api.mwmbl.org") {
      return Response.json([
        {
          url: "https://news.example.com/start",
          title: [
            {
              value: "Weekly news",
            },
          ],
        },
      ]);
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
