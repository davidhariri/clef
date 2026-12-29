export type ModelFile = {
  name: string;
  size: number;
  sha256: string;
  from?: {
    repository: string;
    revision: string;
  };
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
    repository: "mlx-community/gemma-4-12B-it-qat-OptiQ-4bit",
    revision: "625223a54b2ecae941d727df319b91dbcc4ba603",
    minimumMemoryGB: 128,
    contextWindow: 32_768,
    input: [
      "text",
      "image",
    ],
    files: [
      {
        name: "chat_template.jinja",
        size: 18_683,
        sha256: "ae53464bf3be25802b3a5b37def7fd89667067d7577049b3b2d74c4d8de4c6d4",
      },
      {
        name: "config.json",
        size: 71_883,
        sha256: "10c3765fec68c1cd13e6b67dd968468fa71c0e66f33b4c8003d9e7565f68b209",
      },
      {
        name: "generation_config.json",
        size: 260,
        sha256: "a8349d9bd64cc5841297fcb5002f0fdc4749c473c8f1b10ea337f9ce4ee7014e",
      },
      {
        name: "model-00001-of-00002.safetensors",
        size: 5_367_057_485,
        sha256: "515896784d9237ed8545ee2668eb886f665b075abe8ae50dc70f10cf173763c1",
      },
      {
        name: "model-00002-of-00002.safetensors",
        size: 3_532_148_007,
        sha256: "0bea2433d5812dbb20fddc75b4adaa2d33a964420209eabefef94579048b0457",
      },
      {
        name: "model.safetensors.index.json",
        size: 129_478,
        sha256: "62d43537384d711cd4af06295524cb92e1f6d3f3df7fdfbcbcb2628ea5d0f08d",
      },
      {
        name: "optiq/optiq_vision.safetensors",
        size: 104_760_992,
        sha256: "e8649d38ae7b79f19c0fb4d6a7b2dc2ab50da5c072a22bc7a49b1208246ccbd3",
      },
      {
        name: "processor_config.json",
        size: 868,
        sha256: "016a1db9c4f41ea0c61919c46855ea5e7c45c6e4ae4bfbedfb5b6bed79a2fe92",
        from: {
          repository: "mlx-community/gemma-4-12B-it-4bit",
          revision: "73bcf09092aa277861d5a191b989b666f7f32e8f",
        },
      },
      {
        name: "tokenizer.json",
        size: 32_169_626,
        sha256: "cc8d3a0ce36466ccc1278bf987df5f71db1719b9ca6b4118264f45cb627bfe0f",
      },
      {
        name: "tokenizer_config.json",
        size: 2_780,
        sha256: "113b1b1773839fe736d09a3c80a63a3877c0ae1321726f56c8bb6c7cb1943710",
      },
    ],
  },
];

export function modelSize(model: LocalModel) {
  return model.files.reduce((total, { size }) => total + size, 0);
}
