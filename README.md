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
| `GET /durov.jpg?refresh=1` | Bypass cache — fetch latest photo from Telegram |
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
| `Cache-Control` | Photos: `max-age=3600` (1h). Placeholders: `max-age=1800` (30m) |
| `X-Cache` | `HIT` (edge cache) or `MISS` (fetched from Telegram) |
| `X-Source` | `t.me` or `placeholder` when no Telegram image exists |
| `Access-Control-Allow-Origin` | `*` (usable from browsers) |

## Caching

1. **Workers Cache API** — stores responses at the edge (`X-Cache: HIT`).
2. **Short TTL** — profile photos change, so cache is kept fresh:
   - Photos: **1 hour**
   - Placeholders (no photo yet): **30 minutes**

### When a user changes their profile photo

Cached avatars expire automatically after 1 hour. To fetch the latest image immediately, add `?refresh=1` (or `?nocache=1`):

```html
<img src="https://photo-route.your-subdomain.workers.dev/durov.jpg?refresh=1" alt="Avatar" />
```

```bash
curl "https://photo-route.your-subdomain.workers.dev/durov.jpg?refresh=1" -o durov.jpg
```

This bypasses the edge cache, deletes the old entry, and re-fetches from Telegram.

If a user **adds** a photo after having none, the placeholder cache also expires in 30 minutes — or use `?refresh=1` right away.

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
