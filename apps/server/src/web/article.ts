import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { publicPage } from "./download.ts";

const markdown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
});

function publicPicture(path: string | null, url: string) {
  if (!path || path.length > 2048 || /[\s\\]/.test(path)) return [];
  try {
    return [
      publicPage(new URL(path, url).href).href,
    ];
  } catch {
    return [];
  }
}

function photoHint(head: ParentNode, url: string) {
  const candidates = Array.from(
    head.querySelectorAll('meta[property="og:image"], meta[name="twitter:image"]'),
  )
    .slice(0, 8)
    .flatMap((element) => publicPicture(element.getAttribute("content"), url));
  const photo = candidates.find((picture) => /^[^?]+\.jpe?g$/i.test(picture));
  if (photo) return `\nPhoto: ${photo}`;
  return candidates[0] ? `\nPicture: ${candidates[0]}` : "";
}

function iconSize(link: Element) {
  if (/apple-touch-icon/i.test(link.getAttribute("rel") ?? "")) return 180;
  return Number.parseInt(link.getAttribute("sizes") ?? "", 10) || 0;
}

export function pageIcons(html: string, url: string) {
  const { document } = parseHTML(html.split(/<\/head>|<body[\s>]/i, 1)[0] ?? "");
  return Array.from(document.querySelectorAll("link[rel][href]"))
    .filter(
      (link) =>
        /(?:^|\s)(?:icon|apple-touch-icon(?:-precomposed)?)(?:\s|$)/i.test(
          link.getAttribute("rel") ?? "",
        ) && !/svg/i.test(`${link.getAttribute("type")} ${link.getAttribute("href")}`),
    )
    .sort((first, second) => iconSize(second) - iconSize(first))
    .flatMap((link) => publicPicture(link.getAttribute("href"), url));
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
    if (photo) return `Title: ${document.title}\nURL: ${url}${photo}`;
    throw new Error("No readable article. Try another source.");
  }

  return `Title: ${result.title || document.title}\nURL: ${url}${photo}\n\n${result.content}`;
}
