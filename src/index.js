/**
 * Telegram userpic proxy — fetches https://t.me/i/userpic/{size}/{username}.jpg
 * and serves it with edge caching for regions where Telegram is blocked.
 */

const DEFAULT_SIZE = 320;
const ALLOWED_SIZES = new Set([160, 320, 640]);
const CACHE_PHOTO_MAX_AGE = 3_600; // 1 hour — avatars can change
const CACHE_PLACEHOLDER_MAX_AGE = 1_800; // 30 min — user may add a photo later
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
          refresh: "/{username}.jpg?refresh=1",
        },
        example: `${url.origin}/durov.jpg`,
        source: `https://t.me/i/userpic/${DEFAULT_SIZE}/{username}.jpg`,
      });
    }

    if (parsed.kind === "error") {
      if (parsed.status === 404) {
        const { username, size } = extractPlaceholderFromUrl(url);
        return withHeaders(
          buildPlaceholderResponse(username, size, request.method),
          { cached: false }
        );
      }
      return json({ error: parsed.message }, parsed.status);
    }

    const { username, size } = parsed;
    const bypassCache = shouldBypassCache(url);
    const telegramUrl = `https://t.me/i/userpic/${size}/${username}.jpg`;
    const cacheKey = new Request(telegramUrl, { method: "GET" });
    const cache = caches.default;

    if (bypassCache) {
      ctx.waitUntil(cache.delete(cacheKey));
    } else {
      let response = await cache.match(cacheKey);
      if (response) {
        return withHeaders(response, { cached: true });
      }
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
          cacheTtl: 0,
          cacheEverything: false,
        },
      });
    } catch {
      return json({ error: "Upstream fetch failed" }, 502);
    }

    // Telegram returns 404 + image/gif when the user has no custom photo.
    if (isTelegramMissingPhoto(upstream)) {
      return servePlaceholder(username, size, request, ctx, cacheKey, cache, false);
    }

    if (!upstream.ok) {
      return json({ error: "Upstream error" }, upstream.status);
    }

    const contentType =
      upstream.headers.get("Content-Type") || "image/jpeg";

    const headers = buildResponseHeaders(contentType, "t.me", CACHE_PHOTO_MAX_AGE);
    const body = request.method === "HEAD" ? null : upstream.body;

    const response = new Response(body, {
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

function extractPlaceholderFromUrl(url) {
  const segments = url.pathname.split("/").filter(Boolean);
  let size = DEFAULT_SIZE;

  if (segments.length >= 2 && ALLOWED_SIZES.has(Number(segments[0]))) {
    size = Number(segments[0]);
    const username = normalizeUsername(segments[1] || "");
    if (username) {
      return { username, size };
    }
  }

  if (segments.length >= 1) {
    const username = normalizeUsername(segments[segments.length - 1]);
    if (username) {
      return { username, size };
    }
  }

  const queryUsername = normalizeUsername(url.searchParams.get("username") || "");
  if (queryUsername) {
    const sizeParam = url.searchParams.get("size");
    const querySize = sizeParam ? Number(sizeParam) : DEFAULT_SIZE;
    return {
      username: queryUsername,
      size: ALLOWED_SIZES.has(querySize) ? querySize : DEFAULT_SIZE,
    };
  }

  return { username: "unknown", size: DEFAULT_SIZE };
}

function shouldBypassCache(url) {
  return (
    url.searchParams.has("refresh") ||
    url.searchParams.get("nocache") === "1"
  );
}

function isTelegramMissingPhoto(response) {
  const type = (response.headers.get("Content-Type") || "").toLowerCase();
  return response.status === 404 || type.includes("image/gif");
}

function servePlaceholder(username, size, request, ctx, cacheKey, cache, cached) {
  const response = buildPlaceholderResponse(username, size, request.method);

  if (!cached && request.method === "GET") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return withHeaders(response, { cached });
}

function buildResponseHeaders(contentType, source = "t.me", maxAge = CACHE_PHOTO_MAX_AGE) {
  return new Headers({
    "Content-Type": contentType,
    "Cache-Control": `public, max-age=${maxAge}, s-maxage=${maxAge}`,
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Expose-Headers": "X-Cache, X-Source",
    "X-Source": source,
  });
}

function buildPlaceholderResponse(username, size, method) {
  const svg = buildPlaceholderSvg(username, size);
  const headers = buildResponseHeaders(
    "image/svg+xml",
    "placeholder",
    CACHE_PLACEHOLDER_MAX_AGE
  );

  return new Response(method === "HEAD" ? null : svg, {
    status: 200,
    headers,
  });
}

function buildPlaceholderSvg(username, size) {
  const hue = hashUsername(username) % 360;
  const bg = `hsl(${hue}, 52%, 42%)`;
  const label = formatPlaceholderLabel(username);
  const fontSize = Math.max(12, Math.round(size * 0.36));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeXml(username)}">
  <rect width="${size}" height="${size}" fill="${bg}" />
  <text x="50%" y="50%" dominant-baseline="central" text-anchor="middle" fill="#ffffff" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="${fontSize}" font-weight="600">${escapeXml(label)}</text>
</svg>`;
}

function formatPlaceholderLabel(username) {
  const clean = username.replace(/^@/, "").trim();
  if (!clean) {
    return "??";
  }
  return clean.slice(0, 2).toUpperCase();
}

function hashUsername(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function escapeXml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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
