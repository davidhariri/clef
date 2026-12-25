import {
  type AssistantMessage,
  type AssistantMessageEvent,
  appendAssistantMessageDiagnostic,
  lazyStream,
  type Message,
  type Provider,
} from "@earendil-works/pi-ai";

const diagnostic = "clef.outputRate";
const minimumDeltaSpanMs = 1;

export function measureOutputRate(provider: Provider): Provider {
  return {
    ...provider,
    streamSimple(model, context, options) {
      const request = {
        ...context,
        messages: context.messages.map(withoutOutputRate),
      };

      return lazyStream(model, async () =>
        timedEvents(provider.streamSimple(model, request, options)),
      );
    },
  };
}

function withoutOutputRate(message: Message): Message {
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

async function* timedEvents(events: AsyncIterable<AssistantMessageEvent>) {
  let first: number | undefined;
  let deltaSpanMs = 0;
  let thinking = false;

  for await (const event of events) {
    if ("delta" in event && event.delta) {
      const now = performance.now();
      first ??= now;
      deltaSpanMs = now - first;
      thinking ||= event.type === "thinking_delta";
    } else if (event.type === "done" && first !== undefined && deltaSpanMs >= minimumDeltaSpanMs) {
      const message = {
        ...event.message,
      };
      recordOutputRate(message, performance.now() - first, thinking);

      yield {
        ...event,
        message,
      };
      continue;
    }

    yield event;
  }
}

function recordOutputRate(message: AssistantMessage, elapsedMs: number, thinking: boolean) {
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

  appendAssistantMessageDiagnostic(message, {
    type: diagnostic,
    timestamp: Date.now(),
    details: {
      tokensPerSecond: ((output - 1) * 1000) / elapsedMs,
    },
  });
}

export function outputRate(message: AssistantMessage) {
  if (
    message.stopReason === "error" ||
    message.stopReason === "aborted" ||
    message.usage.output <= 1
  ) {
    return {};
  }

  const rate = message.diagnostics?.find((item) => item.type === diagnostic);
  const value = rate?.details?.tokensPerSecond;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? {
        tokensPerSecond: value,
      }
    : {};
}
