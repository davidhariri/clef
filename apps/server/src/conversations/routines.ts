import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  ConversationBusy,
  type ConversationId,
  type Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import type { Preflight } from "../coding/index.ts";
import { HttpError } from "../http/index.ts";
import type { Notifications } from "../notifications/index.ts";
import { busy, type Catalog } from "./catalog.ts";
import {
  createRoutine,
  type Routine,
  type RoutineDraft,
  type RoutineState,
  routineState,
} from "./routine-state.ts";
import { routineTools } from "./routine-tools.ts";
import type { Mutate } from "./service.ts";
import { userContent } from "./snapshot.ts";

type Toggle = {
  id: string;
  enabled: boolean;
  confirmScript?: boolean;
  timeZone?: string;
  installation?: string;
};

type Change =
  | RoutineDraft
  | Toggle
  | {
      id: string;
    };

function nextRun(item: Routine, now: number) {
  if (!item.dailyTime) return now + item.intervalMinutes * 60_000;
  const { timeZone, dailyTime: plainTime } = item;
  if (!timeZone)
    throw new HttpError(400, "invalid_time_zone", "Set a timeZone to enable this routine");

  const date = Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  const time = {
    timeZone,
    plainTime,
  };
  const today = date.toZonedDateTime(time).epochMilliseconds;
  if (today > now) return today;
  return date.add("P1D").toZonedDateTime(time).epochMilliseconds;
}

function update(state: RoutineState, agent: string, change: Change) {
  if ("prompt" in change) return createRoutine(state, agent, change);

  const item = state.items.find((entry) => entry.id === change.id && entry.agent === agent);
  if (!item) throw new HttpError(404, "not_found", "Routine was not found");
  if (!("enabled" in change)) {
    state.items.splice(state.items.indexOf(item), 1);
    state.deleted.push(item.id);
    return;
  }

  toggleRoutine(item, change);
}

function toggleRoutine(item: Routine, change: Toggle) {
  if (
    change.timeZone &&
    (!change.enabled || !item.dailyTime || (item.timeZone && item.timeZone !== change.timeZone))
  ) {
    throw new HttpError(
      400,
      "invalid_time_zone",
      "Only set timeZone when enabling a local daily routine",
    );
  }

  if (change.enabled && item.script && !change.confirmScript) {
    throw new HttpError(400, "confirm_script", "Confirm that the preflight can run on this server");
  }

  if (!change.enabled) {
    item.nextAt = null;
    delete item.installation;
  } else if (item.nextAt === null) {
    if (change.timeZone && !item.timeZone) {
      item.timeZone = change.timeZone;
      item.localTime = true;
    }
    item.nextAt = nextRun(item, Date.now());
    if (change.installation) item.installation = change.installation;
  }
}

