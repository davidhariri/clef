import { createPrivateKey } from "node:crypto";

export function configuration(env: NodeJS.ProcessEnv) {
  function required(name: string, pattern: RegExp) {
    const value = env[name];
    if (!value || !pattern.test(value)) {
      throw new Error(`Missing or invalid ${name}`);
    }

    return value;
  }

  const environment = required("APNS_ENVIRONMENT", /^(sandbox|production)$/);
  const topic = required("APNS_TOPIC", /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);
  const team = required("APNS_TEAM_ID", /^[A-Z0-9]{10}$/);
  const keyId = required("APNS_KEY_ID", /^[A-Z0-9]{10}$/);
  const privateKey = createPrivateKey(required("APNS_PRIVATE_KEY", /^-----BEGIN PRIVATE KEY-----/));
  if (privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("APNS_PRIVATE_KEY must be a P-256 signing key");
  }

  const secret = required("RELAY_HANDLE_KEY", /^[a-fA-F0-9]{64}$/);
  const registration =
    env.RELAY_REGISTRATION_TOKEN && required("RELAY_REGISTRATION_TOKEN", /^[a-fA-F0-9]{64}$/);
  if (registration?.toLowerCase() === secret.toLowerCase()) {
    throw new Error("Use different relay secrets");
  }

  const port = Number(env.PORT ?? 8788);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("Invalid PORT");
  }

  return {
    port,
    hostname: env.HOST ?? "127.0.0.1",
    origin:
      environment === "production"
        ? "https://api.push.apple.com"
        : "https://api.sandbox.push.apple.com",
    topic,
    team,
    keyId,
    privateKey,
    sandbox: environment === "sandbox",
    registration: registration ? Buffer.from(`Bearer ${registration}`) : undefined,
    handleKey: Buffer.from(secret, "hex"),
    scope: Buffer.from(`clef:v1:${environment}:${team}:${topic}`),
  };
}

export type Config = ReturnType<typeof configuration>;
