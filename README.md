# Lift

Paste a URL, get every page's words back as a copy sheet for rewrites or as clean Markdown. Lift reads robots.txt, then the sitemap (or follows links when there is no sitemap), pulls the main content out of each page, and lets you tick the pages and pick the format.

Built for content rewrites and audits. Runs on Cloudflare Workers' free plan. Intended home: `export.codewithsammy.com`.

![Lift, dark mode](docs/screenshots/dark-desktop-3-done.png)

## What you get per page

- **Front matter:** URL, meta title, meta description, canonical, word count, image count, images missing alt text.
- **Content:** headings, paragraphs, lists (nested and numbered), tables, quotes, code, links, bold and italics, and image references with their alt text.
- **Trimmed:** scripts, styles, hidden elements, cookie banners, and (unless you ask to keep them) nav, footer and sidebars.

Downloads (pick one under "Take it with you"; they cover the ticked pages):

- **Copy sheet, .xlsx:** an Overview tab plus one tab per page. Columns: #, Section, Element (Meta title, Meta description, H1 to H6, Paragraph, List item, Button, Link, Image alt, Quote, Caption, Table cell, Form label, Placeholder, Text), Current copy, New copy (yellow, blank), Current chars, Current words, Max chars, New chars and Fit (live formulas), Status (dropdown), Notes, Link or source, Lift notes (missing alts, over-length, duplicate H1s, repeats).
- **Copy sheet, .csv:** the same columns as one CSV per page plus `_all-pages.csv`, zipped. No formulas; cells that start with `=`, `+`, `-` or `@` are prefixed with `'` so they cannot run as formulas.
- **Markdown .zip / one file:** as before, for blogs.
- **Site report .pdf / Page inventory .csv:** the whole run, from the shared report kit.

The Markdown zip holds `pages/*.md` (one file per page, folders mirror the URL paths), `_index.md` (a table of every page), `_all-pages.md` (everything in one file) and `_images.csv` (every image with its alt text).

## How it works

```
browser                         Worker (free plan)                    target site
  │ POST /api/discover ───────▶ SSRF check, robots.txt, sitemaps ───▶ ≤ 15 requests
  │ ◀── page list                                                     
  │ POST /api/page (1 per s) ─▶ SSRF + robots + rate limit, fetch ──▶ 1 page
  │ ◀── Markdown + links         HTMLRewriter extraction              
  │ builds zip / .md locally
```

The browser drives the crawl one page per request. That keeps every Worker invocation well inside the free plan's limits (50 subrequests and 10 ms CPU per request; HTMLRewriter does the parsing natively, so CPU stays low). Nothing is stored server-side: no KV, D1, Queues or Durable Objects.

### Politeness and safety

- **robots.txt:** checked on the server for every page, RFC 9309 matching (longest rule wins, `*` and `$` wildcards). Rules for `LiftBot` beat rules for `*`. `Crawl-delay` is honoured up to 10 s.
- **Rate:** the client waits at least 1 s between pages. The server also caps each target site at about 10 requests per 10 s and each visitor at 120 requests a minute (Cloudflare rate limiting binding plus a per-isolate fallback).
- **User agent:** `Mozilla/5.0 (compatible; LiftBot/1.0; +https://export.codewithsammy.com/bot)`, explained at `/bot`.
- **SSRF guard:** only http and https on ports 80 and 443, no raw IPs, no credentials in URLs, no `localhost` or private suffixes, and every hostname is resolved over DNS over HTTPS and rejected if any address is private. Every redirect hop is re-checked and redirects that leave the site are refused.
- **Caps:** 4 MB per page, 8 MB per sitemap (gzip included), 200 pages per run.
- **Scope:** pages must be on the starting site (`www.` and the bare domain count as one). A deeper URL like `/blog/` limits the run to that section unless you pick "The whole site".

### JavaScript-heavy pages

Lift reads plain HTML first. If a page looks like an empty JavaScript shell, the result says so. Optionally, it can re-render those pages with Cloudflare Browser Run (`/browser-run/content`). That is off unless two secrets are set, because the free allowance is small (10 browser minutes a day, one request every 10 s).

## Sign-in

Lift is only open to people Sam adds in Lattice. Signing in to Lattice or any codewithsammy.com tool signs you in here too, and "Sign out" in the header signs you out of all of them.

- **How:** `src/sso.ts` wraps the Worker (`withSso` in `src/index.ts`, tool id `lift`). With no valid `cws_session` cookie, pages redirect to Lattice's `/sso/start` and API calls get a 401. People without Lift ticked in Lattice see a "not for this tool" page.
- **Config:** `SSO_LOGIN_URL` and `SSO_PUBLIC_KEY` in `wrangler.jsonc`. The public key is not a secret; Lattice's `npm run sso:sync -- --key .sso/public.jwk.json <this repo>` fills it in. Until it is set, the deployed Worker answers 503.
- **Local dev:** on localhost with no key, it runs as `dev@localhost`.
- **Rate limits:** counted per signed-in person (or service), not per IP.
- **Do not edit `src/sso.ts` here:** it is a copy of `sso-client/sso.ts` in therealsammy/lattice. Change it there and sync.

## Commands

```sh
pnpm install
pnpm dev            # builds the client, runs wrangler dev on :8787
pnpm test           # 40 tests, inside the Workers runtime (workerd)
pnpm check          # strict typecheck for Worker and client, plus the word denylist
pnpm build          # client bundle + wrangler dry-run
pnpm screenshots    # needs `pnpm dev` running and Playwright installed; writes docs/screenshots/
pnpm deploy         # builds the client and deploys
```

Note: local `wrangler dev` needs normal internet access to crawl real sites (it resolves hosts over DNS over HTTPS).

## Deploying

1. `pnpm dlx wrangler login` (once per machine).
2. `pnpm install && pnpm deploy`. The Worker is called `lift` and lands on `lift.<your-subdomain>.workers.dev`.
3. Custom domain: once `codewithsammy.com` is on the same Cloudflare account, uncomment the `routes` block in `wrangler.jsonc` and deploy again. Cloudflare creates the DNS record and certificate for `export.codewithsammy.com`.
4. Optional browser rendering: create an API token with **Account > Browser Rendering > Edit**, then
   `pnpm dlx wrangler secret put BROWSER_RUN_ACCOUNT_ID` and `pnpm dlx wrangler secret put BROWSER_RUN_TOKEN`.
5. If Cloudflare refuses the `ratelimits` block on your plan, delete it from `wrangler.jsonc`. The in-memory limiter still runs.

Everything here stays on the free plan. Nothing in this repo enables a paid feature.

## Layout

```
src/            Worker: routing, discovery, fetching, extraction, guards
client/         Browser app (TypeScript, bundled by esbuild into public/app.js)
public/         Static assets: pages, styles, design tokens, self-hosted fonts
test/           Vitest suites running in workerd
scripts/        Screenshots, fixture data, denylist
```

Design tokens in `public/tokens.css` are copied from the personal site (`packages/design-tokens`). Keep them in sync by hand.
