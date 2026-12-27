import { HttpError } from "../http/index.ts";
import type { RoutineInput } from "./routine-state.ts";

export const routineIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fields = new Set([
  "name",
  "prompt",
  "intervalMinutes",
  "dailyTime",
  "timeZone",
  "script",
]);

function text(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 4096 ||
    value.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(value)
  ) {
    throw new HttpError(
      400,
      "invalid_routine",
      "Use 1 to 4096 characters for the prompt and optional script",
    );
  }
  return value;
}

function label(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 60 ||
    /[\p{Cc}\u2028\u2029\uD800-\uDFFF]/u.test(value)
  ) {
    throw new HttpError(400, "invalid_routine", "Use 1 to 60 characters on one line for the name");
  }
  return value.trim();
}

export function routineTimeZone(value: unknown) {
  const invalid = new HttpError(400, "invalid_time_zone", "Use an IANA time zone");
  if (typeof value !== "string" || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value))
    throw invalid;
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(value);
  } catch {
    throw invalid;
  }
  return value;
}

function dailySchedule(body: object, interval: number, allowLocal: boolean) {
  if (!("dailyTime" in body) && !("timeZone" in body)) return {};
  if (
    interval !== 1440 ||
    !("dailyTime" in body) ||
    typeof body.dailyTime !== "string" ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(body.dailyTime)
  ) {
    throw new HttpError(
      400,
      "invalid_daily_time",
      "For dailyTime use HH:mm and intervalMinutes 1440",
    );
  }
  if (allowLocal && !("timeZone" in body))
    return {
      dailyTime: body.dailyTime,
    };
  return {
    dailyTime: body.dailyTime,
    timeZone: routineTimeZone("timeZone" in body ? body.timeZone : undefined),
  };
}

export function routineInput(body: unknown, source: "http" | "tool"): RoutineInput {
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).some((name) => !fields.has(name)) ||
    !("prompt" in body) ||
    !("intervalMinutes" in body)
  ) {
    throw new HttpError(
      400,
      "invalid_routine",
      "Set prompt and intervalMinutes, with optional name, dailyTime, timeZone and script",
    );
  }

  const { intervalMinutes } = body;
  if (
    typeof intervalMinutes !== "number" ||
    !Number.isInteger(intervalMinutes) ||
    intervalMinutes < 15 ||
    intervalMinutes > 10080
  ) {
    throw new HttpError(400, "invalid_interval", "Use 15 to 10080 whole minutes");
  }

  return {
    ...dailySchedule(body, intervalMinutes, source === "tool"),
    ...("name" in body && {
      name: label(body.name),
    }),
    prompt: text(body.prompt).trim(),
    intervalMinutes,
    ...("script" in body
      ? {
          script: text(body.script),
        }
      : {}),
  };
}
