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
    id: "qwen4-35b-a3b",
    name: "Qwen4 35B",
    repository: "mlx-community/Qwen4-35B-A3B-4bit-text",
    revision: "a273992c21ffb7ce7fdfd67c360a6497d5bb364f",
    minimumMemoryGB: 64,
    contextWindow: 32_768,
    input: [
      "text",
    ],
    files: [
      {
        name: "chat_template.jinja",
        size: 11_897,
        sha256: "33d8fe1cbc49b3320af4afe54b00b9cb14dbf26745e2284fa601bbf46eb958e0",
      },
      {
        name: "config.json",
        size: 4_273,
        sha256: "6c98d643d765f5629cde25220040d47a4deced089c567901e10e6a0b3f575f45",
      },
      {
        name: "generation_config.json",
        size: 201,
        sha256: "fd7aeda4b1c5c23c80381ab32a06bde66a1da9a0266a3ae75eff7395c83a09fc",
      },
      {
        name: "merges.txt",
        size: 3_600_846,
        sha256: "c816d8f77053cf52c4e3f7eca130460b3f6cc72c1eac31bb0251db38a86a75dd",
      },
      {
        name: "model-00001-of-00007.safetensors",
        size: 4_840_536_296,
        sha256: "5e92b2bce2d6d16b1109e88368a5a9719742e28a30ff00ebe3d8fa8715ffaa46",
      },
      {
        name: "model-00002-of-00007.safetensors",
        size: 5_040_107_375,
        sha256: "6394247eb54b945dd0d29cd29fc77a26573575d419c73c8b8075d63b89e89cbd",
      },
      {
        name: "model-00003-of-00007.safetensors",
        size: 5_309_039_490,
        sha256: "677267e5808516df50aacf7ea9b388156901aac6b70c77a781708c6fe4c421bd",
      },
      {
        name: "model-00004-of-00007.safetensors",
        size: 5_269_865_294,
        sha256: "cab1e494c925968c31be7502034576f4046c26e71fc23ee6f59a40063317c229",
      },
      {
        name: "model-00005-of-00007.safetensors",
        size: 5_266_925_558,
        sha256: "cce33105d02b5ce64e8d4d45ddda0e90c760be25c1c683255510d903691ba8c2",
      },
      {
        name: "model-00006-of-00007.safetensors",
        size: 5_249_237_216,
        sha256: "b5d7e2e6108abaa40c663dda2b61ea10a34e82e9e82387db1c611dddbe5213cd",
      },
      {
        name: "model-00007-of-00007.safetensors",
        size: 286_064_946,
        sha256: "e67148039afee90972be78f4b73f0adcdbfc5d78d30561e8c5d018380d0ce8f9",
      },
      {
        name: "model.safetensors.index.json",
        size: 220_793,
        sha256: "189aef351de2337359ca5f46db86de309162ced960caa1d306a557ce14d20ac2",
      },
      {
        name: "tokenizer.json",
        size: 13_305_274,
        sha256: "acfb8b5f1aefe5b6705cb33f4bd82e0525efcd6c26658f26a15397696983262e",
      },
      {
        name: "tokenizer_config.json",
        size: 8_645,
        sha256: "316eca8075beddb07a7b31357de252d0a208b9e550d44ec723459e46c8dafda9",
      },
      {
        name: "vocab.json",
        size: 6_970_804,
        sha256: "af00aa80af1c7596b813f6f4123ffc70791aeafcf903f66dc5506cf8d93b7b42",
      },
    ],
  },
  {
    id: "gemma-4-12b",
    name: "Gemma 4 12B",
    repository: "mlx-community/gemma-4-12B-it-qat-OptiQ-4bit",
    revision: "625223a54b2ecae941d727df319b91dbcc4ba603",
    minimumMemoryGB: 24,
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
