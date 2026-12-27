import { randomUUID } from "node:crypto";

type Options = {
  access?: "open" | "optional" | "required";
  documents?: boolean;
  key?: string;
  padding?: string;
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

export function mcpServer({ access = "open", documents = false, key, padding = "" }: Options = {}) {
  const calls: {
    name: string;
    arguments: Record<string, unknown>;
    authorization: string | null;
  }[] = [];
  const tokens = new Set<string>();
  const registrations: unknown[] = [];
  const grants: URLSearchParams[] = [];
  const tools = [
    readTool,
    buyTool,
  ].map((tool) => ({
    ...tool,
    description: tool.description + padding,
  }));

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
    return {
      content: [
        {
          type: "text",
          text: call.name === "list_tasks" ? "Three tasks are late" : "Paid",
        },
      ],
    };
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

  async function oauth(request: Request, path: string, origin: string) {
    if (path === "/.well-known/oauth-protected-resource")
      return Response.json({
        resource: `${origin}/mcp`,
        authorization_servers: [
          origin,
        ],
      });
    if (path === "/.well-known/oauth-authorization-server")
      return Response.json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: [
          "code",
        ],
        code_challenge_methods_supported: [
          "S256",
        ],
        token_endpoint_auth_methods_supported: [
          "none",
        ],
        ...(documents && {
          client_id_metadata_document_supported: true,
          authorization_response_iss_parameter_supported: true,
        }),
      });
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
    if (path === "/token") {
      grants.push(new URLSearchParams(await request.text()));
      const token = `access-${randomUUID()}`;
      tokens.add(token);
      return Response.json({
        access_token: token,
        refresh_token: `refresh-${randomUUID()}`,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    return new Response(null, {
      status: 404,
    });
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, origin } = new URL(request.url);
      if (pathname === "/mcp") return rpc(request, origin);
      if (access === "open")
        return new Response(null, {
          status: 404,
        });
      return oauth(request, pathname, origin);
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    origin: `http://127.0.0.1:${server.port}`,
    calls,
    tokens,
    registrations,
    grants,
    stop: () => server.stop(true),
  };
}
