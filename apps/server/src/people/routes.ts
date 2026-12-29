import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendEmpty, sendJson } from "../http/index.ts";
import type { OpenResponses } from "./responses.ts";
import { maximumPeople, ownerId, type People, type Person } from "./store.ts";
import { requireOwner } from "./viewer.ts";

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const path = new RegExp(
  `^/v1/people(?:/(${ownerId}|${uuid})(?:/(invitation|devices)(?:/(${uuid}))?)?)?$`,
);

export type PeopleEvents = {
  joined(person: Person): Promise<void>;
  left(person: Person): Promise<void>;
  signedOut(device: string): void;
};

type Context = {
  people: People;
  events: PeopleEvents;
  responses: OpenResponses;
  separates: boolean;
  self: Person;
  device: string | undefined;
  request: IncomingMessage;
  response: ServerResponse;
};

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HttpError(400, "invalid_request", "Check the request");
  return value as Record<string, unknown>;
}

function label(value: unknown, limit: number) {
  const text = typeof value === "string" ? value.normalize().trim() : "";
  if (!text || text.length > limit || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(text))
    throw new HttpError(400, "invalid_name", `Use 1 to ${limit} characters on one line`);
  return text;
}

function methodNotAllowed() {
  return new HttpError(405, "method_not_allowed", "Method is not allowed");
}

function personName(people: People, value: unknown, id?: string) {
  const name = label(value, 40);
  const taken = people.all().some(
    (person) =>
      person.id !== id &&
      person.name.localeCompare(name, "en", {
        sensitivity: "base",
      }) === 0,
  );
  if (taken) throw new HttpError(409, "duplicate_name", "Someone here already has that name");
  return name;
}

function status(people: People, person: Person) {
  const invitation = people.codeExpiry(person.id, "person");
  const joined = person.owner || people.devices(person.id).length > 0;
  return {
    ...person,
    joined,
    ...(!joined &&
      invitation !== undefined && {
        invitationExpires: invitation,
      }),
  };
}

function overview({ people, self, separates }: Context) {
  return {
    you: self.id,
    available: separates,
    people: people.all().map((person) => (self.owner ? status(people, person) : person)),
  };
}

async function handleAll(context: Context) {
  const { people, self, request, response, separates } = context;
  if (request.method === "GET") return sendJson(response, 200, overview(context));
  if (request.method !== "POST") throw methodNotAllowed();

  requireOwner(self);
  if (!separates)
    throw new HttpError(
      409,
      "people_unavailable",
      "This server cannot keep the agents of several people apart",
    );
  if (people.all().length >= maximumPeople)
    throw new HttpError(409, "people_full", `A server is for up to ${maximumPeople} people`);

  const id = people.add(personName(people, record(await readJson(request)).name));
  const person = people.find(id);
  const invitation = people.newCode(id, "person");
  sendJson(response, 201, {
    person: person && status(people, person),
    invitation,
  });
}

function signOut({ events, responses, response }: Context, device: string) {
  responses.end(device, response);
  events.signedOut(device);
}

async function handlePerson(context: Context, person: Person) {
  const { people, events, self, request, response } = context;
  if (person.id !== self.id) requireOwner(self);

  if (request.method === "PATCH") {
    people.rename(person.id, personName(people, record(await readJson(request)).name, person.id));
    return sendJson(response, 200, overview(context));
  }
  if (request.method !== "DELETE") throw methodNotAllowed();
  if (person.owner) throw new HttpError(409, "owner_stays", "The owner cannot leave the server");

  const devices = people.devices(person.id);
  people.remove(person.id);
  for (const { id } of devices) signOut(context, id);
  await events.left(person);
  sendEmpty(response, 204);
}

function handleDevices(context: Context, person: Person, device: string | undefined) {
  const { people, self, request, response } = context;
  if (person.id !== self.id) requireOwner(self);

  if (device) {
    if (request.method !== "DELETE") throw methodNotAllowed();
    if (!people.removeDevice(person.id, device))
      throw new HttpError(404, "not_found", "Device was not found");
    signOut(context, device);
    return sendEmpty(response, 204);
  }
  if (request.method === "GET")
    return sendJson(response, 200, {
      devices: people.devices(person.id).map((item) => ({
        ...item,
        current: item.id === context.device,
      })),
    });
  if (request.method !== "POST") throw methodNotAllowed();
  if (person.id !== self.id)
    throw new HttpError(403, "not_yours", "Only this person can add their own device");
  sendJson(response, 201, people.newCode(person.id, "device"));
}

export async function handlePeopleRequest(context: Context) {
  const route = path.exec(context.request.url ?? "");
  if (!route) return false;

  context.response.setHeader("cache-control", "no-store");
  const [, id, action, device] = route;
  if (!id) {
    await handleAll(context);
    return true;
  }

  const person = context.people.find(id);
  if (!person || (person.id !== context.self.id && !context.self.owner))
    throw new HttpError(404, "not_found", "Person was not found");
  if (action === "devices") handleDevices(context, person, device);
  else if (action && !device) handleInvitation(context, person);
  else if (!action) await handlePerson(context, person);
  else return false;
  return true;
}

function handleInvitation({ people, self, request, response }: Context, person: Person) {
  requireOwner(self);
  if (request.method !== "POST") throw methodNotAllowed();
  if (person.owner || people.devices(person.id).length)
    throw new HttpError(409, "already_joined", "This person has already joined");
  sendJson(response, 201, people.newCode(person.id, "person"));
}

export async function handleJoinRequest(
  people: People,
  events: PeopleEvents,
  request: IncomingMessage,
  response: ServerResponse,
) {
  if (request.url !== "/v1/join") return false;
  if (request.method !== "POST") throw methodNotAllowed();

  response.setHeader("cache-control", "no-store");
  const { code, device } = record(await readJson(request, 1024));
  const invitation = typeof code === "string" ? people.invited(code) : undefined;
  const used = new HttpError(
    404,
    "invalid_code",
    "This code has expired or was already used. Ask for a new one.",
  );
  if (typeof code !== "string" || !invitation) throw used;

  if (device === undefined) {
    sendJson(response, 200, {
      name: invitation.person.name,
      owner: people.find(ownerId)?.name,
      kind: invitation.kind,
    });
    return true;
  }

  const joined = people.join(code, label(device, 100));
  if (!joined) throw used;
  if (joined === "full")
    throw new HttpError(409, "devices_full", "Remove a device first, then try again");
  await events.joined(joined.person);
  sendJson(response, 201, {
    token: joined.token,
    person: joined.person,
  });
  return true;
}
