/**
 * Lattice single sign-on for codewithsammy.com tool Workers.
 *
 * Canonical copy: therealsammy/lattice sso-client/sso.ts. Each tool keeps a byte-identical copy at
 * src/sso.ts; change it in Lattice first, then copy it across (see Lattice README, "Single sign-on").
 *
 * Lattice signs a short JWT (ES256) after sign-in and stores it in the `cws_session` cookie for the
 * whole parent domain. Tools only hold Lattice's public key, so a tool can check a token but never
 * mint one. Service callers (one Worker calling another) send a service token as a Bearer header.
 */

export const SSO_COOKIE = "cws_session";
/** Set by `withSso` on requests it lets through. Any copy sent by a client is removed first. */
export const SSO_USER_HEADER = "x-sso-user";
/** Page loads re-check access with Lattice once the token is this old, so revoked access ends quickly. */
const REFRESH_AFTER_S = 3600;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface SsoEnv {
  /** Lattice's public signing key as a JWK JSON string. Not a secret. */
  SSO_PUBLIC_KEY?: string;
  /** Lattice's sign-in start URL, for example https://lattice.codewithsammy.com/sso/start */
  SSO_LOGIN_URL?: string;
  /** Optional JSON object of tool id to URL, overriding the addresses `toolLinks` works out. */
  SSO_TOOL_URLS?: string;
}

/**
 * Every codewithsammy.com tool, in menu order. Ids match Lattice's access ticks and `withSso({ tool })`.
 * `host` is the live address; `localPort` is where Lattice's local stack (local/start.sh) serves it.
 */
export const TOOL_DIRECTORY = [
  {
    id: "lift",
    name: "Lift",
    blurb: "A site's words as Markdown",
    host: "export.codewithsammy.com",
    localPort: 8701,
  },
  {
    id: "readable",
    name: "Readable",
    blurb: "A page the way AI bots see it",
    host: "readable.codewithsammy.com",
    localPort: 8702,
  },
  {
    id: "primer",
    name: "Primer",
    blurb: "Write a site's llms.txt",
    host: "llmstxt.codewithsammy.com",
    localPort: 8703,
  },
  {
    id: "schematic",
    name: "Schematic",
    blurb: "Check and draft JSON-LD",
    host: "schema.codewithsammy.com",
    localPort: 8704,
  },
  {
    id: "cited",
    name: "Cited",
    blurb: "Do AI answers mention you?",
    host: "cited.codewithsammy.com",
    localPort: 8705,
  },
  {
    id: "atlas",
    name: "Atlas",
    blurb: "Links, broken pages and meaning",
    host: "map.codewithsammy.com",
    localPort: 8706,
  },
  {
    id: "survey",
    name: "Survey",
    blurb: "Every tool, one report",
    host: "survey.codewithsammy.com",
    localPort: 8707,
  },
] as const;

export interface ToolLink {
  id: string;
  name: string;
  blurb: string;
  url: string;
}

/**
 * Where Lattice and each tool live, worked out from Lattice's own address so one rule covers both setups.
 * Live (no port in Lattice's URL): each tool's `host` over https.
 * Local stack (Lattice on a port, e.g. http://lattice.cws.localhost:8700): http://<id>.cws.localhost:<localPort>.
 * `overrides` (SSO_TOOL_URLS) wins for any tool it names. Only `allowed` tools are listed.
 */
export function toolLinks(
  latticeUrl: string,
  allowed: readonly string[],
  overrides?: string,
): { lattice: string; tools: ToolLink[] } {
  const base = new URL(latticeUrl);
  const parent = base.hostname.replace(/^lattice\./, "");
  let custom: Record<string, unknown> = {};
  try {
    const parsed: unknown = overrides ? JSON.parse(overrides) : {};
    if (parsed && typeof parsed === "object") custom = parsed as Record<string, unknown>;
  } catch {
    /* a malformed override falls back to the worked-out addresses */
  }
  const tools = TOOL_DIRECTORY.filter((t) => allowed.includes(t.id)).map((t) => {
    const set = custom[t.id];
    const url =
      typeof set === "string" && /^https?:\/\//.test(set)
        ? set
        : base.port
          ? `${base.protocol}//${t.id}.${parent}:${t.localPort}/`
          : `https://${t.host}/`;
    return { id: t.id, name: t.name, blurb: t.blurb, url };
  });
  return { lattice: `${base.origin}/`, tools };
}

