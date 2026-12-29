export type AgentRequest =
  | {
      id: number;
      object?: number | undefined;
      method: string;
      args: unknown[];
    }
  | {
      abort: number;
    };

export type AgentFailure = {
  code: string;
  message: string;
  path?: string | undefined;
  spillPath?: string | undefined;
};

export type AgentEvent = {
  id: number;
} & (
  | {
      value?: unknown;
      opened?: boolean;
    }
  | {
      failure: AgentFailure;
    }
  | {
      text: string;
      stream: "stdout" | "stderr";
    }
);

export function pack(value: unknown) {
  return value instanceof Uint8Array
    ? {
        base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64"),
      }
    : value;
}

export function unpack(value: unknown) {
  return value && typeof value === "object" && "base64" in value && typeof value.base64 === "string"
    ? new Uint8Array(Buffer.from(value.base64, "base64"))
    : value;
}

export function lineReader(onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let parts: string[] = [];

  return (chunk: Uint8Array) => {
    const lines = decoder
      .decode(chunk, {
        stream: true,
      })
      .split("\n");
    const last = lines.pop() ?? "";
    for (const line of lines) {
      parts.push(line);
      onLine(parts.join(""));
      parts = [];
    }
    if (last) parts.push(last);
  };
}
