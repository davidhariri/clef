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
    files: [],
  },
];

export function modelSize(model: LocalModel) {
  return model.files.reduce((total, { size }) => total + size, 0);
}
