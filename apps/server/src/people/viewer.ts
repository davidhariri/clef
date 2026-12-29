import { HttpError } from "../http/index.ts";
import type { Person } from "./store.ts";

export type Right = "chat" | "manage" | "remove";

export type Session = {
  person: Person;
  device?: string;
};

export type Viewer = {
  person: Person;
  device?: string | undefined;
  can(right: Right, agent: string): boolean;
  require(right: Right, agent: string): void;
};

export function viewer(
  { person, device }: Session,
  can: (person: string, right: Right, agent: string) => boolean,
): Viewer {
  return {
    person,
    device,
    can: (right, agent) => can(person.id, right, agent),
    require(right, agent) {
      if (!can(person.id, "chat", agent))
        throw new HttpError(404, "not_found", "Conversation was not found");
      if (!can(person.id, right, agent))
        throw new HttpError(403, "not_yours", "Only the person who made this agent can change it");
    },
  };
}

export function requireOwner({ owner }: Person) {
  if (!owner)
    throw new HttpError(403, "owner_only", "Only the owner of this server can change this");
}
