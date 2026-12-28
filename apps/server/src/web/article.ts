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

function listedPictures(document: ParentNode, url: string) {
  const sources = Array.from(document.querySelectorAll("meta[content]")).flatMap((element) => {
    const name = element.getAttribute("property") ?? element.getAttribute("name") ?? "";
    const content = element
      .getAttribute("content")
      ?.trim()
      .replace(/^http:/i, "https:");
    return content && /^(?:og:image(?::url|:secure_url)?|twitter:image(?::src)?)$/i.test(name)
      ? [
          content,
        ]
      : [];
  });
  return Array.from(new Set(sources.slice(0, 8).flatMap((source) => publicPicture(source, url))));
}

function pageHead(html: string) {
  return parseHTML(html.split(/<\/head>|<body[\s>]/i, 1)[0] ?? "").document;
}

export function pagePictures(html: string, url: string) {
  return listedPictures(pageHead(html), url);
}

function iconSize(link: Element) {
  if (/apple-touch-icon/i.test(link.getAttribute("rel") ?? "")) return 180;
  return Number.parseInt(link.getAttribute("sizes") ?? "", 10) || 0;
}

export function pageIcons(html: string, url: string) {
  return Array.from(pageHead(html).querySelectorAll("link[rel][href]"))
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
  const [listed] = listedPictures(document.head, url);
  const picture = listed ? `\nPicture: ${listed}` : "";
  const reader = new Readability(document as unknown as Document, {
    maxElemsToParse: 25_000,
    serializer: (node) => markdown.turndown(node as HTMLElement),
  });
  const result = reader.parse();
  if (!result?.content || !result.textContent?.trim()) {
    if (picture) return `Title: ${document.title}\nURL: ${url}${picture}`;
    throw new Error("No readable article. Try another source.");
  }

  return `Title: ${result.title || document.title}\nURL: ${url}${picture}\n\n${result.content}`;
}
