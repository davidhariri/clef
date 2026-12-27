export function quoted(value: unknown) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export function text(value: string) {
  return {
    type: "text" as const,
    text: value,
  };
}
