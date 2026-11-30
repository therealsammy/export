# Decisions

Judgement calls made during the first build (2026-11-27). Each line: what, why, how to change it.

- **Name is Lift, repo is `export`:** short, verb-shaped, and says what it does. Rename by searching for `Lift` and `LiftBot` (the bot token also lives in `src/fetcher.ts`).
- **Worker name `lift`:** no project prefix needed since it is its own tool. Change `name` in `wrangler.jsonc`.
- **Browser drives the crawl, one page per request:** the free plan allows 50 external subrequests and 10 ms CPU per request (checked in the Workers limits docs, updated 2026-11-25), so a server-side crawl of 50+ pages in one invocation is not possible. Queues and Durable Objects were not needed. To move server-side, add a Queue consumer and store results in R2.
- **No storage at all:** exports live in the browser tab. Simpler, free, and nothing to leak. Add R2 if shareable export links are ever wanted.
- **HTMLRewriter instead of a JS DOM parser:** it runs natively, which keeps CPU inside the 10 ms free budget. The cost is no tree, so implicit closes are handled in `src/markdown.ts`.
- **Main content detection:** `<main>` or `role="main"`, then a single `<article>`, then the whole body minus chrome. If that yields under 60 words, the body is tried as well and the longer result wins.
- **Header is kept in body mode unless it looks like a site header:** many sites put the hero H1 inside `<header>`. Tune `CHROME_HINT` in `src/extract.ts`.
- **`www.` and bare domain treated as the same site:** sitemaps often mix them. URLs are rewritten to the host the site actually serves.
- **Section scope by default for deep URLs:** typing `/blog/post-1` lifts `/blog/`. The scope select switches to the whole site.
- **DNS over HTTPS SSRF check:** costs two subrequests per new host (cached five minutes per isolate). Cloudflare already blocks private ranges from Workers, so this is defence in depth.
- **Rate limiting binding plus in-memory fallback:** the binding docs do not say whether it is on the free plan. It is configured, wrapped in try/catch, and the README says to delete the block if deploy refuses it. Confidence: medium.
- **Browser Run is opt-in through secrets:** free plan is 10 browser minutes a day and one REST request every 10 s (Browser Run limits page, updated 2026-10-14). Endpoint used: `POST /accounts/{id}/browser-run/content`. Leave the secrets unset to keep it off.
- **Zip is stored, not compressed:** a small writer in `client/zip.ts` instead of a dependency. Markdown is small; compression would add a library for little gain.
- **Fonts self-hosted:** Barlow, Barlow Condensed and Architects Daughter woff2 files (OFL) in `public/fonts`, matching the personal site and avoiding a third-party request.
- **Tests run inside workerd** via `@cloudflare/vitest-plugin` (the renamed `vitest-pool-workers`), so HTMLRewriter behaves exactly as in production.
- **Live crawling not verified from the build machine:** the cloud sandbox blocks outbound requests to arbitrary sites. Extraction is covered by fixture tests; first real run should happen after deploy.
- **Screenshots use generated fixture data** (`scripts/fixture-site.mjs`, a made-up coffee roaster) through Playwright route mocks.
- **Sign-in through Lattice:** every request needs a Lattice sign-in (`withSso` from `src/sso.ts`), except `/bot`, `/robots.txt`, `/favicon.svg` and `/fonts/`. Assets run through the Worker first so the HTML is gated too, and rate limits key on the signed-in person. Sam asked for one login across all tools; Lattice's DECISIONS.md (D-36 to D-42) has the reasoning. To undo it, export `app` as the default again and set `run_worker_first` back.


- **Report downloads (PDF and CSV), 2026-11-30:** drawn in the browser by the shared report kit (`public/report-kit.js`, jsPDF inside, loaded only on the first click) with Barlow TTFs from `public/fonts/`. It works the same under `wrangler dev` and in production, costs no Worker CPU and no Browser Rendering minutes, and matches the PDF style of every other tool. The kit lives in therealsammy/survey `report-kit/`; change it there and copy it in with `pnpm report-kit:sync ../<this repo>`. Do not edit the copy here.
- **Copy sheet export, 2026-11-30:** Sam wanted every page as an editable sheet (section, element, current copy, a column for new copy, length, notes) alongside the Markdown, choosing the format at download time. The Worker emits `copy` rows from the same HTMLRewriter pass as the Markdown (`src/copy.ts`), so the sheet covers exactly the region and options the Markdown does. Section is the latest H1 or H2, or a landmark (Header, Navigation, Footer, Sidebar, Form) when nav and footer are kept; meta title and description lead each tab as "Search listing". The .xlsx is written in the browser (`client/copysheet.ts`, reusing the stored zip writer) instead of pulling in SheetJS, which keeps the bundle small and costs no Worker CPU. Max chars uses common norms (title 60, description 155, H1/H2 70, button 25, alt 125) and is blank where there is no norm; the writer can fill it in. Change the columns in `COLUMNS` and `sheetRows()`.
- **Ticks pick the pages for every download except the reports:** the PDF report and page inventory describe the whole run, skipped pages included, so they ignore the ticks. The chosen format is remembered per browser.
