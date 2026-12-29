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
  temporarySpace?: number;
  contextWindow: number;
  input: ("text" | "image")[];
  files: ModelFile[];
};

export const registry: LocalModel[] = [
  {
    id: "qwen4-35b-a3b",
    name: "Qwen4 35B",
    repository: "lmstudio-community/Qwen4-35B-A3B-MLX-4bit",
    revision: "6a3a6ed7b4200b658fb10b690d869272e93cb598",
    minimumMemoryGB: 64,
    temporarySpace: 12_000_000_000,
    contextWindow: 131_072,
    input: [
      "text",
      "image",
    ],
    files: [
      {
        name: "chat_template.jinja",
        size: 11_670,
        sha256: "fa5c7fb06ab489f810663114f507c0473460162d89721c3b6b85081a1b65da4f",
      },
      {
        name: "config.json",
        size: 75_702,
        sha256: "51031763bb6702031d5de4c3985f71d0edcdfdcce8a54bef1fd11d26ca4a6eab",
      },
      {
        name: "generation_config.json",
        size: 201,
        sha256: "fd7aeda4b1c5c23c80381ab32a06bde66a1da9a0266a3ae75eff7395c83a09fc",
      },
      {
        name: "model-00001-of-00007.safetensors",
        size: 5_367_793_169,
        sha256: "3867477fba8806c0c04c818c020f00b548ec7b6f92cd430a9a66bc42be0cf3a8",
      },
      {
        name: "model-00002-of-00007.safetensors",
        size: 5_315_147_324,
        sha256: "9744a12401225b3d38dbeb85d0d386f64643444152b64f88126be22c413fcf60",
      },
      {
        name: "model-00003-of-00007.safetensors",
        size: 5_364_515_957,
        sha256: "c8d19d5ca1075be32f421c08a195ebd3c2febb2f61392d99afcd551965cfa489",
      },
      {
        name: "model-00004-of-00007.safetensors",
        size: 5_296_078_981,
        sha256: "9008e5eff0c1100710479a499a5bc1fdff9abffc1d5ee64bce40f763166a34ae",
      },
      {
        name: "model-00005-of-00007.safetensors",
        size: 5_261_551_390,
        sha256: "2a5c6c6dcb8ce1b47b6acacfb949f845486ee585ce190e58ec00434c765714ed",
      },
      {
        name: "model-00006-of-00007.safetensors",
        size: 5_244_354_579,
        sha256: "3a3cb21dcc4540dac94a8128bbe317ae5db9ff6b8a2069ae5a23b5fec2558de9",
      },
      {
        name: "model-00007-of-00007.safetensors",
        size: 286_064_987,
        sha256: "3b3aeae3252638adf14ffb6dc1ce5297f68d4c0afcfdf574f33e63799134a306",
      },
      {
        name: "model.safetensors.index.json",
        size: 364_925,
        sha256: "b4fd057617ef1f201252bfbedab2c5f63b69c63d73930fd51479d2dbd61a7716",
      },
      {
        name: "preprocessor_config.json",
        size: 337,
        sha256: "d00e54e4ef854277ad4afc7903259bfb5538015191130fa2ca5a79b385b24ba1",
      },
      {
        name: "processor_config.json",
        size: 989,
        sha256: "2885cb2682b9ede61e212e720d5fafaa3f05c52fff236e7ff38b603513b0dfef",
      },
      {
        name: "tokenizer.json",
        size: 13_305_274,
        sha256: "acfb8b5f1aefe5b6705cb33f4bd82e0525efcd6c26658f26a15397696983262e",
      },
      {
        name: "tokenizer_config.json",
        size: 13_553,
        sha256: "32d4b5f50e344c75af6f3fa852d7de2f341feb9a7c7103a38d9b9176e4f2e016",
      },
      {
        name: "video_preprocessor_config.json",
        size: 332,
        sha256: "accd682c6f7bfe2fadf0e7c6e7ab22d8b3d78de343a35b2d97c6451ebf5c6df8",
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
