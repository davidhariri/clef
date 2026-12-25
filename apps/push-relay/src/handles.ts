import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Config } from "./config.ts";

const lifetime = 30 * 24 * 60 * 60;

export function issue(config: Config, token: string, now: number) {
  const expiresAt = now + lifetime;
  const expiry = Buffer.alloc(4);
  expiry.writeUInt32BE(expiresAt);

  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.handleKey, nonce);
  cipher.setAAD(config.scope);
  const encrypted = Buffer.concat([
    nonce,
    cipher.update(expiry),
    cipher.update(Buffer.from(token, "hex")),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  return {
    handle: encrypted.toString("base64url"),
    expiresAt,
  };
}

export function open(config: Config, handle: string, now: number) {
  if (!/^[a-zA-Z0-9_-]{64,384}$/.test(handle)) {
    return;
  }

  const data = Buffer.from(handle, "base64url");
  if (data.toString("base64url") !== handle) {
    return;
  }

  try {
    const decipher = createDecipheriv("aes-256-gcm", config.handleKey, data.subarray(0, 12));
    decipher.setAAD(config.scope);
    decipher.setAuthTag(data.subarray(-16));
    const clear = Buffer.concat([
      decipher.update(data.subarray(12, -16)),
      decipher.final(),
    ]);
    return clear.readUInt32BE() > now ? clear.subarray(4).toString("hex") : undefined;
  } catch {
    return;
  }
}
