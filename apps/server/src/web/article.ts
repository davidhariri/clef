import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { publicPage } from "./download.ts";

const markdown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
});

function photoHint(head: ParentNode, url: string) {
  const candidates = head.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"]');
  for (const element of Array.from(candidates).slice(0, 8)) {
    const path = element.getAttribute("content");
    if (!path || path.length > 2048 || /[?#\s\\]/.test(path) || !/\.jpe?g$/i.test(path)) continue;
    try {
      return `\nPhoto: ${publicPage(new URL(path, url).href).href}`;
    } catch {}
  }
  return "";
}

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
  const photo = photoHint(document.head, url);
  const reader = new Readability(document as unknown as Document, {
    maxElemsToParse: 25_000,
    serializer: (node) => markdown.turndown(node as HTMLElement),
  });
  const result = reader.parse();
  if (!result?.content || !result.textContent?.trim()) {
    throw new Error("No readable article. Try another source.");
  }

  return `Title: ${result.title || document.title}\nURL: ${url}${photo}\n\n${result.content}`;
}