export function routines(
  harness: Harness,
  storage: Storage,
  catalog: Catalog,
  mutate: Mutate,
  preflight: Preflight,
  push: Notifications,
) {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let active:
    | {
        item: Routine;
        controller: AbortController;
      }
    | undefined;
  let closed = false;
  let changed = false;

  async function items() {
    return (await harness.snapshot(routineState, context))?.items ?? [];
  }

  async function statusOf({ agent, requestId, status, id }: Routine) {
    if (!requestId || status) return status;

    const submission = await storage.submissionByRequest(
      Number(agent) as ConversationId,
      requestId,
      context,
    );
    return submission?.status ?? (active?.item.id === id ? "checking" : "interrupted");
  }

  async function describe(routine: Routine) {
    const { agent, requestId, status, installation, draftInput, localTime, ...item } = routine;
    return {
      ...item,
      status: await statusOf(routine),
    };
  }

  function cancel(agent: string, id?: string) {
    if (active?.item.agent === agent && (!id || id === active.item.id)) active.controller.abort();
  }

  async function claim(item: Routine) {
    return harness.commit(async (tx) => {
      const current = (await tx.doc(routineState)).items.find(
        (entry) => entry.id === item.id && entry.agent === item.agent,
      );
      const now = Date.now();
      if (!current || current.nextAt === null || current.nextAt > now || closed) return;

      current.nextAt = nextRun(current, now);
      current.lastAt = now;
      current.requestId = `clef:routine\n${randomUUID()}`;
      delete current.status;
      return current.requestId;
    }, context);
  }

  async function ready(agent: string) {
    const conversation = await catalog.forInput(agent);
    if (!conversation) throw new HttpError(404, "not_found", "Conversation was not found");
    if (await harness.commit((tx) => busy(tx, conversation.id, true), context)) return;
    return conversation;
  }

  async function submit(item: Routine, requestId: string, signal: AbortSignal) {
    const conversation = await ready(item.agent);
    if (!conversation) return "busy" as const;
    if (signal.aborted) return;

    const offset = item.timeZone
      ? Temporal.Instant.fromEpochMilliseconds(Date.now()).toZonedDateTimeISO(item.timeZone)
          .offsetNanoseconds / 60_000_000_000
      : 0;
    const submission = await conversation.submit(
      {
        type: "input",
        content: userContent(`Routine: ${item.prompt}`, offset),
        requestId,
        whenBusy: "reject",
      },
      context,
    );
    if (item.installation) push.watch(submission, item.installation);
    return undefined;
  }

  async function execute(item: Routine, requestId: string, signal: AbortSignal) {
    if (item.script) {
      const conversation = await mutate(item.agent, () => ready(item.agent));
      if (!conversation) return "busy" as const;
      const result = await preflight(conversation.id, item.script, signal);
      if (result !== "pass") return result;
    }

    return mutate(item.agent, () => submit(item, requestId, signal));
  }

  function failure(error: unknown): Routine["status"] {
    if (error instanceof ConversationBusy) return "busy";
    if (error instanceof HttpError && error.code === "model_unavailable") return "unavailable";
    return "error";
  }

  async function run(item: Routine) {
    const controller = new AbortController();
    active = {
      item,
      controller,
    };
    try {
      const requestId = await mutate(item.agent, () => claim(item));
      if (!requestId || controller.signal.aborted) return;

      const status = await execute(item, requestId, controller.signal).catch(failure);
      if (!status || controller.signal.aborted) return;

      await harness.commit(async (tx) => {
        const current = (await tx.doc(routineState)).items.find(
          (entry) => entry.requestId === requestId,
        );
        if (current) current.status = status;
      }, context);
    } finally {
      active = undefined;
    }
  }

  async function earliest() {
    let next: Routine | undefined;
    for (const item of await items()) {
      if (item.nextAt !== null && item.nextAt < (next?.nextAt ?? Infinity)) next = item;
    }
    return next;
  }

  async function tick() {
    while (!closed) {
      changed = false;
      const next = await earliest();
      if (!next?.nextAt || closed) return;

      const delay = next.nextAt - Date.now();
      if (delay > 0) {
        timer = setTimeout(wake, Math.min(delay, 60_000));
        return;
      }

      await run(next);
    }
  }

  function wake() {
    if (closed) return;
    if (running !== undefined) {
      changed = true;
      return;
    }
    clearTimeout(timer);
    running = tick()
      .catch(() => {
        if (!closed) timer = setTimeout(wake, 60_000);
        console.warn("Routine scheduler unavailable");
      })
      .finally(() => {
        running = undefined;
        if (changed) wake();
      });
  }

  return {
    extension: routineTools(storage, catalog.has, statusOf),
    start: wake,
    cancel,
    async close() {
      closed = true;
      clearTimeout(timer);
      active?.controller.abort();
      await running;
    },
    async list(agent: string, change?: Change) {
      return mutate(agent, async () => {
        if (!catalog.has(agent))
          throw new HttpError(404, "not_found", "Conversation was not found");
        if (change) {
          await harness.commit(
            async (tx) => update(await tx.doc(routineState), agent, change),
            context,
          );
          if (!("prompt" in change) && !("enabled" in change && change.enabled))
            cancel(agent, change.id);
          wake();
        }

        const visible = (await items()).filter((item) => item.agent === agent);
        return Promise.all(visible.map(describe));
      });
    },
  };
}
