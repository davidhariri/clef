import type { ImageModel, ImagesFunction } from "@earendil-works/pi-ai";

export const imageModel: ImageModel<"openai-images"> = {
  type: "image",
  id: "gpt-image-2.6-flare",
  name: "GPT Image 2.6 Flare",
  provider: "openai",
  api: "openai-images",
  baseUrl: "https://api.openai.com/v1",
  input: [
    "text",
  ],
  output: [
    "image",
  ],
  cost: {
    input: 5,
    output: 30,
    imageOutput: 30,
    cacheRead: 1.25,
    cacheWrite: 0,
  },
};

const responseLimit = 1_500_000;

async function readImage(response: Response) {
  if (
    response.status !== 200 ||
    !response.body ||
    response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
    Number(response.headers.get("content-length")) > responseLimit
  ) {
    await response.body?.cancel();
    throw new Error("Image generation failed");
  }

  const reader = response.body.getReader();
  const bytes = Buffer.allocUnsafe(responseLimit);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > responseLimit) throw new Error("Image response is too large");
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }

  const { data } = JSON.parse(bytes.toString("utf8", 0, size));
  if (!Array.isArray(data) || data.length !== 1 || typeof data[0]?.b64_json !== "string") {
    throw new Error("Missing image");
  }
  return data[0].b64_json as string;
}

export const generateImages: ImagesFunction = async (model, { input }, options) => {
  const prompt = input[0];
  if (model.id !== imageModel.id || prompt?.type !== "text" || !options?.apiKey) {
    throw new Error("Image generation unavailable");
  }

  const response = await fetch(`${imageModel.baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: imageModel.id,
      prompt: prompt.text,
      n: 1,
      quality: "low",
      size: "1024x1024",
      output_format: "jpeg",
      output_compression: 85,
    }),
    redirect: "error",
    signal: options.signal ?? null,
  });

  return {
    api: model.api,
    provider: model.provider,
    model: model.id,
    output: [
      {
        type: "image",
        mimeType: "image/jpeg",
        data: await readImage(response),
      },
    ],
    stopReason: "stop",
    timestamp: Date.now(),
  };
};
