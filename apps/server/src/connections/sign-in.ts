import {
  completeMcpSignIn,
  createMcpAuthProvider,
  discoverOAuthServerInfo,
  type McpOAuthClientOptions,
  type McpOAuthState,
  type McpSignInRedirect,
  type OAuthChallenge,
  type OAuthServerInfo,
  selectResource,
  startMcpSignIn,
  stepUpScope,
} from "@earendil-works/pi-mcp/oauth";
import { HttpError } from "../http/index.ts";
import { startDeviceApproval, supportsDeviceApproval } from "./device.ts";
import type { ConnectionStore, SavedConnection } from "./store.ts";

type Registration = "cimd" | "dcr";

type Credentials = {
  registration: Registration;
  state?: McpOAuthState;
};

type Pending = {
  authorization: McpSignInRedirect;
  expires: number;
};

export type SignInPage = {
  url: string;
  returns: boolean;
};

const publisher = "https://davidhariri.github.io/homeward";
const redirectUrl = `${publisher}/connected/`;
const clientName = "Homeward";
const signInLifetime = 10 * 60_000;
const discoveryTimeout = 10_000;
const maximumRefusalPage = 256_000;

const clientMetadataDocuments = {
  baseUrl: publisher,
  listsRedirectUrl: (url: string) => url === redirectUrl,
};

async function serverInfo(url: string, challenge?: OAuthChallenge) {
  return discoverOAuthServerInfo(url, {
    ...(challenge?.resourceMetadataUrl && {
      resourceMetadataUrl: challenge.resourceMetadataUrl,
    }),
    signal: AbortSignal.timeout(discoveryTimeout),
  });
}

function failed() {
  return new HttpError(502, "sign_in_failed", "The service could not complete the sign-in");
}

function refused() {
  return new HttpError(
    502,
    "sign_in_refused",
    "The service does not accept this app. It needs an OAuth client ID that the service knows",
  );
}

