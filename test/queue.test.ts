import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const queue = createRequire(import.meta.url)("../scripts/studio-queue.cjs");
const { pickNext, cleanInputs } = queue;

const t0 = Date.UTC(2026, 11, 8);
const idAt = (ms: number, tail = "abcdef") => `${ms.toString(36)}-${tail}`;
const req = (id: string, channel = "DIGITAL_IMMORTALS") => ({ id, channel });
const run = (title: string, status: string, conclusion: string | null = null) => ({ display_title: title, status, conclusion });

describe("studio queue", () => {
  const a = idAt(t0), b = idAt(t0 + 1000), c = idAt(t0 + 2000);

  it("waits while the channel already has a run waiting", () => {
    const runs = [run(`repurpose DIGITAL_IMMORTALS studio:${a}`, "in_progress"), run(`repurpose DIGITAL_IMMORTALS studio:${b}`, "pending")];
    expect(pickNext([req(a), req(b), req(c)], runs, "DIGITAL_IMMORTALS", t0 + 5000)).toBeUndefined();
  });

  it("starts the oldest request that has no live run, one per channel", () => {
    const runs = [run(`repurpose DIGITAL_IMMORTALS studio:${a}`, "in_progress")];
    expect(pickNext([req(c), req(b), req(a)], runs, "DIGITAL_IMMORTALS", t0 + 5000)?.id).toBe(b);
    expect(pickNext([req(c, "OTHER")], runs, "DIGITAL_IMMORTALS", t0 + 5000)).toBeUndefined();
  });

  it("never restarts a request that already had a run (even a cancelled one), skips old and done ones", () => {
    const runs = [run(`repurpose DIGITAL_IMMORTALS studio:${a}`, "completed", "cancelled")];
    expect(pickNext([req(a)], runs, "DIGITAL_IMMORTALS", t0 + 5000)).toBeUndefined();
    expect(pickNext([req(a)], [], "DIGITAL_IMMORTALS", t0 + 8 * 86400_000)).toBeUndefined();
    expect(pickNext([{ ...req(a), done: true }], [], "DIGITAL_IMMORTALS", t0)).toBeUndefined();
    const failed = [run(`repurpose DIGITAL_IMMORTALS studio:${a}`, "completed", "failure")];
    expect(pickNext([req(a)], failed, "DIGITAL_IMMORTALS", t0 + 5000)).toBeUndefined();
  });

  it("only passes the page's own inputs, validated", () => {
    const inputs = { url: "https://www.youtube.com/shorts/trAQ3z5HyUE", upload: "true", schedule: "auto", ratio: "9:16", extra: "x" };
    expect(cleanInputs({ channel: "DIGITAL_IMMORTALS", inputs }, a)).toEqual({
      url: inputs.url, channel: "DIGITAL_IMMORTALS", upload: "true", schedule: "auto", ratio: "9:16", studio: a,
    });
    expect(cleanInputs({ channel: "bad channel", inputs }, a)).toBeUndefined();
    expect(cleanInputs({ channel: "X", inputs: { ...inputs, url: "https://evil.example/" } }, a)).toBeUndefined();
    expect(cleanInputs({ channel: "X", inputs: { ...inputs, schedule: "now; rm", ratio: "4:3" } }, a)).toMatchObject({ schedule: "", ratio: "auto" });
    expect(cleanInputs(undefined, a)).toBeUndefined();
  });

  it("dispatches the oldest queued request from the spectrum-uploads branch", async () => {
    const files: Record<string, unknown> = {
      [`requests/${a}/request.json`]: { queue: { channel: "DIGITAL_IMMORTALS", inputs: { url: "https://www.youtube.com/watch?v=1", upload: "false", schedule: "", ratio: "auto" } } },
      [`requests/${a}/result.json`]: { status: "done" },
      [`requests/${b}/request.json`]: { queue: { channel: "DIGITAL_IMMORTALS", inputs: { url: "https://www.youtube.com/watch?v=2", upload: "false", schedule: "", ratio: "auto" } } },
      [`requests/${c}/request.json`]: { url: "https://www.youtube.com/watch?v=3" },
    };
    const dispatched: unknown[] = [];
    const github = {
      paginate: async () => [run(`repurpose DIGITAL_IMMORTALS studio:${a}`, "in_progress")],
      rest: {
        git: { getTree: async () => ({ data: { tree: Object.keys(files).map((path) => ({ path })) } }) },
        repos: {
          getContent: async ({ path }: { path: string }) => ({ data: { content: Buffer.from(JSON.stringify(files[path])).toString("base64") } }),
          get: async () => ({ data: { default_branch: "main" } }),
        },
        actions: { listWorkflowRuns: () => undefined, createWorkflowDispatch: async (x: unknown) => dispatched.push(x) },
      },
    };
    const context = { repo: { owner: "o", repo: "r" } };
    expect(await queue({ github, context, now: t0 + 5000 })).toEqual([b]);
    expect(dispatched).toEqual([expect.objectContaining({ ref: "main", inputs: expect.objectContaining({ studio: b, url: "https://www.youtube.com/watch?v=2" }) })]);
  });
});
