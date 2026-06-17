/**
 * Telegram userpic proxy — fetches https://t.me/i/userpic/{size}/{username}.jpg
 * and serves it with edge caching for regions where Telegram is blocked.
 */

const DEFAULT_SIZE = 320;
const ALLOWED_SIZES = new Set([160, 320, 640]);
const CACHE_BROWSER_MAX_AGE = 86_400; // 1 day
const CACHE_EDGE_MAX_AGE = 604_800; // 7 days
const USERNAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/;

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return corsPreflight();
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "Method not allowed" }, 405);
    }

    const url = new URL(request.url);
    const parsed = parseRequest(url);

    if (parsed.kind === "root") {
      return json({
        name: "telegram-userpic-proxy",
        usage: {
          path: "/{username}.jpg",
          pathWithSize: "/{size}/{username}.jpg",
          query: "/?username={username}&size={160|320|640}",
        },
        example: `${url.origin}/durov.jpg`,
        source: `https://t.me/i/userpic/${DEFAULT_SIZE}/{username}.jpg`,
      });
    }

    if (parsed.kind === "error") {
      return json({ error: parsed.message }, parsed.status);
    }

    const { username, size } = parsed;
    const telegramUrl = `https://t.me/i/userpic/${size}/${username}.jpg`;
    const cacheKey = new Request(telegramUrl, { method: "GET" });
    const cache = caches.default;

    let response = await cache.match(cacheKey);
    if (response) {
      return withHeaders(response, { cached: true });
    }

    let upstream;
    try {
      upstream = await fetch(telegramUrl, {
        method: "GET",
        headers: {
          Accept: "image/*",
          "User-Agent": "Mozilla/5.0 (compatible; PhotoRoute/1.0)",
        },
        cf: {
          cacheTtl: CACHE_EDGE_MAX_AGE,
          cacheEverything: true,
        },
      });
    } catch {
      return json({ error: "Upstream fetch failed" }, 502);
    }

    if (!upstream.ok) {
      const status = upstream.status === 404 ? 404 : 502;
      return json(
        { error: status === 404 ? "User or image not found" : "Upstream error" },
        status
      );
    }

    const contentType =
      upstream.headers.get("Content-Type") || "image/jpeg";

    const headers = buildResponseHeaders(contentType);
    const body = request.method === "HEAD" ? null : upstream.body;

    response = new Response(body, {
      status: upstream.status,
      headers,
    });

    if (request.method === "GET") {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    return withHeaders(response, { cached: false });
  },
};

function parseRequest(url) {
  if (url.pathname === "/" || url.pathname === "/health") {
    if (url.searchParams.has("username")) {
      return parseQuery(url.searchParams);
    }
    return { kind: "root" };
  }

  const segments = url.pathname.split("/").filter(Boolean);

  if (segments.length === 1) {
    return parseUsernameSegment(segments[0], DEFAULT_SIZE);
  }

  if (segments.length === 2) {
    const size = Number(segments[0]);
    if (!ALLOWED_SIZES.has(size)) {
      return {
        kind: "error",
        status: 400,
        message: `Invalid size. Allowed: ${[...ALLOWED_SIZES].join(", ")}`,
      };
    }
    return parseUsernameSegment(segments[1], size);
  }

  return {
    kind: "error",
    status: 404,
    message: "Not found. Use /{username}.jpg or /{size}/{username}.jpg",
  };
}

function parseQuery(params) {
  const username = normalizeUsername(params.get("username") || "");
  const sizeParam = params.get("size");
  const size = sizeParam ? Number(sizeParam) : DEFAULT_SIZE;

  if (!username) {
    return { kind: "error", status: 400, message: "Missing username" };
  }

  if (!USERNAME_RE.test(username)) {
    return { kind: "error", status: 400, message: "Invalid username format" };
  }

  if (!ALLOWED_SIZES.has(size)) {
    return {
      kind: "error",
      status: 400,
      message: `Invalid size. Allowed: ${[...ALLOWED_SIZES].join(", ")}`,
    };
  }

  return { kind: "ok", username, size };
}

function parseUsernameSegment(segment, size) {
  const username = normalizeUsername(segment);

  if (!username) {
    return { kind: "error", status: 400, message: "Missing username" };
  }

  if (!USERNAME_RE.test(username)) {
    return { kind: "error", status: 400, message: "Invalid username format" };
  }

  return { kind: "ok", username, size };
}

function normalizeUsername(value) {
  return value.replace(/\.jpg$/i, "").trim();
}

function buildResponseHeaders(contentType) {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": `public, max-age=${CACHE_BROWSER_MAX_AGE}, s-maxage=${CACHE_EDGE_MAX_AGE}`,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Expose-Headers": "X-Cache, X-Source",
    "X-Source": "t.me",
  });
}

function withHeaders(response, { cached }) {
  const headers = new Headers(response.headers);
  headers.set("X-Cache", cached ? "HIT" : "MISS");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function corsPreflight() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    },
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}
