import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  defineExtension,
  GenerationTask,
  type Harness,
  hook,
  LiveDoc,
  ToolTask,
} from "@earendil-works/pi-durable";
import { greetingSignal, isGreeting, userContent } from "./snapshot.ts";

function greetingRequestId(id: ConversationId) {
  return `clef:greeting\n${id}`;
}

export async function submitGreeting(conversation: Conversation, utcOffsetMinutes: number) {
  const entries = await conversation.entries({}, 1, undefined, context);
  if (entries.items.length) return;

  await conversation.submit(
    {
      type: "input",
      content: [
        ...userContent("", utcOffsetMinutes),
        {
          type: "text",
          text: greetingSignal,
        },
      ],
      requestId: greetingRequestId(conversation.id),
    },
    context,
  );
}

export async function isGreetingRunning(harness: Harness, id: ConversationId) {
  const live = await harness.snapshot(LiveDoc, id, context);
  const input = live?.run?.inputs[0];
  if (input === undefined) return false;

  const submission = await harness.submission(input, context);
  return (await submission?.status(context))?.requestId === greetingRequestId(id);
}

export function greetingExtension(harness: Harness) {
  return defineExtension({
    name: "greetings",
    hooks: [
      hook(GenerationTask, {
        beforeRequest({ messages }) {
          const user = messages.findLast((message) => message.role === "user");
          if (!user || !isGreeting(user)) return;

          return {
            messages: [
              {
                role: "system",
                timestamp: 0,
                content: "",
                sections: {
                  greeting: `When you receive ${greetingSignal}, give a simple welcome and offer to help in one short line. Do not use tools or mention the signal, metadata, dates, or holidays.`,
                },
              },
              ...messages.map((message) =>
                message.role === "system" && message.toolsAdded
                  ? {
                      ...message,
                      toolsAdded: [],
                    }
                  : message,
              ),
            ],
          };
        },
      }),
      hook(ToolTask, {
        async beforeTool(_, { conversationId }) {
          if (await isGreetingRunning(harness, conversationId)) {
            return {
              block: "Tools are unavailable for this request",
            };
          }
          return undefined;
        },
      }),
    ],
  });
}