export interface SsoIdentity {
  /** Email for people, `service:<name>` for Worker callers. */
  sub: string;
  kind: "user" | "service";
  /** Tool ids this caller may use. */
  tools: string[];
  iat: number;
  exp: number;
}

export interface SsoOptions {
  /** This tool's id in Lattice, for example `lift`. */
  tool: string;
  /** Paths served without sign-in. A trailing slash matches everything below it. */
  publicPaths?: string[];
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function importPublicKey(jwk: string): Promise<CryptoKey> {
  let key = keyCache.get(jwk);
  if (!key) {
    key = crypto.subtle.importKey(
      "jwk",
      JSON.parse(jwk) as JsonWebKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    keyCache.set(jwk, key);
  }
  return key;
}

/** Check a Lattice token. Returns null for anything malformed, forged or expired. */
export async function verifySsoToken(
  token: string,
  publicJwk: string,
  now = Date.now(),
): Promise<SsoIdentity | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts as [string, string, string];
  try {
    const header = JSON.parse(new TextDecoder().decode(fromB64url(head))) as { alg?: string };
    if (header.alg !== "ES256") return null;
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await importPublicKey(publicJwk),
      fromB64url(sig),
      new TextEncoder().encode(`${head}.${body}`),
    );
    if (!ok) return null;
    const claims = JSON.parse(
      new TextDecoder().decode(fromB64url(body)),
    ) as Partial<SsoIdentity> & { iss?: string };
    if (claims.iss !== "lattice" || typeof claims.sub !== "string" || !claims.sub) return null;
    if (claims.kind !== "user" && claims.kind !== "service") return null;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) return null;
    if (typeof claims.iat !== "number" || !Array.isArray(claims.tools)) return null;
    return {
      sub: claims.sub,
      kind: claims.kind,
      tools: claims.tools.filter((t) => typeof t === "string"),
      iat: claims.iat,
      exp: claims.exp,
    };
  } catch {
    return null;
  }
}

/**
 * Token candidates: a Bearer header first, then the cookie. A Bearer value that is not a Lattice
 * token (a tool's own admin key, say) falls through to the cookie instead of failing the request.
 */
function readTokens(request: Request): string[] {
  const out: string[] = [];
  const auth = request.headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ") && auth.slice(7).trim()) out.push(auth.slice(7).trim());
  const cookie = request.headers.get("cookie") ?? "";
  const fromCookie = new RegExp(`(?:^|;\\s*)${SSO_COOKIE}=([^;]+)`).exec(cookie)?.[1];
  if (fromCookie) out.push(fromCookie);
  return out;
}

async function identify(request: Request, publicJwk: string): Promise<SsoIdentity | null> {
  for (const token of readTokens(request)) {
    const who = await verifySsoToken(token, publicJwk);
    if (who) return who;
  }
  return null;
}

/** The signed-in caller, as set by `withSso`. Use it as the rate limit key. */
export function ssoUser(request: Request): string | null {
  return request.headers.get(SSO_USER_HEADER);
}

function isPublic(pathname: string, paths: string[]): boolean {
  return paths.some((p) => (p.endsWith("/") ? pathname.startsWith(p) : pathname === p));
}

function wantsPage(request: Request, pathname: string): boolean {
  if (request.method !== "GET" || pathname.startsWith("/api/")) return false;
  const dest = request.headers.get("sec-fetch-dest");
  return dest ? dest === "document" : (request.headers.get("accept") ?? "").includes("text/html");
}

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function logoutUrl(loginUrl: string): string {
  return new URL("/sso/logout", loginUrl).href;
}

