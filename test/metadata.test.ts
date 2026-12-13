import { describe, expect, it } from "vitest";
import { LIMITS, normalizeHeadline, normalizeMetadata, normalizeTags, parseJsonLoose, parseMetadata } from "../src/metadataGenerator.js";

const src = { videoId: "dQw4w9WgXcQ", url: "https://youtu.be/dQw4w9WgXcQ", title: "Source", description: "", tags: [] };
const cfg = { CTA_TEXT: "Subscribe", CTA_LINKS: "" };

describe("metadata normalization", () => {
  it("enforces YouTube limits", () => {
    const m = normalizeMetadata({ title: "x".repeat(300), description: "<b>y</b>".repeat(2000), tags: Array.from({ length: 200 }, (_, i) => `tag number ${i}`), thumbnailHeadline: "one two three four five six seven" }, src, "16:9", cfg);
    expect(m.title.length).toBeLessThanOrEqual(LIMITS.title);
    expect(m.description.length).toBeLessThanOrEqual(LIMITS.description);
    expect(m.description).not.toMatch(/[<>]/);
    expect(m.tags.join(",").length).toBeLessThanOrEqual(LIMITS.tagsTotal);
    expect(m.thumbnailHeadline.split(/\s+/).length).toBeLessThanOrEqual(5);
  });
  it("adds #Shorts for 9:16", () => {
    expect(normalizeMetadata({ title: "Hello" }, src, "9:16", cfg).title).toMatch(/#Shorts/);
  });
  it("cleans tags", () => {
    expect(normalizeTags(["#Lofi", "lofi", 'a,"b"', "<x>", "  "])).toEqual(["lofi", "a b", "x"]);
  });
  it("falls back for empty headlines", () => expect(normalizeHeadline("", "Big Idea Here")).toBe("Big Idea Here"));
  it("parses fenced JSON", () => expect(parseJsonLoose('```json\n{"title":"T"}\n```').title).toBe("T"));
});

describe("clampBytes", () => {
  it("keeps Devanagari descriptions within 5000 UTF-8 bytes", async () => {
    const { clampBytes } = await import("../src/metadataGenerator.js");
    const s = "नमस्ते दुनिया ".repeat(600);
    const out = clampBytes(s, 5000);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(5000);
    expect(out.length).toBeGreaterThan(1000);
  });
});

describe("withCredit", () => {
  it("keeps the whole credit when the description is near the byte limit", async () => {
    const { withCredit } = await import("../src/pipelineOrchestrator.js");
    const { LIMITS } = await import("../src/metadataGenerator.js");
    const credit = 'Image: "Shani graha.JPG" by E. A. Rodrigues, Public domain, via Wikimedia Commons (https://commons.wikimedia.org/wiki/File:Shani_graha.JPG)';
    const out = withCredit("शनि ".repeat(2000), credit);
    expect(out.endsWith(credit)).toBe(true);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(LIMITS.description);
  });
});

describe("free fallback without AI", () => {
  const shani = { ...src, title: "शनि चालीसा | Shani Chalisa", tags: ["bhajan"] };
  it("detects the deity from the source for the Commons poster", async () => {
    const { withDeity } = await import("../src/metadataGenerator.js");
    const m = withDeity({}, shani);
    expect(m.subject).toBe("Shani Dev");
    expect(m.imageQueries?.[0]).toBe("Shani Dev painting");
    expect(withDeity({ subject: "Lord Hanuman" }, shani).subject).toBe("Lord Hanuman");
    expect(withDeity({}, { ...src, title: "Lofi beats" }).subject).toBeUndefined();
  });
  it("uses the source metadata when Gemini is out of quota", async () => {
    const { MetadataGenerator } = await import("../src/metadataGenerator.js");
    const { HttpError } = await import("../src/lib/retry.js");
    const warn: unknown[] = [];
    const gen = new MetadataGenerator({ LLM_PROVIDER: "gemini", GEMINI_API_KEY: "k", CTA_TEXT: "", CTA_LINKS: "" } as never, { warn: (...a: unknown[]) => warn.push(a), info() {} } as never);
    (gen as unknown as { gemini: () => Promise<never> }).gemini = () => Promise.reject(new HttpError("quota", 429));
    const m = await gen.generate(shani, "9:16");
    expect(m.title).toMatch(/Shani Chalisa.*#Shorts/);
    expect(m.subject).toBe("Shani Dev");
    expect(warn).toHaveLength(1);
  });
});

describe("deity priority", () => {
  it("prefers the deity in the title over related songs in the description", async () => {
    const { withDeity } = await import("../src/metadataGenerator.js");
    expect(withDeity({}, { ...src, title: "Om Namah Shivaya", description: "Also listen: Hanuman Chalisa" }).subject).toBe("Lord Shiva");
  });
});

describe("deity keywords", () => {
  it("matches whole-word starts, not names that contain a keyword", async () => {
    const { findDeity } = await import("../src/deities.js");
    expect(findDeity("Roshani - Lofi Song")).toBeUndefined();
    expect(findDeity("Shanidev Aarti")?.en).toBe("Shani Dev");
    expect(findDeity("Mahashivratri special")?.en).toBe("Lord Shiva");
    expect(findDeity("शनि चालीसा")?.en).toBe("Shani Dev");
  });
});

describe("deity compounds", () => {
  it("matches maha compounds and skips the weekday Shanivar", async () => {
    const { findDeity } = await import("../src/deities.js");
    expect(findDeity("Mahalakshmi Aarti")?.en).toBe("Maa Lakshmi");
    expect(findDeity("Krishna Bhajan | Sung by Jaishankar")?.en).toBe("Lord Krishna");
    expect(findDeity("#MahaDev")?.en).toBe("Lord Shiva");
    expect(findDeity("#ShaniVar Krishna Bhajan")?.en).toBe("Lord Krishna");
    expect(findDeity("Shirdi Sai Baba Aarti #SaiRam")?.en).toBe("Sai Baba");
    expect(findDeity("Shanivar Special | Hanuman Chalisa")?.en).toBe("Lord Hanuman");
    expect(findDeity("शनिवार स्पेशल")).toBeUndefined();
  });
});

describe("SEO score", () => {
  const shiv = { ...src, title: "शिव पंचाक्षर स्तोत्र का अलौकिक पाठ", description: "'नमः शिवाय' के प्रत्येक अक्षर में महादेव की असीम शक्ति समाई है। सुनिए शिव पंचाक्षर स्तोत्र और पाएं आत्मिक शांति। पंचाक्षरी मंत्र का पावन पाठ।", tags: [] };

  it("puts the primary keyword in the title and the top keywords in the first 200 characters", () => {
    const m = normalizeMetadata({ ...shiv, tags: ["shiv panchakshar stotram", "lord shiva stotram", "har har mahadev bhajan", "om namah shivaya"] }, shiv, "9:16", cfg);
    expect(m.title).toBe("शिव पंचाक्षर स्तोत्र का अलौकिक पाठ | Shiv Panchakshar Stotram #Shorts");
    expect([...m.title].length).toBeLessThanOrEqual(70);
    const head = [...m.description].slice(0, 200).join("").toLowerCase();
    for (const k of ["shiv panchakshar stotram", "lord shiva stotram", "har har mahadev bhajan"]) expect(head).toContain(k);
    expect(m.description.startsWith("'नमः शिवाय'")).toBe(false);
  });

  it("keeps a title that already has the keyword, and one too long to add it", () => {
    expect(normalizeMetadata({ title: "Shiv Tandav Stotram 🔱", tags: ["shiv tandav stotram"] }, src, "16:9", cfg).title).toBe("Shiv Tandav Stotram 🔱");
    const long = "x".repeat(60);
    expect(normalizeMetadata({ title: long, tags: ["shiv tandav stotram"] }, src, "16:9", cfg).title).toBe(long);
  });

  it("adds no devotional tags for a non-deity subject", () => {
    expect(normalizeMetadata({ subject: "Rainy night" }, { ...src, tags: [] }, "16:9", cfg).tags).not.toContain("bhajan");
  });

  it("tops up tags for every canonical deity subject", async () => {
    const { DEITIES } = await import("../src/deities.js");
    for (const d of DEITIES) expect(normalizeMetadata({ subject: d.en }, { ...src, tags: [] }, "16:9", cfg).tags.length).toBeGreaterThanOrEqual(10);
  });

  it("reaches 10 tags from the deity when the source has none", () => {
    const m = normalizeMetadata({ subject: "Lord Shiva" }, shiv, "9:16", cfg);
    expect(m.tags.length).toBeGreaterThanOrEqual(10);
    expect(m.tags).toContain("shiva bhajan");
    expect(m.title).toContain("| Lord Shiva #Shorts");
  });
});

describe("AI reply types", () => {
  it("drops wrongly typed fields instead of failing", () => {
    const raw = parseMetadata('{"title":"T","tags":{"a":1},"imageQueries":["x",2],"subject":5}');
    expect(raw).toEqual({ title: "T", imageQueries: ["x"] });
    expect(() => normalizeMetadata(raw, src, "16:9", cfg)).not.toThrow();
  });
});

describe("SEO & deity prompt improvements", () => {
  it("recognizes Mahakal and other devotional keywords as Lord Shiva", async () => {
    const { findDeity } = await import("../src/deities.js");
    expect(findDeity("संपूर्ण महाकाल चालीसा लिरिक्स | Mahakal Chalisa")?.en).toBe("Lord Shiva");
    expect(findDeity("Bholenath Bhajan")?.en).toBe("Lord Shiva");
    expect(findDeity("Maa Gayatri Mantra")?.en).toBe("Maa Gayatri");
  });

  it("includes video transcript/lyrics and 100/100 SEO rules in buildPrompt", async () => {
    const { buildPrompt, slugifyKeyword } = await import("../src/metadataGenerator.js");
    const prompt = buildPrompt(src, "9:16", { CHANNEL_NAME: "WinPlayBox", CHANNEL_CONTEXT: "", CONTENT_LANGUAGE: "hi", CTA_TEXT: "", CTA_LINKS: "" }, "जय महाकाल जय महाकाल अकाल मृत्यु वो मरे");
    expect(prompt).toContain("Actual video audio transcript / lyrics:");
    expect(prompt).toContain("जय महाकाल");
    expect(prompt).toContain("Senior YouTube SEO Expert");
    expect(prompt).toContain("50-60 characters");
    expect(prompt).toContain("350-450 characters");
    expect(prompt).toContain("thumbnailBenefits");
    expect(slugifyKeyword("Mahakal Chalisa Lyrics #Shorts")).toBe("mahakal-chalisa-lyrics");
  });

  it("keeps mainKeyword at tags[0] and SS2/SS3 thumbnail fields when returned by AI", () => {
    const m = normalizeMetadata(
      {
        mainKeyword: "mahakal chalisa lyrics",
        title: "Mahakal Chalisa Lyrics | अकाल मृत्यु से रक्षा #Shorts",
        tags: ["lord shiva bhajan"],
        thumbnailHeadline: "श्री महाकाल चालीसा",
        thumbnailSubtitle: "अकाल मृत्यु से रक्षा",
        thumbnailBadge: "संपूर्ण पाठ",
        thumbnailBenefits: ["संकट रक्षा", "सकारात्मक ऊर्जा", "आत्मबल", "मानसिक शांति"],
      },
      src,
      "9:16",
      cfg,
    );
    expect(m.mainKeyword).toBe("mahakal chalisa lyrics");
    expect(m.tags[0]).toBe("mahakal chalisa lyrics");
    expect(m.title.startsWith("Mahakal Chalisa Lyrics")).toBe(true);
    expect(m.thumbnailSubtitle).toBe("अकाल मृत्यु से रक्षा");
    expect(m.thumbnailBadge).toBe("संपूर्ण पाठ");
    expect(m.thumbnailBenefits).toHaveLength(4);
  });
});

describe("description SEO sections", () => {
  const lakshmi = { ...src, title: "श्री महालक्ष्मी अष्टकम् | Mahalakshmi Ashtakam #shorts", description: "माँ लक्ष्मी की कृपा पाने के लिए सुनें।", tags: ["mahalakshmi ashtakam", "lakshmi stotram"] };
  const count = (desc: string, header: string) => desc.split(header)[1]!.split("\n\n")[0]!.trim().split("\n").length;

  it("adds topics, 30-40 keywords, 30-40 hashtags, 40-50 stacked queries and a disclaimer within 5000 bytes", () => {
    const m = normalizeMetadata({ subject: "Maa Lakshmi" }, lakshmi, "9:16", { ...cfg, CHANNEL_NAME: "Digital Immortals" });
    expect(m.description).toContain("Topics Covered in this Video");
    expect(m.description).toContain("ॐ श्रीं महालक्ष्म्यै नमः");
    expect(count(m.description, "Expanded Keywords:")).toBeGreaterThanOrEqual(30);
    expect(count(m.description, "Expanded Keywords:")).toBeLessThanOrEqual(40);
    expect(count(m.description, "Queries:")).toBeGreaterThanOrEqual(40);
    expect(count(m.description, "Queries:")).toBeLessThanOrEqual(50);
    const tags = m.description.match(/^#\S+$/gm)!;
    expect(tags.length).toBeGreaterThanOrEqual(30);
    expect(tags.length).toBeLessThanOrEqual(40);
    expect(tags).toContain("#DigitalImmortals");
    expect(m.description).toContain("Disclaimer:");
    expect(Buffer.byteLength(m.description)).toBeLessThanOrEqual(4600);
    expect(m.description.indexOf("Mahalakshmi Ashtakam")).toBeLessThan(200);
  });

  it("keeps the sections and trims the hook when the AI description is very long", () => {
    const m = normalizeMetadata({ subject: "Maa Lakshmi", description: "लक्ष्मी ".repeat(600) }, lakshmi, "16:9", cfg);
    expect(Buffer.byteLength(m.description)).toBeLessThanOrEqual(4600);
    expect(count(m.description, "Queries:")).toBeGreaterThanOrEqual(40);
    expect(m.description).toContain("Disclaimer:");
  });

  it("uses the AI's lists first and does not add sections twice", () => {
    const m = normalizeMetadata({ subject: "Maa Lakshmi", keywords: ["lakshmi ashtakam lyrics"], queries: ["ashtakam kab padhe"] }, lakshmi, "16:9", cfg);
    expect(m.description.split("Expanded Keywords:")[1]!.trim().startsWith("lakshmi ashtakam lyrics")).toBe(true);
    expect(m.description).toContain("ashtakam kab padhe");
    expect(normalizeMetadata({ description: m.description }, lakshmi, "16:9", cfg).description.match(/Expanded Keywords/g)).toHaveLength(1);
  });

  it("fills every list to its minimum for a tagless song with no known deity", () => {
    const m = normalizeMetadata({}, { ...src, title: "Mann Ki Shanti", description: "", tags: [] }, "16:9", cfg);
    const topics = m.description.split("Topics Covered in this Video:")[1]!.split("\n\n")[0]!.trim().split("\n");
    expect(topics.length).toBeGreaterThanOrEqual(5);
    expect(count(m.description, "Expanded Keywords:")).toBeGreaterThanOrEqual(30);
    expect(count(m.description, "Queries:")).toBeGreaterThanOrEqual(40);
    expect(m.description.match(/^#\S+$/gm)!.length).toBeGreaterThanOrEqual(30);
  });

  it("keeps the disclaimer when the AI returns very long phrases", () => {
    const long = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p} ${i} ${"word ".repeat(8)}`.trim());
    const m = normalizeMetadata(
      { subject: "Maa Lakshmi", description: "श्री महालक्ष्मी अष्टकम् ".repeat(300), topics: Array.from({ length: 7 }, (_, i) => `${i} ${"महालक्ष्मी ".repeat(7)}`), keywords: long(40, "kw"), queries: long(50, "q"), hashtags: long(40, "tag") },
      lakshmi, "9:16", cfg,
    );
    expect(m.description).toContain("we do not guarantee any result");
    expect(Buffer.byteLength(m.description)).toBeLessThanOrEqual(5000);
  });

  it("adds the sections when the source only has a keyword list", () => {
    const m = normalizeMetadata({ subject: "Maa Lakshmi", description: "Mahalakshmi stuti\n\nExpanded Keywords:\nlakshmi" }, lakshmi, "9:16", cfg);
    expect(m.description).toContain("Queries:");
    expect(m.description).toContain("Disclaimer:");
  });

  it("replaces old sections instead of stacking them when re-optimizing", () => {
    const first = normalizeMetadata({ subject: "Maa Lakshmi" }, lakshmi, "9:16", cfg).description;
    const again = normalizeMetadata({ subject: "Maa Lakshmi", description: `New hook\n\n${first}` }, lakshmi, "9:16", cfg).description;
    expect(again.split("Expanded Keywords:").length).toBe(2);
    expect(again.split("Disclaimer:").length).toBe(2);
    const partial = normalizeMetadata({ subject: "Maa Lakshmi", description: "Hook\n\nExpanded Keywords:\nold one" }, lakshmi, "9:16", cfg).description;
    expect(partial).not.toContain("old one");
  });

  it("keeps the artwork credit, creator disclaimers and handles CRLF when re-optimizing", () => {
    const credit = 'Image: "Lakshmi.jpg" by Raja Ravi Varma, Public domain, via Wikimedia Commons (https://commons.wikimedia.org/wiki/File:Lakshmi.jpg)';
    const first = normalizeMetadata({ subject: "Maa Lakshmi" }, lakshmi, "9:16", cfg).description;
    const old = `${"लंबा विवरण ".repeat(400)}\n\nDisclaimer: lyrics used with permission\n\n${first}\n\n${credit}`.replace(/\n/g, "\r\n");
    const again = normalizeMetadata({ subject: "Maa Lakshmi", description: old }, lakshmi, "9:16", cfg).description;
    expect(again).toContain(credit);
    expect(again.split("Expanded Keywords:").length).toBe(2);
    expect(Buffer.byteLength(again)).toBeLessThanOrEqual(5000);
    const short = normalizeMetadata({ subject: "Maa Lakshmi", description: `Hook\r\n\r\nDisclaimer: lyrics used with permission\r\n\r\n${first.replace(/\n/g, "\r\n")}` }, lakshmi, "9:16", cfg).description;
    expect(short).toContain("lyrics used with permission");
    expect(short.split("Disclaimer:").length).toBe(3);
  });

  it("moves only the credit line and drops a shortened generated disclaimer", () => {
    const credit = 'Image: "Lakshmi.jpg" by Raja Ravi Varma, Public domain, via Wikimedia Commons (https://commons.wikimedia.org/wiki/File:Lakshmi.jpg)';
    const first = normalizeMetadata({ subject: "Maa Lakshmi" }, lakshmi, "9:16", cfg).description;
    const cut = first.slice(0, first.indexOf("This video is for"));
    const again = normalizeMetadata({ subject: "Maa Lakshmi", description: `My intro prose\n${credit}\n\n${cut}` }, lakshmi, "9:16", cfg).description;
    expect(again.indexOf("My intro prose")).toBeLessThan(again.indexOf("Topics Covered"));
    expect(again.endsWith(credit)).toBe(true);
    expect(again.split("Disclaimer:").length).toBe(2);
  });
});
