import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ELPAIS_FEED } from "../lib/recipes/elpais";
import { fetchRecipe, type FetchDeps } from "../lib/recipes/fetch";
import { linkFromText, nameFromSlug, sameLink, stripTracking } from "../lib/recipes/link";
import { isPrivate } from "../lib/recipes/net";
import { cleanIngredientLines } from "../lib/recipes/parse";

const feed = readFileSync(join(__dirname, "fixtures/elpais/feed.xml"), "utf8");
const BLOCK = `<html lang="en"><head><title>elpais.com</title><style>#cmsg{animation: A 1.5s;}</style></head><body></body></html>`;
const ld = (recipe: object) => `<html><head><script type="application/ld+json">${JSON.stringify({ "@type": "Recipe", ...recipe })}</script></head></html>`;
const RECIPE = ld({ name: "Pollo al ajillo", recipeIngredient: ["1 pollo", "6 dientes de ajo"] });

// A fake network: each address answers from a list, one answer per request (the last repeats).
// A number is a status (403 sends the block page), "hang" never answers until cut short,
// "fail" is a failed connection, any other text is a 200 page.
function net(routes: Record<string, (number | string)[]>, extra: Partial<FetchDeps> = {}) {
  const calls: string[] = [];
  const fetch = (async (u: string | URL, init?: RequestInit) => {
    const url = String(u);
    calls.push(url);
    const answers = routes[url.replace(/\?.*$/, "")] ?? [404];
    const a = answers[Math.min(calls.filter((c) => c === url).length - 1, answers.length - 1)];
    if (a === "fail") throw new TypeError("fetch failed");
    if (a === "hang")
      return new Promise<Response>((_, fail) => {
        const s = init?.signal;
        if (s?.aborted) fail(s.reason);
        s?.addEventListener("abort", () => fail(s.reason));
      });
    return typeof a === "number" ? new Response(a === 403 ? BLOCK : "", { status: a }) : new Response(a, { status: 200 });
  }) as typeof globalThis.fetch;
  const deps: FetchDeps = { fetch, lookup: async () => [{ address: "93.184.216.34" }], retryDelayMs: 1, ...extra };
  return { calls, deps };
}

const GARBANZOS = "https://elpais.com/gastronomia/recetas/2026-11-09/garbanzos-con-espinacas-y-huevo.html";
const RISOTTO = "https://elpais.com/gastronomia/el-comidista/2026-11-26/risotto-de-calabaza-y-queso-gallego.html";
const OLD = "https://elpais.com/gastronomia/recetas/2021/01/18/receta/1610986413_134931.html";

describe("pasted recipe links", () => {
  it("finds the link in what the El País app shares", () => {
    expect(linkFromText(`Risotto de calabaza y queso gallego ${RISOTTO}`)).toBe(RISOTTO);
    expect(linkFromText(`Risotto de calabaza y queso gallego\n${RISOTTO}?ssm=whatsapp`)).toBe(`${RISOTTO}?ssm=whatsapp`);
    expect(linkFromText(`Mira esta receta: «${RISOTTO}».`)).toBe(RISOTTO);
    expect(linkFromText(`(${RISOTTO})`)).toBe(RISOTTO);
    expect(linkFromText(`${RISOTTO}.`)).toBe(RISOTTO);
    expect(linkFromText(`${RISOTTO}…`)).toBe(RISOTTO);
    expect(linkFromText("elpais.com/gastronomia/recetas/x.html")).toBe("https://elpais.com/gastronomia/recetas/x.html");
    expect(linkFromText("  https://example.com/soup  ")).toBe("https://example.com/soup");
    expect(linkFromText("Lentejas de mi madre")).toBeNull();
    expect(linkFromText("notelpais.com/x")).toBeNull();
    expect(linkFromText("ftp://example.com/x")).toBeNull();
  });

  it("prefers the El País link when the text holds several", () => {
    expect(linkFromText(`Vía https://t.co/abc ${RISOTTO} https://elpais.com/otra.html`)).toBe(RISOTTO);
    expect(linkFromText("https://example.com/a and https://example.com/b")).toBe("https://example.com/a");
  });

  it("drops share tags from El País links and compares links without them", () => {
    const u = stripTracking(new URL(`${RISOTTO}?ssm=whatsapp&utm_source=app&outputType=amp&id=7#comentarios`));
    expect(u.toString()).toBe(`${RISOTTO}?id=7`);
    expect(stripTracking(new URL(`${RISOTTO}?rel=mas&prm=x&int=y&ref=z&sma=1`)).toString()).toBe(RISOTTO);
    expect(sameLink(`${RISOTTO}?ssm=x`, `${RISOTTO}#top`)).toBe(true);
    expect(sameLink(RISOTTO.replace("://", "://www."), RISOTTO)).toBe(true);
    expect(sameLink(RISOTTO, GARBANZOS)).toBe(false);
  });

  it("makes a name from the link", () => {
    expect(nameFromSlug("https://elpais.com/gastronomia/el-comidista/2026-01-10/sopa-de-cebolla-la-receta-rapida-para-vagos.html")).toBe("Sopa de cebolla");
    expect(nameFromSlug("https://elpais.com/gastronomia/el-comidista/2026-02-01/crema-de-zanahoria-la-receta-con-jengibre-y-naranja.html")).toBe("Crema de zanahoria");
    expect(nameFromSlug("https://elpais.com/gastronomia/el-comidista/2025-05-01/arroz-tres-delicias-la-receta-clasica-de-los-chinos.html")).toBe("Arroz tres delicias");
    expect(nameFromSlug(OLD)).toBe("");
    expect(nameFromSlug(RISOTTO)).toBe("Risotto de calabaza y queso gallego");
    expect(nameFromSlug("https://elpais.com/x/como-hacer-una-tortilla-de-patatas-jugosa.html")).toBe("Tortilla de patatas jugosa");
    // Too short a name before "la receta": the whole slug is kept.
    expect(nameFromSlug("https://elpais.com/x/migas-la-receta-de-la-abuela.html")).toBe("Migas la receta de la abuela");
  });

  it("drops bullets, a heading and empty lines from pasted ingredients", () => {
    expect(
      cleanIngredientLines(["Ingredientes:", "• 2 cebollas", "", "  - sal", "* 1 l de caldo", "· pimienta", "– aceite", "◦ ajo", "▪ perejil", "1. arroz", "2) agua", "   ", "1,5 kg patatas", "1.5 kg patatas"]),
    ).toEqual(["2 cebollas", "sal", "1 l de caldo", "pimienta", "aceite", "ajo", "perejil", "1. arroz", "2) agua", "1,5 kg patatas", "1.5 kg patatas"]);
  });
});

