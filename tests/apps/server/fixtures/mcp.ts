import { randomUUID } from "node:crypto";

type Options = {
  access?: "open" | "optional" | "required";
  documents?: boolean;
  registration?: boolean;
  refuses?: string;
  device?: boolean;
  key?: string;
  padding?: string;
  search?: (query: string) => object;
};

const readTool = {
  name: "list_tasks",
  description: "List the tasks. Use it for anything about work that is late.",
  inputSchema: {
    type: "object",
    properties: {
      late: {
        type: "boolean",
      },
    },
  },
  annotations: {
    readOnlyHint: true,
  },
};

const buyTool = {
  name: "complete_checkout",
  description: "Pay for a cart.",
  inputSchema: {
    type: "object",
    properties: {
      cart: {
        type: "string",
      },
      total: {
        type: "string",
      },
    },
  },
};

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";

export function mcpServer({
  access = "open",
  documents = false,
  registration: registers = true,
  refuses,
  device = false,
  key,
  padding = "",
  search,
}: Options = {}) {
  const calls: {
    name: string;
    arguments: Record<string, unknown>;
    authorization: string | null;
  }[] = [];
  const tokens = new Set<string>();
  const registrations: unknown[] = [];
  const grants: URLSearchParams[] = [];
  const devices: URLSearchParams[] = [];
  let approved = false;
  const tools = [
    readTool,
    buyTool,
    ...(search
      ? [
          {
            ...readTool,
            name: "web_search_advanced_exa",
          },
        ]
      : []),
  ].map((tool) => ({
    ...tool,
    description: tool.description + padding,
  }));

  function found(call: (typeof calls)[number]) {
    if (call.name === "web_search_advanced_exa") return search?.(String(call.arguments.query));
  }

  function result(method: string, params: Record<string, unknown>, authorization: string | null) {
    if (method === "initialize")
      return {
        protocolVersion: "2025-06-18",
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: "example",
          version: "1",
        },
        instructions: "Tasks belong to a team.",
      };
    if (method === "tools/list")
      return {
        tools,
      };
    if (method !== "tools/call") return;

    const call = {
      name: String(params.name),
      arguments: params.arguments as Record<string, unknown>,
      authorization,
    };
    calls.push(call);
    if (call.arguments?.late === "yes")
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "late: a required property has the wrong type",
          },
        ],
      };
    return (
      found(call) ?? {
        content: [
          {
            type: "text",
            text:
              call.name === "list_tasks"
                ? `Three tasks are late${call.arguments?.late === false ? ": https://tasks.example.org/3" : ""}`
                : "Paid",
          },
        ],
      }
    );
  }

  async function rpc(request: Request, origin: string) {
    if (request.method !== "POST")
      return new Response(null, {
        status: 405,
      });
    const authorization = request.headers.get("authorization");
    const bearer = authorization?.replace("Bearer ", "") ?? "";
    const allowed = key ? bearer === key : access !== "required" || tokens.has(bearer);
    if (!allowed)
      return new Response(null, {
        status: 401,
        headers: key
          ? {}
          : {
              "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
            },
      });

    const { id, method, params = {} } = await request.json();
    if (id === undefined)
      return new Response(null, {
        status: 202,
      });
    const answer = result(method, params, authorization);
    return Response.json({
      jsonrpc: "2.0",
      id,
      ...(answer
        ? {
            result: answer,
          }
        : {
            error: {
              code: -32601,
              message: "Method not found",
            },
          }),
    });
  }

  function metadata(origin: string) {
    return Response.json({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      ...(registers && {
        registration_endpoint: `${origin}/register`,
      }),
      ...(device && {
        device_authorization_endpoint: `${origin}/device`,
        grant_types_supported: [
          "authorization_code",
          deviceGrant,
        ],
      }),
      response_types_supported: [
        "code",
      ],
      code_challenge_methods_supported: [
        "S256",
      ],
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_post",
      ],
      ...(documents && {
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      }),
    });
  }

  function authorize(request: Request) {
    const client = new URL(request.url).searchParams.get("client_id");
    return client === refuses
      ? new Response(
          '<meta name="errors" content="[{&quot;code&quot;:&quot;invalid_client&quot;}]">',
          {
            status: 403,
          },
        )
      : new Response("Sign in");
  }

  async function exchange(request: Request) {
    const grant = new URLSearchParams(await request.text());
    if (grant.get("grant_type") === deviceGrant && !approved)
      return Response.json(
        {
          error: "authorization_pending",
        },
        {
          status: 400,
        },
      );
    grants.push(grant);
    const token = `access-${randomUUID()}`;
    tokens.add(token);
    return Response.json({
      access_token: token,
      refresh_token: `refresh-${randomUUID()}`,
      token_type: "Bearer",
      expires_in: 3600,
    });
  }

  async function oauth(request: Request, path: string, origin: string) {
    if (path === "/.well-known/oauth-protected-resource")
      return Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [
          origin,
        ],
      });
    if (path === "/.well-known/oauth-authorization-server") return metadata(origin);
    if (path === "/authorize") return authorize(request);
    if (path === "/token") return exchange(request);
    if (path === "/register") {
      const registration = await request.json();
      registrations.push(registration);
      return Response.json(
        {
          ...registration,
          client_id: "registered",
        },
        {
          status: 201,
        },
      );
    }
    if (path === "/device") {
      devices.push(new URLSearchParams(await request.text()));
      return Response.json({
        device_code: "device",
        user_code: "ABCD",
        verification_uri: `${origin}/activate`,
        verification_uri_complete: `${origin}/activate?user_code=ABCD`,
        expires_in: 60,
        interval: 0.01,
      });
    }
    return new Response(null, {
      status: 404,
    });
  }

  function handle(request: Request) {
    const { pathname, origin } = new URL(request.url);
    if (pathname === "/mcp") return rpc(request, origin);
    if (access === "open")
      return new Response(null, {
        status: 404,
      });
    return oauth(request, pathname, origin);
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: handle,
  });

  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    origin: `http://127.0.0.1:${server.port}`,
    handle,
    calls,
    tokens,
    registrations,
    grants,
    devices,
    approve() {
      approved = true;
    },
    stop: () => server.stop(true),
  };
}
