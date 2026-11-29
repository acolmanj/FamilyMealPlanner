import { cleanName } from "./elpais";

// Turning what someone pasted into a clean recipe link. No network here.

// Punctuation that sticks to the end of a link in a sentence or a share text.
const TRAIL = /[.,;:!?)\]}»”"'’…]+$/;
const LINK = /https?:\/\/[^\s<>"«»“”]+/gi;
const BARE_ELPAIS = /(?:^|[\s(«“"])((?:[a-z0-9-]+\.)*elpais\.com\/[^\s<>"«»“”]*)/i;

// The El País app shares "Title https://elpais.com/...", sometimes on two lines. The first
// El País link wins, else the first http(s) link; a bare "elpais.com/..." is taken as https.
export function linkFromText(raw: string): string | null {
  const links = [...raw.matchAll(LINK)].map((m) => m[0].replace(TRAIL, "")).filter(Boolean);
  const elpais = links.find((l) => /^https?:\/\/([a-z0-9-]+\.)*elpais\.com([/:?#]|$)/i.test(l));
  const first = elpais ?? links[0];
  if (first) return first;
  const bare = raw.match(BARE_ELPAIS);
  return bare ? `https://${bare[1].replace(TRAIL, "")}` : null;
}

const TRACKING = /^(ssm|utm_.*|outputtype|rel|prm|int|ref|sma)$/i;

// Share and campaign tags on El País links, so the saved link matches the feed's.
export function stripTracking(u: URL): URL {
  const c = new URL(u);
  for (const k of [...c.searchParams.keys()]) if (TRACKING.test(k)) c.searchParams.delete(k);
  c.hash = "";
  return c;
}

// The same page, whatever query string or #part either link carries.
export function sameLink(a: string, b: string) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const host = (u: URL) => u.host.replace(/^www\./, "");
    return host(x) === host(y) && x.pathname.replace(/\/$/, "") === y.pathname.replace(/\/$/, "");
  } catch {
    return false;
  }
}

// A name from the link itself: ".../sopa-de-cebolla-la-receta-rapida-para-vagos.html" ->
// "Sopa de cebolla". Old links end in numbers ("1610986413_134931.html"): no name then.
export function nameFromSlug(raw: string) {
  let slug: string;
  try {
    slug = decodeURIComponent(new URL(raw).pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    return "";
  }
  slug = slug.replace(/\.html?$/i, "");
  if (!/\p{L}{2}/u.test(slug)) return "";
  let words = slug.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().replace(/^c[oó]mo hacer (una? |el |la |los |las )?/i, "");
  // El Comidista adds a tagline after the dish: "... la receta clásica de ...".
  const cut = words.match(/^(.*?)\s+(?:la|una)\s+receta\b/i);
  if (cut && cut[1].trim().split(" ").length >= 2) words = cut[1].trim();
  return cleanName(words.charAt(0).toUpperCase() + words.slice(1));
}
