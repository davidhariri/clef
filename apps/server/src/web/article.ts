import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

const markdown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
});

export function article(html: string, url: string) {
  if (html.split("<", 60_001).length > 60_000) {
    throw new Error("Page too complex. Try another source.");
  }

  const { document } = parseHTML(html);
  for (const element of document.querySelectorAll(
    "style, template, svg, iframe, script:not([type='application/ld+json'])",
  )) {
    element.remove();
  }

  if (
    /^(Just a moment|Access denied|Attention required!|Gateway timeout)/i.test(
      document.title.trim(),
    )
  ) {
    throw new Error("Page blocked. Try another source.");
  }

  Object.defineProperty(document, "baseURI", {
    value: url,
  });
  const reader = new Readability(document as unknown as Document, {
    maxElemsToParse: 25_000,
    serializer: (node) => markdown.turndown(node as HTMLElement),
  });
  const result = reader.parse();
  if (!result?.content || !result.textContent?.trim()) {
    throw new Error("No readable article. Try another source.");
  }

  return `Title: ${result.title || document.title}\nURL: ${url}\n\n${result.content}`;
}
