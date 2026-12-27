export type ExaResult = {
  url: string;
  title: string;
  content: string;
};

export function searchWithExa(
  query: string,
  options: {
    numResults: number;
    includeContent: true;
    signal: AbortSignal;
  },
): Promise<{
  inlineContent?: ExaResult[];
}>;
