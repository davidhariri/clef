import { defineDoc, type SubmissionId } from "@earendil-works/pi-durable";
import { HttpError } from "../http/index.ts";

export type RoutineInput = {
  prompt: string;
  intervalMinutes: number;
  dailyTime?: string;
  timeZone?: string;
  script?: string;
};

export type RoutineDraft = RoutineInput & {
  id: string;
};

export type Routine = RoutineDraft & {
  draftInput?: SubmissionId;
  localTime?: true;
  agent: string;
  nextAt: number | null;
  installation?: string;
  lastAt?: number;
  requestId?: string;
  status?: "busy" | "unavailable" | "skip" | "scriptError" | "outputLimit" | "timeout" | "error";
};

export type RoutineState = {
  items: Routine[];
  deleted: string[];
};

export const routineState = defineDoc<RoutineState>({
  kind: "clef.routines",
  version: 1,
  scope: "session",
  checkpointWhen: () => false,
  initial: () => ({
    items: [],
    deleted: [],
  }),
});

function sameSchedule(item: Routine, change: RoutineDraft) {
  return (
    item.prompt === change.prompt &&
    item.intervalMinutes === change.intervalMinutes &&
    item.dailyTime === change.dailyTime &&
    (item.localTime ? undefined : item.timeZone) === change.timeZone
  );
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
    (!draftInput || (item.draftInput === draftInput && item.nextAt === null))
  )
    return;
  if (state.deleted.includes(change.id) || state.items.some((entry) => entry.id === change.id)) {
    throw new HttpError(409, "routine_conflict", "Use a new routine ID");
  }
  if (
    draftInput &&
    own.some((entry) => entry.draftInput === draftInput || sameSchedule(entry, change))
  ) {
    throw new Error(
      "A routine already exists. Check Agent Settings → Routines. Do not draft another.",
    );
  }
  if (own.length >= 16) {
    throw new HttpError(409, "routine_limit", "Use up to 16 routines per agent");
  }

  state.items.push({
    ...change,
    ...(draftInput && {
      draftInput,
    }),
    agent,
    nextAt: null,
  });
}
