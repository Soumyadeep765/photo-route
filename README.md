# Photo Route

A zero-dependency [Cloudflare Worker](https://developers.cloudflare.com/workers/) that proxies Telegram profile pictures for regions where `t.me` is blocked or unreliable.

Upstream source:

```text
https://t.me/i/userpic/{size}/{username}.jpg
```

The worker fetches the image, caches it at the edge, and returns it with long-lived cache headers.

## Quick start

No `npm install` required. Use Wrangler via `npx`:

```bash
# Local dev server
npx wrangler dev

# Deploy to Cloudflare
npx wrangler deploy
```

On first deploy, Wrangler will ask you to log in and pick/create a Cloudflare account.

## Usage

After deploy, your worker is available at:

```text
https://photo-route.<your-subdomain>.workers.dev
```

### Endpoints

| Request | Description |
| --- | --- |
| `GET /durov.jpg` | 320px avatar for `@durov` |
| `GET /320/durov.jpg` | Explicit size (160, 320, or 640) |
| `GET /?username=durov&size=320` | Query-string form |
| `GET /` | API info JSON |
| `GET /health` | Same as `/` |

### Examples

```html
<img src="https://photo-route.your-subdomain.workers.dev/durov.jpg" alt="Avatar" />
```

```bash
curl -I "https://photo-route.your-subdomain.workers.dev/durov.jpg"
```

```bash
curl "https://photo-route.your-subdomain.workers.dev/?username=durov&size=160" -o durov.jpg
```

### Response headers

| Header | Meaning |
| --- | --- |
| `Content-Type` | Usually `image/jpeg` |
| `Cache-Control` | `public, max-age=86400, s-maxage=604800` |
| `X-Cache` | `HIT` (edge cache) or `MISS` (fetched from Telegram) |
| `X-Source` | `t.me` or `placeholder` when no Telegram image exists |
| `Access-Control-Allow-Origin` | `*` (usable from browsers) |

## Caching

Two layers:

1. **Workers Cache API** — stores successful image responses at the edge (`X-Cache: HIT`).
2. **Cloudflare fetch cache** — `cf.cacheTtl` on upstream requests for extra resilience.

Defaults:

- Browser cache: **1 day** (`max-age=86400`)
- CDN / edge cache: **7 days** (`s-maxage=604800`)

Cached on `GET` for both real images and generated placeholders. Upstream errors (`502`) are not cached.

### Placeholder (no Telegram photo)

Telegram signals a missing custom photo with **HTTP 404** and an **`image/gif`** error avatar. The worker detects that from response headers and returns our SVG placeholder instead — the GIF body is never proxied.

Also used for any worker **404** route (unknown path, etc.).

- Deterministic background color per username
- First **two letters** of the username (uppercase), centered — no `@`
- `Content-Type: image/svg+xml`
- `X-Source: placeholder`

This keeps `<img>` tags working without broken-image icons.

## Username rules

Usernames must match Telegram’s public username format:

- 5–32 characters
- Starts with a letter
- Letters, digits, and underscores only

`.jpg` in the path is optional (`/durov` and `/durov.jpg` both work).

## Project layout

```text
photo-route/
├── src/
│   └── index.js      # Worker entry (no runtime dependencies)
├── wrangler.toml     # Cloudflare Worker config
├── package.json      # Scripts only; no dependencies to install
└── README.md
```

## Configuration

Edit `wrangler.toml` to change the worker name or compatibility date:

```toml
name = "photo-route"
main = "src/index.js"
compatibility_date = "2024-08-01"
```

Optional: add a custom route after deploy:

```toml
routes = [
  { pattern = "avatars.example.com/*", zone_name = "example.com" }
]
```

## Error responses

| Status | Reason |
| --- | --- |
| `400` | Invalid or missing username / size |
| `200` + SVG | Any 404 (no Telegram image, unknown route, etc.) — placeholder with first two letters |
| `405` | Method not allowed (only GET, HEAD, OPTIONS) |
| `502` | Upstream fetch failed |

Errors return JSON, for example:

```json
{
  "error": "User or image not found"
}
```

## Local development

```bash
npx wrangler dev
```

Then open:

```text
http://localhost:8787/durov.jpg
```

## Deploy checklist

1. `npx wrangler login`
2. `npx wrangler deploy`
3. Test: `curl -I https://<your-worker-url>/durov.jpg`
4. Confirm `X-Cache: MISS` on first request, `HIT` on repeat

## License

MIT
