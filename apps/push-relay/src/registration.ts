import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { verifyAssertion, verifyAttestation } from "node-app-attest";
import type { Config } from "./config.ts";

const lifetime = 120;

export function registration(config: Config, now: () => number) {
  const secret = hkdfSync("sha256", config.handleKey, config.scope, "push-registration", 32);
  const used = new Map<string, number>();
  const identity = {
    bundleIdentifier: config.topic,
    teamIdentifier: config.team,
  };
  let second = 0;
  let attempts = 0;

  function sign(value: string) {
    return createHmac("sha256", secret).update(value).digest("base64url");
  }

  function challenge() {
    const value = `${now()}.${randomBytes(24).toString("base64url")}`;
    return `${value}.${sign(value)}`;
  }

  function valid(nonce: string) {
    if (!/^\d{10}\.[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(nonce)) {
      return false;
    }

    const [stamp, random, signature] = nonce.split(".");
    if (!stamp || !random || !signature || used.has(nonce)) {
      return false;
    }

    const age = now() - Number(stamp);
    const expected = sign(`${stamp}.${random}`);
    return (
      age >= 0 && age < lifetime && timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    );
  }

  function verify(proof: Record<string, string>, token: string) {
    const { challenge: nonce, keyId, attestation, original, assertion } = proof;
    if (!nonce || !original || !keyId || !attestation || !assertion || !valid(nonce)) {
      return false;
    }

    const { publicKey } = verifyAttestation({
      ...identity,
      keyId,
      challenge: original,
      attestation: Buffer.from(attestation, "base64"),
      allowDevelopmentEnvironment: config.sandbox,
    });
    verifyAssertion({
      ...identity,
      assertion: Buffer.from(assertion, "base64"),
      payload: `${nonce}:${token}`,
      publicKey,
      signCount: 0,
    });

    for (const [value, expiry] of used) {
      if (expiry > now()) {
        break;
      }

      used.delete(value);
    }

    used.set(nonce, now() + lifetime);
    return true;
  }

  function throttled() {
    if (second !== now()) {
      second = now();
      attempts = 0;
    }

    return ++attempts > 20;
  }

  return {
    challenge,
    async authorize(request: Request) {
      if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return 401;
      }

      if (throttled()) {
        return 429;
      }

      try {
        const proof = await request.json();
        if (
          !proof ||
          Object.keys(proof).length !== 6 ||
          !Object.values(proof).every((value) => typeof value === "string")
        ) {
          return 401;
        }

        const token = proof.deviceToken;
        if (typeof token !== "string" || !/^(?:[a-f0-9]{2}){16,256}$/.test(token)) {
          return 400;
        }

        return verify(proof, token) ? token : 401;
      } catch {
        return 401;
      }
    },
  };
}
