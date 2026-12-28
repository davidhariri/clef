import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

function web(code: string) {
  const result = spawnSync(
    process.execPath,
    [
      "--no-env-file",
      "--preload",
      "./tests/apps/server/fixtures/pages.ts",
      "apps/server/src/web/worker.ts",
    ],
    {
      input: JSON.stringify({
        code,
      }),
      encoding: "utf8",
      env: {},
      timeout: 5000,
    },
  );
  if (result.error || result.stderr) {
    throw result.error ?? new Error(result.stderr);
  }

  return result.stdout;
}

test("Pi search returns only public results with excerpts and shares the request budget", () => {
  const query = 'tools.search({query:"Weekly news"})';
  expect(JSON.parse(web(`return await ${query}`))).toEqual([
    {
      url: "https://news.example.com/start",
      title: "Weekly news",
      text: "The river reopened.",
    },
  ]);
  expect(
    web(
      `for (let count = 0; count < 9; count++) await ${query}; return await tools.read({url:"https://news.example.com/start"})`,
    ),
  ).toContain("Request limit reached");
});

test("search reports rate limits and failures without exposing provider details", () => {
  for (const query of [
    "rate limited",
    "too many requests",
  ]) {
    expect(web(`return await tools.search({query:"${query}"})`)).toBe(
      "Web task failed: Exa search rate limit reached. Try again later.",
    );
  }

  for (const query of [
    "unavailable",
    "blocked",
  ]) {
    expect(web(`return await tools.search({query:"${query}"})`)).toBe(
      "Web task failed: Exa search unavailable. Try again later.",
    );
  }
});

test("a refused search sends one request and stops later searches but not page reads", () => {
  const text = web(
    `const failures = [];
     for (const query of ["rate limited", "Weekly news"]) {
       try { await tools.search({query}); } catch (error) { failures.push(error.message); }
     }
     return failures.join("\\n") + await tools.read({url:"https://news.example.com/start"});`,
  );
  expect(text.match(/Exa search rate limit reached/g)).toHaveLength(2);
  expect(text).toContain("The river reopened");
});

test("reads the selected article locally and resolves links against the final page", () => {
  const text = web(
    'const [page] = await tools.search({query:"Weekly news"}); return await tools.read({url:page.url})',
  );
  expect(text).toContain("Weekly news");
  expect(text).toContain("**Details**");
  expect(text).toContain("Picture: https://news.example.com/photo.jpg?size=large");
  expect(text).not.toContain("internal.local");
  expect(text).toContain("[full report](https://news.example.com/weekly/report)");
  expect(text).not.toContain("Site navigation");
  expect(text).not.toContain("hidden script");
});

test("shows the model a picture address even when a page has no article", () => {
  expect(web('return await tools.read({url:"https://news.example.com/gallery"})')).toBe(
    "Title: Otter\nURL: https://news.example.com/gallery\nPicture: https://news.example.com/otter.gif?size=large",
  );
});

test("rejects non-public destinations before connecting, including on redirects", () => {
  for (const url of [
    "https://127.0.0.1",
    "https://user@news.example.com",
    "https://news.example.com:8443",
    "https://news.example.com/insecure",
  ]) {
    expect(web(`return await tools.read({url:"${url}"})`)).toContain("public HTTPS");
  }

  for (const url of [
    "https://news.example.com/private",
    "https://local.example.com",
    "https://mapped.example.com",
  ]) {
    expect(web(`return await tools.read({url:"${url}"})`)).toContain("public addresses");
  }
});

test("bounds redirects, response size and output and reports unsuccessful reads", () => {
  const read = (path: string) =>
    web(`return await tools.read({url:"https://news.example.com/${path}"})`);
  expect(read("repeat")).toContain("Request limit reached");
  expect(read("large")).toContain("Too large");
  expect(read("long")).toHaveLength(30_000);
  expect(
    web(
      'const page = () => tools.read({url:"https://news.example.com/long"}); return (await page()) + (await page())',
    ),
  ).toHaveLength(50_000);
  expect(read("missing")).toContain("HTTP 404");
  expect(read("block")).toContain("Page blocked");
});

test("the model page reader cannot return photo bytes", () => {
  expect(web('return await tools.read({url:"https://news.example.com/river.jpg"})')).toContain(
    "Expected an HTML or text page",
  );
});
