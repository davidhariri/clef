export type ModelFile = {
  name: string;
  size: number;
  sha256: string;
};

export type LocalModel = {
  id: string;
  name: string;
  repository: string;
  revision: string;
  minimumMemoryGB: number;
  contextWindow: number;
  input: ("text" | "image")[];
  files: ModelFile[];
};

export const registry: LocalModel[] = [
  {
    id: "gemma-4-12b",
    name: "Gemma 4 12B",
    repository: "mlx-community/gemma-4-12B-it-4bit",
    revision: "73bcf09092aa277861d5a191b989b666f7f32e8f",
    minimumMemoryGB: 16,
    contextWindow: 32_768,
    input: [
      "text",
      "image",
    ],
    files: [
      {
        name: "chat_template.jinja",
        size: 17_466,
        sha256: "36e3a42e5cf14cd0020e72d92e1fdd9970f59b82170e421f0cbe1bb42bead3f0",
      },
      {
        name: "config.json",
        size: 5_415,
        sha256: "fbc1c1cb48ed86ec98482b2d41f5a03d3991aba74b7c29a93d430761e6518a38",
      },
      {
        name: "generation_config.json",
        size: 260,
        sha256: "a8349d9bd64cc5841297fcb5002f0fdc4749c473c8f1b10ea337f9ce4ee7014e",
      },
      {
        name: "model-00001-of-00002.safetensors",
        size: 5_351_756_584,
        sha256: "0d58feed0c98a69c07317b4481aeae5ab2785f12a496ea96ab24c4842808de78",
      },
      {
        name: "model-00002-of-00002.safetensors",
        size: 1_389_282_927,
        sha256: "5b00a1bcb596ce6e827b4cdea6ecf2a0f35bb01306eb87c1ea4b3bcde36c7755",
      },
      {
        name: "model.safetensors.index.json",
        size: 135_329,
        sha256: "9ac99e7a6cf3e4d40eb8df01644fe9c04036ace94f3389df35db9d9449758516",
      },
      {
        name: "processor_config.json",
        size: 868,
        sha256: "016a1db9c4f41ea0c61919c46855ea5e7c45c6e4ae4bfbedfb5b6bed79a2fe92",
      },
      {
        name: "tokenizer.json",
        size: 32_169_626,
        sha256: "cc8d3a0ce36466ccc1278bf987df5f71db1719b9ca6b4118264f45cb627bfe0f",
      },
      {
        name: "tokenizer_config.json",
        size: 2_719,
        sha256: "fc1384a911d2c9860ac07bc3ceafff20bff26695991744b7dbe5e1e4522bfa57",
      },
    ],
  },
];

export function modelSize(model: LocalModel) {
  return model.files.reduce((total, { size }) => total + size, 0);
}
