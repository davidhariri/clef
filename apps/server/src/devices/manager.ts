import { randomUUID } from "node:crypto";
import { type Capability, type Device, deviceStore } from "./store.ts";

export type DeviceRequest = {
  id: string;
  read: Capability;
  from?: string;
  to?: string;
};

export const failures = [
  "denied",
  "locked",
  "unavailable",
  "tooLarge",
] as const;
export type Failure = (typeof failures)[number];

export type Answer =
  | {
      data: Record<string, unknown>;
    }
  | {
      error: Failure;
    };

type Question = Omit<DeviceRequest, "id"> & {
  device?: string;
};

type Listener = {
  send(request: DeviceRequest): void;
  end(): void;
};

type Pending = {
  agent: string;
  request: DeviceRequest;
  installations: string[];
  sentTo?: string;
  finish(device: string, answer: Answer): void;
};

export type DeviceManager = ReturnType<typeof openDevices>;

function sameName(first: string, second: string) {
  return (
    first.localeCompare(second, "en", {
      sensitivity: "base",
    }) === 0
  );
}

export function openDevices(directory: string, isAgent: (id: string) => boolean, patience: number) {
  const store = deviceStore(directory);
  const listeners = new Map<string, Listener>();
  const pending = new Map<string, Pending>();

  function deliver(waiting: Pending) {
    const installation = waiting.installations.find((candidate) => listeners.has(candidate));
    if (!installation || waiting.sentTo) return;

    waiting.sentTo = installation;
    listeners.get(installation)?.send(waiting.request);
  }

  function candidates(agent: string, sender: string | undefined, { read, device }: Question) {
    const granted = store.granted(agent).filter(({ capability }) => capability === read);
    if (!granted.length)
      throw new Error(
        `The user has not let you read ${read} on any device. They can turn it on in Agent Settings, under Apple data, on the device that has it.`,
      );

    const named = device ? granted.filter(({ name }) => sameName(name, device)) : granted;
    if (!named.length)
      throw new Error(
        `No such device. You can read ${read} on: ${granted.map(({ name }) => name).join(", ")}.`,
      );
    return named.toSorted(
      (first, second) =>
        Number(second.installation === sender) - Number(first.installation === sender),
    );
  }

  function disconnected(installation: string) {
    for (const waiting of pending.values()) {
      if (waiting.sentTo !== installation) continue;
      delete waiting.sentTo;
      deliver(waiting);
    }
  }

  return {
    isAgent,
    allow: store.allow,
    allowed: store.allowed,
    forget: store.forget,
    available(agent: string) {
      const devices = new Map<
        string,
        Omit<Device, "installation"> & {
          read: Capability[];
        }
      >();
      for (const { installation, name, kind, capability } of store.granted(agent)) {
        const device = devices.get(installation) ?? {
          name,
          kind,
          read: [],
        };
        device.read.push(capability);
        devices.set(installation, device);
      }
      return [
        ...devices.values(),
      ];
    },
    listen(installation: string, listener: Listener) {
      listeners.get(installation)?.end();
      listeners.set(installation, listener);
      disconnected(installation);
      for (const waiting of pending.values()) deliver(waiting);

      return () => {
        if (listeners.get(installation) !== listener) return;
        listeners.delete(installation);
        disconnected(installation);
      };
    },
    ask(
      agent: string,
      sender: string | undefined,
      question: Question,
      signal: AbortSignal | undefined,
    ) {
      const devices = candidates(agent, sender, question);
      const { device: _, ...asked } = question;
      const id = randomUUID();

      return new Promise<{
        device: Pick<Device, "name" | "kind">;
        answer: Answer;
      }>((resolve, reject) => {
        function settle() {
          pending.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
        }

        function cancel() {
          settle();
          reject(signal?.reason);
        }

        const timer = setTimeout(() => {
          settle();
          reject(
            new Error(
              `${devices.map(({ name }) => name).join(" and ")} did not answer. Homeward has to be open there. Ask the user to open it and try again, or go on without it.`,
            ),
          );
        }, patience);
        const waiting: Pending = {
          agent,
          request: {
            id,
            ...asked,
          },
          installations: devices.map(({ installation }) => installation),
          finish(installation, answer) {
            const device = devices.find((item) => item.installation === installation);
            if (!device) return;
            settle();
            resolve({
              device,
              answer,
            });
          },
        };
        if (signal?.aborted) return cancel();
        signal?.addEventListener("abort", cancel);
        pending.set(id, waiting);
        deliver(waiting);
      });
    },
    answer(installation: string, id: string, answer: Answer) {
      const waiting = pending.get(id);
      if (waiting?.sentTo !== installation) return false;

      const allowed = store.allowed(installation, waiting.agent).includes(waiting.request.read);
      waiting.finish(
        installation,
        allowed
          ? answer
          : {
              error: "denied",
            },
      );
      return true;
    },
    remove(installation: string) {
      store.remove(installation);
      listeners.get(installation)?.end();
    },
    close() {
      for (const listener of listeners.values()) listener.end();
      store.close();
    },
  };
}
