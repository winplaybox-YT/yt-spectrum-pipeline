import { fetchWithTimeout } from "./http.js";

/** Freely licensed reference images from Wikimedia Commons (CC0 / PD / CC BY / CC BY-SA; never NC/ND). */
const UA = "yt-spectrum-pipeline/1.0 (https://github.com/winplaybox-YT/yt-spectrum-pipeline; credits in descriptions)";
const FREE = /^(cc0|public domain|pd\b|pd-|cc[- ]by(-sa)?[- ]?\d|cc[- ]by(-sa)?$|attribution|no restrictions)/i;
const NOT_FREE = /\b(nc|nd|non-?commercial|no ?deriv|fair use)\b/i;

export interface CommonsImage {
  title: string;
  url: string;
  page: string;
  license: string;
  author: string;
  width?: number;
  height?: number;
}

export type Candidate = CommonsImage & { rank: number };

interface CommonsPage {
  index?: number;
  title: string;
  imageinfo?: Array<{
    mime?: string;
    width?: number;
    height?: number;
    thumburl?: string;
    url?: string;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: string }>;
  }>;
}

const strip = (html: string) => html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

const GENERIC = new Set(["lord", "dev", "deva", "devi", "god", "goddess", "shri", "sri", "shree", "maa", "mata", "bhagwan", "bhagavan", "ji", "the", "of", "and", "baba", "swami"]);

/** Distinctive words of a subject ("Lord Shani Dev" -> ["shani"]) used to reject off-topic search hits. */
export function subjectTokens(subject: string): string[] {
  return subject
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !GENERIC.has(w));
}

/** Higher = better poster: on-topic title, artwork over photos of temples/documents, public domain over share-alike. */
export function scoreCommons(img: Candidate, tokens: string[], portrait?: boolean): number {
  const t = img.title.toLowerCase();
  if (tokens.length && !tokens.some((k) => t.includes(k))) return -Infinity;
  let s = 0;
  if (/^(cc0|public domain|pd)/i.test(img.license)) s += 3;
  if (/paint|ravi varma|chitra|illustrat|artwork|lithograph|miniature|pahari|kangra|rajput|mysore|tanjore|deva\b|graha/.test(t)) s += 2;
  if (/temple|mandir|certific|record|museum|map\b|panorama|shila|board|banner|poster|logo|book|stamp|coin/.test(t)) s -= 4;
  if (/statue|idol|murti|sculpt/.test(t)) s -= 1;
  if (portrait !== undefined && img.width && img.height && img.height > img.width === portrait) s += 1.5;
  return s - img.rank / 10;
}

/** Pure: freely licensed, large-enough bitmaps from a Commons search response, in search rank order. */
export function pickCommons(pages: CommonsPage[], minSide = 700): Array<Candidate> {
  return pages
    .map((p) => ({ p, i: p.imageinfo?.[0] }))
    .filter(({ i }) => i && /image\/(jpeg|png)/.test(i.mime ?? "") && Math.min(i.width ?? 0, i.height ?? 0) >= minSide)
    .filter(({ i }) => {
      const lic = i!.extmetadata?.LicenseShortName?.value ?? "";
      return FREE.test(lic) && !NOT_FREE.test(lic);
    })
    .sort((a, b) => (a.p.index ?? 99) - (b.p.index ?? 99))
    .map(({ p, i }, rank) => ({
      rank,
      title: p.title.replace(/^File:/, ""),
      url: i!.thumburl || i!.url!,
      page: i!.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
      license: i!.extmetadata?.LicenseShortName?.value ?? "",
      author: strip(i!.extmetadata?.Artist?.value ?? "") || "Unknown author",
      width: i!.width,
      height: i!.height,
    }));
}

export async function searchCommons(q: string): Promise<Array<Candidate>> {
  const u = new URL("https://commons.wikimedia.org/w/api.php");
  Object.entries({
    action: "query",
    format: "json",
    generator: "search",
    gsrnamespace: "6",
    gsrlimit: "25",
    gsrsearch: `${q} filetype:bitmap`,
    prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata",
    iiurlwidth: "2000",
    iiextmetadatafilter: "LicenseShortName|Artist",
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetchWithTimeout(u.toString(), { headers: { "user-agent": UA }, timeoutMs: 30_000 });
  if (!r.ok) throw new Error(`Commons search HTTP ${r.status}`);
  const j = (await r.json()) as { query?: { pages?: Record<string, CommonsPage> } };
  return pickCommons(Object.values(j.query?.pages ?? {}));
}

export type Chooser = (candidates: Array<{ image: CommonsImage; data: Buffer }>) => Promise<number>;

/**
 * Best on-topic free image across all queries (subject first), downloaded. `choose` (e.g. a vision model) may pick
 * among the top candidates; it returns an index, or -1 to keep the heuristic order.
 */
export async function fetchCommonsImage(
  subject: string | undefined,
  queries: string[],
  opts: { portrait?: boolean; choose?: Chooser } = {},
): Promise<{ image: CommonsImage; data: Buffer } | null> {
  const tokens = subjectTokens(subject ?? "");
  const qs = [...new Set([...(subject ? [subject, `${subject} painting`] : []), ...queries])].slice(0, 6);
  const seen = new Map<string, { img: CommonsImage; score: number }>();
  for (const q of qs) {
    for (const img of await searchCommons(q).catch(() => [])) {
      const score = scoreCommons(img, tokens, opts.portrait);
      if (score > (seen.get(img.title)?.score ?? -Infinity)) seen.set(img.title, { img, score });
    }
  }
  const ranked = [...seen.values()].filter((c) => c.score > -Infinity).sort((a, b) => b.score - a.score);
  const got: Array<{ image: CommonsImage; data: Buffer }> = [];
  for (const { img } of ranked.slice(0, opts.choose ? 5 : 2)) {
    const r = await fetchWithTimeout(img.url, { headers: { "user-agent": UA }, timeoutMs: 60_000 }).catch(() => null);
    if (!r?.ok) continue;
    const { rank: _rank, ...image } = img as Candidate;
    got.push({ image, data: Buffer.from(await r.arrayBuffer()) });
    if (!opts.choose) break;
  }
  if (got.length > 1 && opts.choose) {
    const i = await opts.choose(got).catch(() => -1);
    if (i >= 0 && i < got.length) return got[i]!;
  }
  return got[0] ?? null;
}

export const creditLine = (c: CommonsImage) => `Image: "${c.title}" by ${c.author}, ${c.license}, via Wikimedia Commons (${c.page})`;
