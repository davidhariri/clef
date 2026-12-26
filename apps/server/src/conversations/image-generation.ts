import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  defineDocFamily,
  defineTask,
  type Harness,
  type Registry,
  type TaskId,
} from "@earendil-works/pi-durable";
import { HttpError } from "../http/index.ts";
import { boundedJPEG } from "./attachments.ts";
import type { Catalog } from "./catalog.ts";
import { imageModel } from "./openai-images.ts";

const imageRequests = defineDocFamily<
  {
    claimed: boolean;
  },
  null
>({
  kind: "clef.imageRequests",
  version: 1,
  scope: "session",
  checkpointWhen: () => false,
  family: true,
  initial: () => ({
    claimed: false,
  }),
});

type ImageRequest = {
  prompt: string;
  signal: AbortSignal;
  taskId?: TaskId<null>;
  bytes?: Buffer;
};

async function render(models: Models, request: ImageRequest, signal: AbortSignal) {
  const result = await models.generateImages(
    imageModel,
    {
      input: [
        {
          type: "text",
          text: request.prompt,
        },
      ],
    },
    {
      signal: AbortSignal.any([
        request.signal,
        signal,
        AbortSignal.timeout(120_000),
      ]),
    },
  );
  const image = result.output[0];
  if (result.stopReason !== "stop" || image?.type !== "image" || image.mimeType !== "image/jpeg")
    return;

  const bytes = Buffer.from(image.data, "base64");
  return boundedJPEG(bytes) && bytes.toString("base64") === image.data ? bytes : undefined;
}

export function installImageGeneration(harness: Harness, registry: Registry, catalog: Catalog) {
  let active: ImageRequest | undefined;
  const task = defineTask<
    null,
    {
      phase: "generate";
    },
    null
  >({
    name: "clef.image",
    version: 1,
    initial: () => ({
      phase: "generate",
    }),
    phases: {
      async generate(_, runtime, context) {
        const request = active;
        if (request?.taskId === runtime.taskId && !request.signal.aborted) {
          const bytes = await render(runtime.models, request, runtime.signal);
          if (bytes) request.bytes = bytes;
        }

        await runtime.commit(
          () => ({
            status: "terminal",
            outcome:
              request?.taskId === runtime.taskId && request.bytes
                ? {
                    status: "completed",
                    result: null,
                  }
                : {
                    status: "failed",
                    error: {
                      message: "Image unavailable",
                    },
                  },
          }),
          context,
        );
      },
    },
    async abort(_, runtime, context) {
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: {
            status: "aborted",
          },
        }),
        context,
      );
    },
  });
  registry.install({
    name: "images",
    tasks: [
      task,
    ],
  });

  return async (id: string, key: string, prompt: string, signal: AbortSignal) => {
    const conversation = await catalog.get(id);
    if (!conversation) throw new HttpError(404, "not_found", "Conversation was not found");
    if (active) throw new HttpError(409, "image_busy", "An image is already in progress");

    const request: ImageRequest = {
      prompt,
      signal,
    };
    active = request;
    try {
      const taskId = await conversation.commit(async (tx) => {
        if (!(await catalog.canGenerateImage(tx, conversation.id))) {
          throw new HttpError(409, "image_unavailable", "Image generation is unavailable");
        }

        const receipt = await tx.doc(imageRequests, key, null);
        if (receipt.claimed) throw new HttpError(409, "duplicate_image", "Already requested");
        receipt.claimed = true;

        signal.throwIfAborted();
        request.taskId = await tx.createTask(task, null, {
          ownership: {
            kind: "conversation",
          },
          background: true,
        });
        return request.taskId;
      }, BACKGROUND_CONTEXT);

      const result = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
      if (result.state.outcome.status !== "completed" || !request.bytes) {
        throw new HttpError(502, "image_failed", "Could not generate an image");
      }
      return request.bytes;
    } finally {
      active = undefined;
    }
  };
}
