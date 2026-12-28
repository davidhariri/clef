import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export type Access = {
  authorizes(request: IncomingMessage): boolean;
};

export function createAccess(token: string): Access {
  if (token.length < 32) {
    throw new Error("HOMEWARD_TOKEN must contain at least 32 characters");
  }

  const expected = Buffer.from(`Bearer ${token}`);

  return {
    authorizes(request) {
      const actual = Buffer.from(request.headers.authorization ?? "");

      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },
  };
}
