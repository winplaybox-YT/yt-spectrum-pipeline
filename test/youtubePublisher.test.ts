import { describe, expect, it } from "vitest";
import { QuotaDeferredError, deferOnQuota } from "../src/youtubePublisher.js";

describe("deferOnQuota", () => {
  it("defers a YouTube quota error instead of failing", async () => {
    const quota = Object.assign(new Error("quota"), { errors: [{ reason: "quotaExceeded" }] });
    await expect(deferOnQuota(() => Promise.reject(quota))).rejects.toBeInstanceOf(QuotaDeferredError);
  });

  it("passes other errors through", async () => {
    await expect(deferOnQuota(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});
