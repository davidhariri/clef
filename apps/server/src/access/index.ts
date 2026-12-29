import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { ownerId, type People, type Session } from "../people/index.ts";

export type Access = {
  session(request: IncomingMessage): Session | undefined;
};

export function createAccess(token: string, people: People): Access {
  if (token.length < 32) {
    throw new Error("HOMEWARD_TOKEN must contain at least 32 characters");
  }

  const expected = Buffer.from(`Bearer ${token}`);

  return {
    session(request) {
      const header = request.headers.authorization ?? "";
      const actual = Buffer.from(header);
      if (actual.length === expected.length && timingSafeEqual(actual, expected)) {
        const person = people.find(ownerId);
        return (
          person && {
            person,
          }
        );
      }

      return header.startsWith("Bearer ") ? people.signedIn(header.slice(7)) : undefined;
    },
  };
}
