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
import { sendMessageName } from "./send-message.ts";
import { greetingSignal, isGreeting, userContent } from "./snapshot.ts";

export const reportKey = "clef:helper-report\n";

export const agentMessageKey = "clef:agent-message\n";

export const connectedKey = "clef:connected\n";

export const reactionKey = "clef:reaction\n";

export const agentAnswerKey = "clef:agent-answer\n";

export const helperToolName = "helper";

export const messageAgentName = "message_agent";

export const listAgentsName = "list_agents";

const answerDirectly: Record<string, string> = {
  [messageAgentName]:
    "Not needed. Write your answer as your normal reply now. It goes to the agent that asked by itself.",
  [helperToolName]: "Do this part yourself, then write your answer as your normal reply.",
};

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

async function currentRequest(harness: Harness, id: ConversationId) {
  const live = await harness.snapshot(LiveDoc, id, context);
  const input = live?.run?.inputs.at(-1);
  if (input === undefined) return;

  const submission = await harness.submission(input, context);
  return (await submission?.status(context))?.requestId;
}

export async function isGreetingRunning(harness: Harness, id: ConversationId) {
  return (await currentRequest(harness, id)) === greetingRequestId(id);
}

export function privateInputExtension(harness: Harness) {
  return defineExtension({
    name: "greetings",
    hooks: [
      hook(GenerationTask, {
        beforeRequest({ messages }) {
          const user = messages.findLast((message) => message.role === "user");
          if (!user || !isGreeting(user)) return;

          const withoutTools = messages.map((message) =>
            message.role === "system" && message.toolsAdded
              ? {
                  ...message,
                  toolsAdded: [],
                }
              : message,
          );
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
              ...withoutTools,
            ],
          };
        },
      }),
      hook(ToolTask, {
        async beforeTool(call, { conversationId }) {
          const request = await currentRequest(harness, conversationId);
          const blocked = request?.startsWith(agentMessageKey) && answerDirectly[call.name];
          if (blocked)
            return {
              block: blocked,
            };

          const report = request?.startsWith(reportKey);
          const answersHelper = call.name === helperToolName && call.arguments.action === "send";
          if (report && (answersHelper || call.name === sendMessageName)) return undefined;

          if (report || request === greetingRequestId(conversationId)) {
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