function json(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function noAccessPage(sub: string, tool: string, loginUrl: string, home: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>No access yet</title><style>
:root{color-scheme:light dark;--g:#F3EFE6;--i:#1F2328;--s:#4A505A;--l:rgba(31,35,40,.14);--a:#2F55E0}
@media (prefers-color-scheme:dark){:root{--g:#16181D;--i:#E9E6DF;--s:#A9AEB8;--l:rgba(233,230,223,.14);--a:#3D6BFF}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--g);color:var(--i);font:17px/1.55 Barlow,system-ui,sans-serif}
main{max-width:440px;width:100%;border:1px solid var(--l);border-radius:14px;padding:28px}h1{margin:0 0 10px;font-size:24px;line-height:1.25}p{margin:0 0 14px;color:var(--s)}
strong{color:var(--i)}button{font:inherit;font-weight:600;padding:10px 16px;border-radius:10px;border:1px solid var(--a);background:var(--a);color:#fff;cursor:pointer}
button:focus-visible{outline:3px solid var(--a);outline-offset:2px}
</style></head><body><main><h1>You are signed in, but not for this tool</h1>
<p>Signed in as <strong>${escapeHtml(sub)}</strong>. This account does not have access to <strong>${escapeHtml(tool)}</strong> yet. Ask Sam to add it.</p>
<form method="post" action="${escapeHtml(logoutUrl(loginUrl))}"><input type="hidden" name="return" value="${escapeHtml(home)}"><button>Use another account</button></form>
</main></body></html>`;
  return new Response(html, {
    status: 403,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

const CHIP_STYLE = [
  "position:fixed;right:16px;bottom:16px;z-index:50;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 32px)",
  "padding:6px 6px 6px 12px;border:1px solid var(--bp-line-faint,rgba(127,127,127,.3));border-radius:999px",
  "background:var(--bp-panel,Canvas);color:var(--bp-soft,CanvasText);font:13px/1.2 var(--font-body,system-ui,sans-serif);backdrop-filter:blur(8px)",
].join(";");
const CHIP_BUTTON =
  "font:inherit;font-weight:600;padding:5px 10px;border-radius:999px;border:1px solid var(--bp-line-faint,rgba(127,127,127,.3));background:transparent;color:var(--bp-ink,CanvasText);cursor:pointer";

/** Fallback for pages without the shared header: a small "signed in as" pill, bottom right. */
function accountChip(sub: string, loginUrl: string, home: string, switcher: string): string {
  return `<div class="sso-chip" style="${CHIP_STYLE}">${switcher}<form method="post" action="${escapeHtml(logoutUrl(loginUrl))}" style="display:contents">
<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(sub)}">${escapeHtml(sub)}</span>
<input type="hidden" name="return" value="${escapeHtml(home)}"><button type="submit" style="${CHIP_BUTTON}">Sign out</button></form></div>`;
}

/** Sign out as a header link, placed just before the theme toggle every tool shares. */
function headerSignOut(sub: string, loginUrl: string, home: string): string {
  return `<form class="sso-signout" method="post" action="${escapeHtml(logoutUrl(loginUrl))}" style="display:contents">
<input type="hidden" name="return" value="${escapeHtml(home)}"><button type="submit" class="nav-link" title="Signed in as ${escapeHtml(sub)}" aria-label="Sign out ${escapeHtml(sub)}" style="appearance:none;background:none;border:0;color:inherit;cursor:pointer">Sign out</button></form>`;
}

/**
 * Tool switcher styles. Colours come from the tools' shared tokens (graphite and paper, cobalt
 * accent), with fallbacks for pages that lack them. On narrow screens the header's own Sign out and
 * "Sam's site" link hide and the menu's copies take over, so the header never wraps.
 */
const SWITCH_CSS = `
.cws-switch{position:relative;display:inline-flex;flex:none}
.cws-switch>summary{list-style:none;cursor:pointer;gap:6px;user-select:none}
.cws-switch>summary::-webkit-details-marker{display:none}
.cws-switch>summary:focus-visible{outline:2px solid var(--bp-accent,#3D6BFF);outline-offset:-4px}
.cws-switch-chev{width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:2;transition:transform .2s cubic-bezier(.2,.7,.2,1)}
.cws-switch[open] .cws-switch-chev{transform:rotate(180deg)}
.cws-switch-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:60;width:min(320px,calc(100vw - 32px));max-height:calc(100vh - 96px);overflow:auto;padding:8px;
background:var(--bp-ground,Canvas);color:var(--bp-ink,CanvasText);border:1px solid var(--bp-line-faint,rgba(127,127,127,.3));border-radius:12px;
box-shadow:0 24px 48px -24px rgba(0,0,0,.45),0 2px 6px rgba(0,0,0,.08);font:15px/1.35 var(--font-body,system-ui,sans-serif);letter-spacing:normal;text-transform:none;text-align:left}
.cws-switch-label{margin:6px 10px 6px;font:600 12px/1 var(--font-display,system-ui,sans-serif);letter-spacing:.14em;text-transform:uppercase;color:var(--bp-soft,GrayText)}
.cws-switch-list{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.cws-switch-item{position:relative;display:grid;gap:2px;padding:9px 10px 9px 14px;border-radius:8px;color:inherit;text-decoration:none}
.cws-switch-item:hover{background:rgb(var(--bp-ink-rgb,127 127 127) / .06)}
.cws-switch-item:focus-visible{outline:2px solid var(--bp-accent,#3D6BFF);outline-offset:-2px}
.cws-switch-name{font:600 17px/1.15 var(--font-display,system-ui,sans-serif);letter-spacing:.02em}
.cws-switch-blurb{font-size:13.5px;color:var(--bp-soft,GrayText)}
.cws-switch-item[aria-current]::before{content:"";position:absolute;left:4px;top:10px;bottom:10px;width:2px;border-radius:2px;background:var(--bp-accent,#3D6BFF)}
.cws-switch-item[aria-current] .cws-switch-name{color:var(--bp-accent-text,var(--bp-accent,#3D6BFF))}
.cws-switch-here{margin-left:8px;font:600 10.5px/1 var(--font-body,system-ui,sans-serif);letter-spacing:.12em;text-transform:uppercase;color:var(--bp-soft,GrayText)}
.cws-switch-rule{height:1px;margin:8px 6px;background:var(--bp-line-faint,rgba(127,127,127,.3))}
.cws-switch-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 4px 2px 10px;font-size:13px;color:var(--bp-soft,GrayText)}
.cws-switch-who{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cws-switch-out{flex:none;font:600 13px/1 var(--font-body,system-ui,sans-serif);padding:8px 12px;border-radius:999px;border:1px solid var(--bp-line-faint,rgba(127,127,127,.3));background:transparent;color:var(--bp-ink,CanvasText);cursor:pointer}
.cws-switch-out:hover{border-color:var(--bp-accent,#3D6BFF);color:var(--bp-accent-text,var(--bp-accent,#3D6BFF))}
@media (max-width:640px){.sso-signout,.site-header a.nav-link[href^="https://codewithsammy.com"]{display:none!important}}
@media (prefers-reduced-motion:reduce){.cws-switch-chev{transition:none}}
`;

/** Opens the panel on screen (below the button, or above it near the bottom), and closes on Escape or a click outside. */
const SWITCH_JS = `(()=>{const d=document.querySelector("[data-cws-switch]");if(!d)return;const s=d.querySelector("summary"),p=d.querySelector(".cws-switch-panel");
const place=()=>{const r=s.getBoundingClientRect(),w=Math.min(320,innerWidth-32);Object.assign(p.style,{position:"fixed",width:w+"px",right:"auto",left:Math.max(16,Math.min(r.right-w,innerWidth-16-w))+"px"});
if(r.top>innerHeight/2){p.style.top="auto";p.style.bottom=innerHeight-r.top+8+"px"}else{p.style.bottom="auto";p.style.top=r.bottom+8+"px"}};
d.addEventListener("toggle",()=>{if(d.open)place()});addEventListener("resize",()=>{if(d.open)place()});addEventListener("scroll",()=>{if(d.open)place()},{passive:true});
document.addEventListener("click",(e)=>{if(d.open&&!d.contains(e.target))d.open=false});
document.addEventListener("keydown",(e)=>{if(e.key==="Escape"&&d.open){d.open=false;s.focus()}})})();`;

const SUMMARY_IN_CHIP = "cws-switch-chip";
const CHIP_SUMMARY_CSS = `.${SUMMARY_IN_CHIP}{display:inline-flex;align-items:center;font-weight:600;padding:5px 10px;border-radius:999px;border:1px solid var(--bp-line-faint,rgba(127,127,127,.3))}`;

interface Account {
  sub: string;
  tool: string;
  tools: string[];
  loginUrl: string;
  home: string;
  overrides?: string;
}

/** "Tools" menu: every tool this person may use, the one they are on marked, then Lattice and sign out. */
function toolSwitcher(a: Account, summaryClass: string): string {
  const { lattice, tools } = toolLinks(a.loginUrl, a.tools, a.overrides);
  const items = tools
    .map((t) => {
      const here = t.id === a.tool;
      const href = here ? `${a.home}/` : t.url;
      return `<li><a class="cws-switch-item" href="${escapeHtml(href)}"${here ? ' aria-current="page"' : ""}><span class="cws-switch-name">${escapeHtml(t.name)}${here ? '<span class="cws-switch-here">You are here</span>' : ""}</span><span class="cws-switch-blurb">${escapeHtml(t.blurb)}</span></a></li>`;
    })
    .join("");
  return `<style data-cws-switch-style>${SWITCH_CSS}${CHIP_SUMMARY_CSS}</style><details class="cws-switch" data-cws-switch><summary class="${summaryClass}">Tools<svg class="cws-switch-chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg></summary>
<div class="cws-switch-panel"><nav aria-label="Tools"><p class="cws-switch-label">Your tools</p><ul class="cws-switch-list">${items}</ul>
<div class="cws-switch-rule"></div><a class="cws-switch-item" href="${escapeHtml(lattice)}"><span class="cws-switch-name">Lattice</span><span class="cws-switch-blurb">Sign-in, notes and who can use what</span></a><a class="cws-switch-item" href="https://codewithsammy.com/"><span class="cws-switch-name">Sam's site</span><span class="cws-switch-blurb">codewithsammy.com</span></a></nav>
<div class="cws-switch-rule"></div><form class="cws-switch-foot" method="post" action="${escapeHtml(logoutUrl(a.loginUrl))}"><span class="cws-switch-who" title="${escapeHtml(a.sub)}">${escapeHtml(a.sub)}</span><input type="hidden" name="return" value="${escapeHtml(a.home)}"><button type="submit" class="cws-switch-out">Sign out</button></form></div></details>`;
}

function addAccountUi(response: Response, a: Account): Response {
  let placed = false;
  return new HTMLRewriter()
    .on("[data-theme-toggle]", {
      element: (el) => {
        if (placed) return;
        placed = true;
        el.before(toolSwitcher(a, "nav-link") + headerSignOut(a.sub, a.loginUrl, a.home), {
          html: true,
        });
      },
    })
    .on("body", {
      element: (el) => {
        el.onEndTag((end) => {
          const chip = placed
            ? ""
            : accountChip(a.sub, a.loginUrl, a.home, toolSwitcher(a, SUMMARY_IN_CHIP));
          end.before(`${chip}<script>${SWITCH_JS}</script>`, { html: true });
        });
      },
    })
    .transform(response);
}

function withUser<R extends Request>(request: R, sub: string | null): R {
  const headers = new Headers(request.headers);
  headers.delete(SSO_USER_HEADER);
  if (sub) headers.set(SSO_USER_HEADER, sub);
  return new Request(request, { headers }) as R;
}

/**
 * Wrap a tool's Worker so every request needs a Lattice sign-in, except `publicPaths`.
 * Pages redirect to Lattice; API calls get a 401 JSON body with an `error` the UI can show.
 * Without SSO_PUBLIC_KEY the tool refuses to serve, except on localhost where it runs as `dev@localhost`.
 */
export function withSso<E extends SsoEnv>(
  options: SsoOptions,
  handler: ExportedHandler<E>,
): ExportedHandler<E> {
  const inner = handler.fetch;
  if (!inner) throw new Error("withSso needs a fetch handler");
  const publicPaths = options.publicPaths ?? [];
  return {
    ...handler,
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (isPublic(url.pathname, publicPaths)) return inner(withUser(request, null), env, ctx);

      const loginUrl = env.SSO_LOGIN_URL;
      if (!env.SSO_PUBLIC_KEY || !loginUrl) {
        if (LOCAL_HOSTS.has(url.hostname))
          return inner(withUser(request, "dev@localhost"), env, ctx);
        return json({ error: "Sign-in is not set up for this tool yet.", code: "sso-config" }, 503);
      }

      const who = await identify(request, env.SSO_PUBLIC_KEY);
      const page = wantsPage(request, url.pathname);
      const signIn = `${loginUrl}?return=${encodeURIComponent(url.href)}`;

      if (!who) {
        if (page) return Response.redirect(signIn, 302);
        return json(
          {
            error: "Your sign-in has expired. Reload the page to sign in again.",
            code: "signin",
            login: signIn,
          },
          401,
        );
      }
      if (!who.tools.includes(options.tool)) {
        if (page) return noAccessPage(who.sub, options.tool, loginUrl, url.origin);
        return json(
          { error: "This account does not have access to this tool.", code: "no-access" },
          403,
        );
      }
      if (page && who.kind === "user" && Date.now() / 1000 - who.iat > REFRESH_AFTER_S)
        return Response.redirect(signIn, 302);

      const response = await inner(withUser(request, who.sub), env, ctx);
      if (
        !page ||
        who.kind !== "user" ||
        !(response.headers.get("content-type") ?? "").includes("text/html")
      )
        return response;
      return addAccountUi(response, {
        sub: who.sub,
        tool: options.tool,
        tools: who.tools,
        loginUrl,
        home: url.origin,
        overrides: env.SSO_TOOL_URLS,
      });
    },
  };
}
