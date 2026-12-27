import { defineDoc, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { HttpError } from "../http/index.ts";

export type RoutineInput = {
  name?: string;
  prompt: string;
  intervalMinutes: number;
  dailyTime?: string;
  timeZone?: string;
  script?: string;
};

export type RoutineDraft = RoutineInput & {
  id: string;
};

export type RunStatus =
  | "checking"
  | "queued"
  | "done"
  | "skip"
  | "stopped"
  | "interrupted"
  | "unavailable"
  | "scriptError"
  | "outputLimit"
  | "timeout"
  | "error";

type LegacyStatus = "busy";

export type Routine = RoutineDraft & {
  draftInput?: SubmissionId;
  localTime?: true;
  agent: string;
  nextAt: number | null;
  installation?: string;
  lastAt?: number;
  requestId?: string;
  status?: RunStatus | LegacyStatus;
  approvedScript?: string;
  task?: TaskId<null>;
  run?: {
    id: string;
    task: TaskId<null>;
    checked?: true;
    sent?: true;
  };
  history?: {
    at: number;
    status: RunStatus;
  }[];
};

export type RoutineState = {
  items: Routine[];
  deleted: string[];
};

export const routineState = defineDoc<RoutineState>({
  kind: "clef.routines",
  version: 1,
  scope: "session",
  checkpointWhen: (_, __, { deltasSinceBase }) => deltasSinceBase >= 256,
  initial: () => ({
    items: [],
    deleted: [],
  }),
});

const maximumHistory = 20;
const maximumDeleted = 256;

export function routineName({ name, prompt }: Pick<RoutineInput, "name" | "prompt">) {
  if (name) return name;
  const line = prompt.split("\n", 1)[0] ?? "";
  return line.length <= 60 ? line : `${line.slice(0, 60).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

export function needsApproval(item: Routine) {
  return item.script !== undefined && item.script !== item.approvedScript;
}

export function nextRun(item: RoutineInput, now: number) {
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

export function finishRun(item: Routine | undefined, id: string, status: RunStatus) {
  if (item?.run?.id !== id) return;
  delete item.run;
  item.status = status;
  item.history = [
    {
      at: item.lastAt ?? 0,
      status,
    },
    ...(item.history ?? []),
  ].slice(0, maximumHistory);
}

function sameSchedule(item: Routine, change: RoutineDraft) {
  return (
    item.prompt === change.prompt &&
    item.intervalMinutes === change.intervalMinutes &&
    item.dailyTime === change.dailyTime &&
    (item.localTime ? undefined : item.timeZone) === change.timeZone
  );
}

export function removeRoutine(state: RoutineState, id: string) {
  state.items = state.items.filter((item) => item.id !== id);
  state.deleted = [
    ...state.deleted,
    id,
  ].slice(-maximumDeleted);
}

export function findRoutine(state: RoutineState, agent: string, id: string) {
  const item = state.items.find((entry) => entry.id === id && entry.agent === agent);
  if (!item) throw new HttpError(404, "not_found", "Routine was not found");
  return item;
}

export function createRoutine(
  state: RoutineState,
  agent: string,
  change: RoutineDraft,
  draftInput?: SubmissionId,
) {
  const own = state.items.filter((entry) => entry.agent === agent);
  const item = own.find((entry) => entry.id === change.id);
  if (
    item &&
    sameSchedule(item, change) &&
    item.script === change.script &&
    item.name === change.name
  )
    return;
  if (state.deleted.includes(change.id) || state.items.some((entry) => entry.id === change.id)) {
    throw new HttpError(409, "routine_conflict", "Use a new routine ID");
  }
  if (draftInput && own.some((entry) => sameSchedule(entry, change))) {
    throw new Error("This routine already exists. List routines and edit it instead.");
  }
  if (own.length >= 16) {
    throw new HttpError(409, "routine_limit", "Use up to 16 routines per agent");
  }

  const created: Routine = {
    ...change,
    ...(draftInput && {
      draftInput,
    }),
    agent,
    nextAt: null,
  };
  state.items.push(created);
  return state.items.at(-1);
}
