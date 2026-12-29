import {
  type AssistantMessage,
  type AssistantMessageEvent,
  appendAssistantMessageDiagnostic,
  lazyStream,
  type Message,
  type Provider,
} from "@earendil-works/pi-ai";
import { logWarning } from "../log/index.ts";

const diagnostic = "clef.outputRate";
const minimumDeltaSpanMs = 1;

export function measureModelTiming(provider: Provider): Provider {
  return {
    ...provider,
    streamSimple(model, context, options) {
      const request = {
        ...context,
        messages: context.messages.map(withoutTiming),
      };

      return lazyStream(model, async () =>
        timedEvents(
          provider.streamSimple(model, request, options),
          [
            "ollama",
            "local",
          ].includes(model.provider)
            ? undefined
            : options?.apiKey,
        ),
      );
    },
  };
}

function withoutTiming(message: Message): Message {
  if (message.role !== "assistant" || !message.diagnostics) {
    return message;
  }

  const { diagnostics, ...rest } = message;
  const other = diagnostics.filter((item) => item.type !== diagnostic);
  return other.length
    ? {
        ...rest,
        diagnostics: other,
      }
    : rest;
}

async function* timedEvents(events: AsyncIterable<AssistantMessageEvent>, apiKey?: string) {
  let first: number | undefined;
  let deltaSpanMs = 0;
  let thinking = false;

  for await (const event of events) {
    if ("delta" in event && event.delta) {
      const now = performance.now();
      first ??= now;
      deltaSpanMs = now - first;
      thinking ||= event.type === "thinking_delta";
    } else if (event.type === "done") {
      const message = {
        ...event.message,
      };
      const elapsed =
        first !== undefined && deltaSpanMs >= minimumDeltaSpanMs ? performance.now() - first : 0;
      const speed = outputRate(message, elapsed, thinking);
      appendAssistantMessageDiagnostic(message, {
        type: diagnostic,
        timestamp: Date.now(),
        details: speed
          ? {
              tokensPerSecond: speed,
            }
          : {},
      });

      yield {
        ...event,
        message,
      };
      continue;
    }

    yield event.type === "error" ? failure(event, apiKey) : event;
  }
}

function reportFailure({ provider, model, errorMessage }: AssistantMessage) {
  const status = errorMessage?.match(/\b[45]\d\d\b/)?.[0] ?? "no HTTP status";
  logWarning(`Reply failed with ${provider}/${model}: ${status}`);
}

function failure(
  event: Extract<
    AssistantMessageEvent,
    {
      type: "error";
    }
  >,
  apiKey?: string,
) {
  if (event.reason === "error") reportFailure(event.error);
  if (!apiKey || !event.error.errorMessage) return event;

  return {
    ...event,
    error: {
      ...event.error,
      errorMessage: event.error.errorMessage.replaceAll(apiKey, "[redacted]"),
    },
  };
}

function outputRate(message: AssistantMessage, elapsedMs: number, thinking: boolean) {
  const { output, reasoning } = message.usage;
  const hiddenReasoning = reasoning && (!thinking || message.api === "openai-responses");
  if (
    hiddenReasoning ||
    !Number.isSafeInteger(output) ||
    output <= 1 ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs < minimumDeltaSpanMs
  ) {
    return;
  }

  return ((output - 1) * 1000) / elapsedMs;
}

export function modelTiming(message: AssistantMessage, turnStart?: number) {
  const timing = message.diagnostics?.find((item) => item.type === diagnostic);
  if (!timing || message.stopReason === "error" || message.stopReason === "aborted") {
    return {};
  }

  const speed = timing.details?.tokensPerSecond;
  const result: {
    tokensPerSecond?: number;
    turnLatencyMs?: number;
  } = {};
  if (typeof speed === "number" && Number.isFinite(speed) && speed > 0) {
    result.tokensPerSecond = speed;
  }

  if (turnStart !== undefined && message.stopReason !== "toolUse" && timing.timestamp > turnStart) {
    result.turnLatencyMs = timing.timestamp - turnStart;
  }

  return result;
}
