import { ELPAIS_FEED, cleanName, isElPaisUrl, makeFetchText, parseRss, type FetchText } from "./elpais";
import { linkFromText, nameFromSlug, sameLink, stripTracking } from "./link";
import { checkHost, dnsLookup, type Lookup } from "./net";
import { hasRecipeSchema, parseRecipeHtml, type ParsedRecipe } from "./parse";
import { blockedOrBusy, retryOnce } from "./retry";

// Fetches a recipe page the owner pasted. Only public http(s) addresses: the server
// must never be pointed at itself or at a private network.

const MAX_BYTES = 3_000_000;
const MAX_INPUT = 2000;
// Everything together (look-ups, redirects, the retry, El País's feed) ends within this,
// so the owner gets an answer quickly even when the network is down.
const BUDGET_MS = 9000;
const TIMEOUT_MS = 6000;
// Only try again when there is time for a full second answer.
const RETRY_MIN_LEFT_MS = 2500;
const FEED_TIMEOUT_MS = 3000;
const FEED_MIN_LEFT_MS = 2000;

const isElPais = (u: URL) => isElPaisUrl(u.toString().replace(/^http:/, "https:"));

async function publicUrl(raw: string, resolve: Lookup, signal: AbortSignal): Promise<URL | "bad-url" | "unreachable"> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return "bad-url";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "bad-url";
  if (u.username || u.password || (u.port && u.port !== "80" && u.port !== "443")) return "bad-url";
  const host = await checkHost(u.hostname, resolve, signal);
  if (host !== "public") return host === "private" ? "bad-url" : "unreachable";
  return isElPais(u) ? elPaisLink(u) : u;
}

// El País links lose their share tags, so the saved link is the same as the feed's.
function elPaisLink(u: URL) {
  const clean = stripTracking(u);
  clean.protocol = "https:";
  return clean;
}

