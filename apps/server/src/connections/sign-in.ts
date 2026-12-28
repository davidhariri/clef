import {
  completeMcpSignIn,
  createMcpAuthProvider,
  discoverOAuthServerInfo,
  type McpOAuthClientOptions,
  type McpOAuthState,
  type McpSignInRedirect,
  type OAuthChallenge,
  startMcpSignIn,
} from "@earendil-works/pi-mcp/oauth";
import { HttpError } from "../http/index.ts";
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

const publisher = "https://davidhariri.github.io/clef";
const redirectUrl = `${publisher}/connected/`;
const clientName = "Homeward";
const signInLifetime = 10 * 60_000;
const discoveryTimeout = 10_000;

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

export function connectionSignIn(store: ConnectionStore) {
  const pending = new Map<string, Pending>();
  const challenges = new Map<string, OAuthChallenge>();
  const refreshing = new Map<string, Promise<unknown>>();

  async function registrationFor(url: string, challenge?: OAuthChallenge): Promise<Registration> {
    const metadata = (await serverInfo(url, challenge)).authorizationServerMetadata;
    const usesDocument =
      metadata?.client_id_metadata_document_supported &&
      metadata.authorization_response_iss_parameter_supported &&
      metadata.token_endpoint_auth_methods_supported?.includes("none");
    return usesDocument ? "cimd" : "dcr";
  }

  function options({ id, url }: SavedConnection, registration: Registration) {
    const client: McpOAuthClientOptions = {
      serverUrl: url,
      clientName,
      clientMetadataDocuments,
      settings: {
        clientRegistration: registration,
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
    return client;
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
    async start(connection: SavedConnection) {
      if (!store.canSeal)
        throw new HttpError(
          503,
          "sign_in_disabled",
          "Set CLEF_PROVIDER_KEY to sign in to connections",
        );

      const challenge = challenges.get(connection.id);
      try {
        const registration = await registrationFor(connection.url, challenge);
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
        return started.authorizationUrl;
      } catch {
        throw failed();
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
      pending.delete(id);
      challenges.delete(id);
    },
  };
}

export type ConnectionSignIn = ReturnType<typeof connectionSignIn>;
