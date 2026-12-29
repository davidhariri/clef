const site = "https://davidhariri.github.io/homeward";

function redirect(location: string) {
  return new Response(null, {
    status: 301,
    headers: {
      location,
    },
  });
}

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return redirect(url.href);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, {
        status: 405,
        headers: {
          allow: "GET, HEAD",
        },
      });
    }

    const headers = new Headers();
    for (const name of [
      "accept",
      "if-modified-since",
      "if-none-match",
      "range",
    ]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const response = await fetch(`${site}${url.pathname}`, {
      method: request.method,
      headers,
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (location?.startsWith(`${site}/`)) {
      return redirect(`${url.origin}${location.slice(site.length)}${url.search}`);
    }
    return response;
  },
};