async function readCapped(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

// The short page El País sends to servers it blocks, sometimes with a 200.
const isBlockPage = (html: string) => html.length < 2000 && (/#cmsg/.test(html) || /<title>\s*elpais\.com\s*<\/title>/i.test(html));

// `partial`: an El País recipe whose ingredients could not be read. "blocked": El País would
// not let us read the page, so the name and photo come from its feed or the link.
// "no-ingredients": the page was read but its recipe lists no ingredients.
// `lang`: the language the name is written in, when known.
export type FetchResult =
  | { ok: true; recipe: ParsedRecipe; url: string; partial?: "blocked" | "no-ingredients"; lang?: "es" }
  | { ok: false; reason: "bad-url" | "unreachable" | "no-recipe" };

export type FetchDeps = { fetch?: typeof fetch; lookup?: Lookup; retryDelayMs?: number; budgetMs?: number };

// What reading the page gave, before any El País fallback.
type Read =
  | { kind: "recipe"; recipe: ParsedRecipe; url: string; schema: boolean }
  | { kind: "blocked" }
  | { kind: "error"; reason: "bad-url" | "unreachable" | "no-recipe" };

type Get = (u: string | URL, init: RequestInit) => Promise<Response | null>;

export async function fetchRecipe(raw: string, deps: FetchDeps = {}): Promise<FetchResult> {
  const { fetch: fetchImpl = fetch, lookup: resolve = dnsLookup, retryDelayMs, budgetMs = BUDGET_MS } = deps;
  const ends = Date.now() + budgetMs;
  const left = () => ends - Date.now();
  const deadline = AbortSignal.timeout(budgetMs);
  const link = linkFromText(raw.slice(0, MAX_INPUT));
  const start = link ? await publicUrl(link, resolve, deadline) : "bad-url";
  if (start === "bad-url") return { ok: false, reason: "bad-url" };
  // One retry in all, and only with time left for it.
  let retries = 1;
  const get: Get = (u, init) =>
    retryOnce(
      () => fetchImpl(u, { ...init, signal: AbortSignal.any([deadline, AbortSignal.timeout(TIMEOUT_MS)]) }),
      retryDelayMs,
      () => left() > RETRY_MIN_LEFT_MS && retries-- > 0,
    );

  const feedFetch = () =>
    left() > FEED_MIN_LEFT_MS ? makeFetchText({ fetch: fetchImpl, lookup: resolve, timeoutMs: Math.min(FEED_TIMEOUT_MS, left()) }) : null;
  if (start === "unreachable") {
    // The name could not be looked up: for El País, still a form to fill in from the link.
    const u = new URL(link!);
    return isElPais(u) ? elPaisFallback(elPaisLink(u), feedFetch(), deadline) : { ok: false, reason: "unreachable" };
  }
  const read = await readRecipe(start, get, resolve, deadline);
  if (!isElPais(start)) {
    if (read.kind === "recipe") return { ok: true, recipe: read.recipe, url: read.url };
    return { ok: false, reason: read.kind === "blocked" ? "unreachable" : read.reason };
  }
  if (read.kind === "error") return { ok: false, reason: read.reason };
  if (read.kind === "recipe") {
    // An El País page without a Recipe is an article, not something to cook.
    if (!read.schema) return { ok: false, reason: "no-recipe" };
    const recipe = { ...read.recipe, name: cleanName(read.recipe.name) };
    if (recipe.ingredients.length) return { ok: true, recipe, url: read.url, lang: "es" };
    return { ok: true, recipe, url: read.url, partial: "no-ingredients", lang: "es" };
  }
  return elPaisFallback(start, feedFetch(), deadline);
}

async function readRecipe(start: URL, get: Get, resolve: Lookup, deadline: AbortSignal): Promise<Read> {
  let url = start;
  // TheMealDB pages have an API; use it rather than the page.
  const mealdb = url.hostname.endsWith("themealdb.com") && url.pathname.match(/\/meal\/(\d+)/);
  if (mealdb) {
    const res = await get(`https://www.themealdb.com/api/json/v1/1/lookup.php?i=${mealdb[1]}`, {});
    const m = ((await res?.json().catch(() => null)) as { meals?: Record<string, string | null>[] } | null)?.meals?.[0];
    if (!m) return { kind: "error", reason: "unreachable" };
    const ingredients: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const n = m[`strIngredient${i}`]?.trim();
      if (n) ingredients.push([m[`strMeasure${i}`]?.trim(), n].filter(Boolean).join(" "));
    }
    return { kind: "recipe", url: url.toString(), schema: true, recipe: { name: m.strMeal ?? "", ingredients, image: m.strMealThumb ? `${m.strMealThumb}/small` : null } };
  }

  // Follow redirects by hand so each hop is checked too.
  for (let hop = 0; hop < 4; hop++) {
    const res = await get(url, {
      redirect: "manual",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; FamilyMealPlanner/1.0)", Accept: "text/html" },
    });
    // No answer in time, or a refusal: the site may be blocking servers.
    if (!res || blockedOrBusy(res.status)) return { kind: "blocked" };
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) {
      const to = await publicUrl(new URL(next, url).toString(), resolve, deadline);
      if (to === "bad-url") return { kind: "error", reason: "bad-url" };
      if (to === "unreachable") return { kind: "blocked" };
      url = to;
      continue;
    }
    if (!res.ok) return { kind: "error", reason: "unreachable" };
    const html = await readCapped(res).catch(() => null);
    if (html === null || isBlockPage(html)) return { kind: "blocked" };
    const recipe = parseRecipeHtml(html, url.toString());
    return recipe ? { kind: "recipe", recipe, url: url.toString(), schema: hasRecipeSchema(html) } : { kind: "error", reason: "no-recipe" };
  }
  return { kind: "error", reason: "unreachable" };
}

// El País blocks most requests from servers. Its feed still answers, so the name and photo
// come from there; a recipe no longer in the feed, or no time left to ask, gets its name from the link.
async function elPaisFallback(url: URL, fetchText: FetchText | null, deadline: AbortSignal): Promise<FetchResult> {
  const xml = fetchText ? await fetchText(ELPAIS_FEED, deadline).catch(() => null) : null;
  const item = xml ? parseRss(xml).find((i) => sameLink(i.link, url.toString())) : undefined;
  const name = item ? cleanName(item.title) : nameFromSlug(url.toString());
  return { ok: true, url: url.toString(), partial: "blocked", lang: "es", recipe: { name, ingredients: [], image: item?.image ?? null } };
}
