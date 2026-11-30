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
function accountChip(sub: string, loginUrl: string, home: string): string {
  return `<form class="sso-chip" method="post" action="${escapeHtml(logoutUrl(loginUrl))}" style="${CHIP_STYLE}">
<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(sub)}">${escapeHtml(sub)}</span>
<input type="hidden" name="return" value="${escapeHtml(home)}"><button type="submit" style="${CHIP_BUTTON}">Sign out</button></form>`;
}

/** Sign out as a header link, placed just before the theme toggle every tool shares. */
function headerSignOut(sub: string, loginUrl: string, home: string): string {
  return `<form class="sso-signout" method="post" action="${escapeHtml(logoutUrl(loginUrl))}" style="display:contents">
<input type="hidden" name="return" value="${escapeHtml(home)}"><button type="submit" class="nav-link" title="Signed in as ${escapeHtml(sub)}" aria-label="Sign out ${escapeHtml(sub)}" style="appearance:none;background:none;border:0;color:inherit;cursor:pointer">Sign out</button></form>`;
}

function addSignOut(response: Response, sub: string, loginUrl: string, home: string): Response {
  let placed = false;
  return new HTMLRewriter()
    .on("[data-theme-toggle]", {
      element: (el) => {
        if (placed) return;
        placed = true;
        el.before(headerSignOut(sub, loginUrl, home), { html: true });
      },
    })
    .on("body", {
      element: (el) => {
        el.onEndTag((end) => {
          if (!placed) end.before(accountChip(sub, loginUrl, home), { html: true });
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
      return addSignOut(response, who.sub, loginUrl, url.origin);
    },
  };
}
