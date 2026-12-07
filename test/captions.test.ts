import { describe, expect, it } from "vitest";
import { retime } from "../src/captions.js";
import { activePage, captionPages } from "../src/remotion/Captions.js";
import { pickCommons, scoreCommons, subjectTokens } from "../src/lib/commons.js";

const seg = { start: 10, end: 14, text: "jai shani dev", words: [ { start: 10, end: 11, word: "jai" }, { start: 11, end: 12.5, word: "shani" }, { start: 12.5, end: 14, word: "dev" } ] };

describe("retime", () => {
  it("keeps whisper word timings when the corrected line has the same word count", () => {
    const r = retime(seg, "जय शनि देव");
    expect(r.words.map((w) => w.word)).toEqual(["जय", "शनि", "देव"]);
    expect(r.words.map((w) => w.start)).toEqual([10, 11, 12.5]);
  });
  it("spreads words over the segment when the count changes", () => {
    const r = retime(seg, "जय जय शनि देव");
    expect(r.words).toHaveLength(4);
    expect(r.words[0]!.start).toBe(10);
    expect(r.words.at(-1)!.end).toBeCloseTo(14, 1);
    r.words.slice(1).forEach((w, i) => expect(w.start).toBeGreaterThanOrEqual(r.words[i]!.start));
  });
});

describe("captionPages", () => {
  it("splits on size and on pauses", () => {
    const words = [0, 1, 2, 3, 4].map((i) => ({ start: i * 0.5, end: i * 0.5 + 0.4, word: `w${i}` }));
    words.push({ start: 5, end: 5.4, word: "late" });
    const pages = captionPages([{ start: 0, end: 5.4, words }], 4);
    expect(pages.map((p) => p.words.length)).toEqual([4, 1, 1]);
  });
});

describe("commons", () => {
  const img = (title: string, license = "CC BY-SA 4.0", rank = 0, w = 1000, h = 1500) => ({ title, license, rank, url: "u", page: "p", author: "a", width: w, height: h });
  it("extracts distinctive subject words", () => {
    expect(subjectTokens("Lord Shani Dev")).toEqual(["shani"]);
    expect(subjectTokens("Maa Durga")).toEqual(["durga"]);
  });
  it("prefers on-topic public-domain paintings over temple photos and rejects off-topic hits", () => {
    const t = ["shani"];
    expect(scoreCommons(img("Untitled by Someone.jpg", "Public domain"), t)).toBe(-Infinity);
    expect(scoreCommons(img("Shani graha.JPG", "Public domain", 3), t)).toBeGreaterThan(scoreCommons(img("Shani Dev Temple.JPG", "CC BY-SA 3.0", 0), t));
    expect(scoreCommons(img("Shani Deva.jpg", "CC BY-SA 4.0", 0, 1000, 1500), t, true)).toBeGreaterThan(scoreCommons(img("Shani Deva 2.jpg", "CC BY-SA 4.0", 0, 1500, 1000), t, true));
  });
  it("drops non-free licences and small images", () => {
    const page = (title: string, lic: string, w = 1200, index = 1) => ({ index, title: `File:${title}`, imageinfo: [{ mime: "image/jpeg", width: w, height: w, url: "x", extmetadata: { LicenseShortName: { value: lic }, Artist: { value: "<a>Me</a>" } } }] });
    const r = pickCommons([page("a.jpg", "CC BY-NC 4.0"), page("b.jpg", "Public domain", 300), page("c.jpg", "CC0", 1200, 2)]);
    expect(r.map((x) => x.title)).toEqual(["c.jpg"]);
    expect(r[0]!.author).toBe("Me");
  });
});

describe("splitLines", () => {
  it("splits a long sung block at commas, pauses and the word cap", async () => {
    const { splitLines } = await import("../src/captions.js");
    const w = (start: number, word: string) => ({ start, end: start + 0.4, word });
    const words = [w(0, "दीनन"), w(0.5, "के"), w(1, "दुख,"), w(1.5, "दूर"), w(2, "करी"), w(4, "जय"), ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => w(5 + i * 0.5, `x${i}`))];
    const lines = splitLines([{ start: 0, end: 10, text: "", words }], 8);
    expect(lines.map((l) => l.words.length)).toEqual([3, 2, 8, 2]);
    expect(lines[0]!.text).toBe("दीनन के दुख,");
  });
});

describe("framedPoster", () => {
  it("frames a wide image into 9:16 without a composite error", async () => {
    const sharp = (await import("sharp")).default;
    const { framedPoster } = await import("../src/imageGenerator.js");
    const wide = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#c84" } }).png().toBuffer();
    const meta = await sharp(await framedPoster(wide, "9:16")).metadata();
    expect([meta.width, meta.height]).toEqual([1080, 1920]);
  });
});

describe("deity cut-out poster", () => {
  it("detects a plain backdrop but not a busy scene", async () => {
    const sharp = (await import("sharp")).default;
    const { hasPlainBackground } = await import("../src/imageGenerator.js");
    const plain = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#fff" } })
      .composite([{ input: { create: { width: 300, height: 500, channels: 3, background: "#a52" } }, left: 150, top: 150 }])
      .png()
      .toBuffer();
    const noise = Buffer.alloc(64 * 64 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 7919) % 256;
    const busy = await sharp(noise, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
    expect(await hasPlainBackground(plain)).toBe(true);
    expect(await hasPlainBackground(busy)).toBe(false);
  });

  it("renders a haloed poster at the video size for both ratios", async () => {
    const sharp = (await import("sharp")).default;
    const { haloPoster } = await import("../src/imageGenerator.js");
    const cut = await sharp({ create: { width: 500, height: 700, channels: 4, background: { r: 200, g: 120, b: 40, alpha: 1 } } }).png().toBuffer();
    for (const [ratio, size] of [["9:16", [1080, 1920]], ["16:9", [1920, 1080]]] as const) {
      const meta = await sharp(await haloPoster(cut, ratio)).metadata();
      expect([meta.width, meta.height]).toEqual(size);
    }
  });
});

describe("activePage", () => {
  const a = { start: 0, end: 2 }, b = { start: 2.05, end: 2.3 }, c = { start: 5, end: 6 };
  it("keeps the sung page until its last word ends", () => expect(activePage([a, b, c], 2)).toBe(a));
  it("fades in the next page before its first word", () => expect(activePage([a, b, c], 4.95)).toBe(c));
  it("after a short page ends, keeps it instead of an older page", () => expect(activePage([a, b, c], 2.4)).toBe(b));
  it("switches to the next page on the frame where it starts", () => expect(activePage([a, { start: 2, end: 3 }], 2)).toEqual({ start: 2, end: 3 }));

  it("shows nothing in a long gap", () => expect(activePage([a, b, c], 3.5)).toBeUndefined());
});