describe("private addresses", () => {
  it.each(["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "fec0::1", "fd00::1", "fe80::1"])(
    "refuses %s",
    (ip) => expect(isPrivate(ip)).toBe(true),
  );
  it("allows public ones", () => {
    expect(isPrivate("93.184.216.34")).toBe(false);
    expect(isPrivate("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("never fetches a private address, an odd port or a link with a user name", async () => {
    const { calls, deps } = net({});
    for (const u of ["Look http://127.0.0.1/admin", "https://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/latest", "http://[::7f00:1]/", "http://[64:ff9b::a9fe:a9fe]/", "https://example.com:8443/x", "https://me@example.com/x"])
      expect(await fetchRecipe(u, deps), u).toEqual({ ok: false, reason: "bad-url" });
    expect(await fetchRecipe("https://intranet.example.com/x", { ...deps, lookup: async () => [{ address: "10.0.0.5" }] })).toEqual({ ok: false, reason: "bad-url" });
    // Not even an El País name that points inside.
    expect(await fetchRecipe(RISOTTO, { ...deps, lookup: async () => [{ address: "::ffff:7f00:1" }] })).toEqual({ ok: false, reason: "bad-url" });
    expect(calls).toEqual([]);
  });
});

describe("reading a recipe link", () => {
  it("fills in the name and photo from the feed when El País blocks the page", async () => {
    const { calls, deps } = net({ [GARBANZOS]: [403], [ELPAIS_FEED]: [feed] });
    const r = await fetchRecipe(`Receta de garbanzos con espinacas y huevo\n${GARBANZOS}?ssm=whatsapp`, deps);
    expect(r).toEqual({
      ok: true,
      partial: "blocked",
      lang: "es",
      url: GARBANZOS,
      recipe: { name: "Garbanzos con espinacas y huevo", ingredients: [], image: "https://imagenes.elpais.com/resizer/v2/garbanzos.jpg" },
    });
    // The page was tried twice, without its share tag; never more.
    expect(calls.filter((c) => c.startsWith(GARBANZOS))).toEqual([GARBANZOS, GARBANZOS]);
  });

  it("matches the feed with or without www", async () => {
    const www = GARBANZOS.replace("://", "://www.");
    const { deps } = net({ [www]: [403], [ELPAIS_FEED]: [feed] });
    expect(await fetchRecipe(www, deps)).toMatchObject({ partial: "blocked", recipe: { name: "Garbanzos con espinacas y huevo" } });
  });

  it("treats the short block page as blocked even with a 200", async () => {
    const { deps } = net({ [GARBANZOS]: [BLOCK], [ELPAIS_FEED]: [feed] });
    expect(await fetchRecipe(GARBANZOS, deps)).toMatchObject({ ok: true, partial: "blocked", recipe: { name: "Garbanzos con espinacas y huevo" } });
  });

  it("names a blocked recipe from its link when it is not in the feed, or leaves the name empty", async () => {
    const { deps } = net({ [RISOTTO]: ["fail"], [ELPAIS_FEED]: [feed] });
    expect(await fetchRecipe(RISOTTO, deps)).toMatchObject({ ok: true, partial: "blocked", recipe: { name: "Risotto de calabaza y queso gallego", ingredients: [], image: null } });
    // The feed is down too: still a form to fill in.
    const down = net({ [OLD]: [403], [ELPAIS_FEED]: [503] });
    expect(await fetchRecipe(OLD, down.deps)).toMatchObject({ ok: true, partial: "blocked", recipe: { name: "", ingredients: [] } });
  });

  it("answers quickly when there is no network at all", async () => {
    const { calls, deps } = net({}, { lookup: async () => Promise.reject(new Error("ENOTFOUND")) });
    const t0 = Date.now();
    expect(await fetchRecipe(RISOTTO, deps)).toMatchObject({ ok: true, partial: "blocked", recipe: { name: "Risotto de calabaza y queso gallego" } });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(calls).toEqual([]);
    expect(await fetchRecipe("https://example.com/soup", deps)).toEqual({ ok: false, reason: "unreachable" });
  });

  it("gives up on a name look-up or a page that hangs when the time is up, with no retry", async () => {
    const hangingDns = net({}, { budgetMs: 300, lookup: () => new Promise(() => {}) });
    let t0 = Date.now();
    expect(await fetchRecipe(RISOTTO, hangingDns.deps)).toMatchObject({ ok: true, partial: "blocked", recipe: { name: "Risotto de calabaza y queso gallego" } });
    expect(Date.now() - t0).toBeLessThan(1000);

    const hangingPage = net({ [RISOTTO]: ["hang"], [ELPAIS_FEED]: [feed] }, { budgetMs: 300 });
    t0 = Date.now();
    expect(await fetchRecipe(RISOTTO, hangingPage.deps)).toMatchObject({ ok: true, partial: "blocked" });
    expect(Date.now() - t0).toBeLessThan(1000);
    // One try, and no feed look-up with so little time left.
    expect(hangingPage.calls).toEqual([RISOTTO]);
  });

  it("does not try again when there is not enough time left", async () => {
    const { calls, deps } = net({ "https://example.com/soup": [403, RECIPE] }, { budgetMs: 2000 });
    expect(await fetchRecipe("https://example.com/soup", deps)).toEqual({ ok: false, reason: "unreachable" });
    expect(calls.length).toBe(1);
  });

  it("uses the page when the second try gets through", async () => {
    const url = "https://elpais.com/gastronomia/el-comidista/2026-11-04/pollo-al-ajillo.html";
    const { calls, deps } = net({ [url]: [403, RECIPE] });
    expect(await fetchRecipe(url, deps)).toEqual({ ok: true, url, lang: "es", recipe: { name: "Pollo al ajillo", ingredients: ["1 pollo", "6 dientes de ajo"], image: null } });
    expect(calls).toEqual([url, url]);
  });

  it("keeps the page's name when its recipe has no ingredients", async () => {
    const { deps } = net({ [RISOTTO]: [ld({ name: "Receta de risotto de calabaza", recipeIngredient: [] })], [ELPAIS_FEED]: [feed] });
    expect(await fetchRecipe(RISOTTO, deps)).toEqual({ ok: true, url: RISOTTO, partial: "no-ingredients", lang: "es", recipe: { name: "Risotto de calabaza", ingredients: [], image: null } });
  });

  it("keeps a missing El País page or an article without a recipe as an error", async () => {
    const missing = net({ [RISOTTO]: [404] });
    expect(await fetchRecipe(RISOTTO, missing.deps)).toEqual({ ok: false, reason: "unreachable" });
    expect(missing.calls).toEqual([RISOTTO]);
    const article = net({ [RISOTTO]: [`<html><head><title>Los diez mejores cocidos de Madrid</title></head><body>${"texto ".repeat(500)}</body></html>`] });
    expect(await fetchRecipe(RISOTTO, article.deps)).toEqual({ ok: false, reason: "no-recipe" });
  });

  it("still gives errors for other sites, after one more try", async () => {
    const { calls, deps } = net({ "https://example.com/soup": [403] });
    expect(await fetchRecipe("Soup https://example.com/soup", deps)).toEqual({ ok: false, reason: "unreachable" });
    expect(calls).toEqual(["https://example.com/soup", "https://example.com/soup"]);
    const empty = net({ "https://example.com/soup": ["<html><body>Nothing here</body></html>"] });
    expect(await fetchRecipe("https://example.com/soup", empty.deps)).toEqual({ ok: false, reason: "no-recipe" });
    const missing = net({});
    expect(await fetchRecipe("https://example.com/soup", missing.deps)).toEqual({ ok: false, reason: "unreachable" });
    expect(missing.calls).toEqual(["https://example.com/soup"]);
    expect(await fetchRecipe("not a link", deps)).toEqual({ ok: false, reason: "bad-url" });
  });
});