async function refuses(url: string) {
  try {
    const response = await fetch(url, {
      headers: {
        accept: "text/html",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(discoveryTimeout),
    });
    if (response.status < 400) {
      await response.body?.cancel();
      return false;
    }

    let page = "";
    for await (const part of response.body?.pipeThrough(new TextDecoderStream()) ?? []) {
      page += part;
      if (page.length > maximumRefusalPage) break;
    }
    return /\b(?:invalid|unauthorized)_client\b/.test(page);
  } catch {
    return false;
  }
}

function registers({ authorizationServerMetadata: metadata }: OAuthServerInfo) {
  return !metadata || Boolean(metadata.registration_endpoint);
}

export function connectionSignIn(store: ConnectionStore, resolve: (template: string) => string) {
  const pending = new Map<string, Pending>();
  const challenges = new Map<string, OAuthChallenge>();
  const refreshing = new Map<string, Promise<unknown>>();
  const approvals = new Map<string, AbortController>();

  function registrationFor({ authorizationServerMetadata: metadata }: OAuthServerInfo) {
    const usesDocument =
      metadata?.client_id_metadata_document_supported &&
      metadata.authorization_response_iss_parameter_supported &&
      metadata.token_endpoint_auth_methods_supported?.includes("none");
    return usesDocument ? ("cimd" as const) : ("dcr" as const);
  }

  function options({ id, url, client: known }: SavedConnection, registration: Registration) {
    const options: McpOAuthClientOptions = {
      serverUrl: url,
      clientName,
      clientMetadataDocuments,
      settings: {
        clientRegistration: registration,
        ...(known && {
          clientId: known.id,
        }),
        ...(known?.secret && {
          clientSecret: resolve(known.secret),
        }),
      },
      store: {
        load: () => store.credentials<Credentials>(id)?.state,
        save(state) {
          if (!store.find(id)) return;
          store.saveCredentials(
            id,
            {
              registration,
              state,
            } satisfies Credentials,
            Boolean(state.tokens),
          );
        },
        async withRefreshLock(refresh) {
          const previous = refreshing.get(id);
          const result = previous?.then(refresh, refresh) ?? refresh();
          refreshing.set(id, result);
          return result.finally(() => {
            if (refreshing.get(id) === result) refreshing.delete(id);
          });
        },
      },
    };
    return options;
  }

  async function redirect(connection: SavedConnection, registration: Registration) {
    const challenge = challenges.get(connection.id);
    const started = await startMcpSignIn({
      ...options(connection, registration),
      redirectUrl,
      ...(challenge && {
        challenge,
      }),
    });
    if (started.kind === "authorized") return;

    pending.set(connection.id, {
      authorization: started,
      expires: Date.now() + signInLifetime,
    });
    return {
      url: started.authorizationUrl,
      returns: true,
    };
  }

  async function startInBrowser(connection: SavedConnection, info: OAuthServerInfo) {
    const registration = registrationFor(info);
    if (!connection.client && registration === "dcr") {
      if (!registers(info)) throw refused();
      return redirect(connection, registration);
    }

    const page = await redirect(connection, registration);
    if (!page || !(await refuses(page.url))) return page;
    if (connection.client || !registers(info)) throw refused();
    return redirect(connection, "dcr");
  }

  async function startOnDevice(
    connection: SavedConnection,
    { authorizationServerMetadata: metadata, resourceMetadata }: OAuthServerInfo,
    allowed: AbortSignal,
    approved: () => Promise<void>,
  ) {
    const { id, url, client } = connection;
    if (!client || client.secret || !metadata || !supportsDeviceApproval(metadata)) return;

    const saved = store.credentials<Credentials>(id)?.state;
    const scope =
      stepUpScope(saved?.tokens?.scope, challenges.get(id)?.scope) ||
      resourceMetadata?.scopes_supported?.join(" ");
    const resource = selectResource(url, resourceMetadata);
    const cancel = new AbortController();
    const approval = await startDeviceApproval(
      metadata,
      {
        id: client.id,
        scope,
        resource: resource && String(resource),
      },
      AbortSignal.any([
        allowed,
        cancel.signal,
      ]),
    );
    if (!approval) return;

    approvals.set(id, cancel);
    void approval.tokens
      .then(async (tokens) => {
        if (!store.find(id) || cancel.signal.aborted) return;
        store.saveCredentials(
          id,
          {
            registration: "dcr",
            state: {
              serverUrl: new URL(url).href,
              tokens: {
                ...tokens,
                ...(!tokens.scope &&
                  scope && {
                    scope,
                  }),
              },
              ...(tokens.expires_in && {
                tokensExpireAt: Date.now() + tokens.expires_in * 1000,
              }),
            },
          } satisfies Credentials,
          true,
        );
        challenges.delete(id);
        await approved();
      })
      .catch(() => undefined)
      .finally(() => {
        if (approvals.get(id) === cancel) approvals.delete(id);
      });
    return {
      url: approval.url,
      returns: false,
    };
  }

  return {
    async supported({ id, url }: Pick<SavedConnection, "id" | "url">) {
      if (!store.canSeal) return false;
      try {
        return Boolean((await serverInfo(url, challenges.get(id))).authorizationServerMetadata);
      } catch {
        return false;
      }
    },
    provider(connection: SavedConnection) {
      const registration = store.credentials<Credentials>(connection.id)?.registration ?? "dcr";
      const { settings, ...client } = options(connection, registration);
      return createMcpAuthProvider({
        ...client,
        settings: () => settings,
        redirectUrl,
        onChallenge: (challenge) => challenges.set(connection.id, challenge),
      });
    },
    async start(
      connection: SavedConnection,
      allowed: AbortSignal,
      approved: () => Promise<void>,
    ): Promise<SignInPage | undefined> {
      if (!store.canSeal)
        throw new HttpError(
          503,
          "sign_in_disabled",
          "Set HOMEWARD_PROVIDER_KEY to sign in to connections",
        );

      approvals.get(connection.id)?.abort();
      const challenge = challenges.get(connection.id);
      try {
        const info = await serverInfo(connection.url, challenge);
        return (
          (await startOnDevice(connection, info, allowed, approved)) ??
          (await startInBrowser(connection, info))
        );
      } catch (error) {
        throw error instanceof HttpError ? error : failed();
      }
    },
    async finish(connection: SavedConnection, callback: string) {
      const waiting = pending.get(connection.id);
      const answer = URL.parse(callback)?.searchParams;
      const state = answer?.get("state");
      if (!waiting || waiting.expires < Date.now() || state !== waiting.authorization.state)
        throw new HttpError(400, "sign_in_expired", "Start the sign-in again");

      pending.delete(connection.id);
      const code = answer?.get("code");
      if (!code) throw new HttpError(403, "sign_in_denied", "Access was not allowed");

      const iss = answer?.get("iss");
      const registration = store.credentials<Credentials>(connection.id)?.registration ?? "dcr";
      try {
        await completeMcpSignIn({
          ...options(connection, registration),
          redirectUrl,
          authorization: waiting.authorization,
          response: {
            code,
            state,
            ...(iss && {
              iss,
            }),
          },
        });
      } catch {
        throw failed();
      }
      challenges.delete(connection.id);
    },
    forget(id: string) {
      approvals.get(id)?.abort();
      approvals.delete(id);
      pending.delete(id);
      challenges.delete(id);
    },
    close() {
      for (const approval of approvals.values()) approval.abort();
    },
  };
}

export type ConnectionSignIn = ReturnType<typeof connectionSignIn>;
