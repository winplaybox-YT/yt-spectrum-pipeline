import { describe, expect, it } from "vitest";
import { toEnqueueRequest } from "../src/server.js";

describe("toEnqueueRequest", () => {
  it("accepts url or urls", () => {
    expect(toEnqueueRequest({ url: "https://youtu.be/dQw4w9WgXcQ", schedule: "2026-12-10 18:00" })).toMatchObject({ urls: ["https://youtu.be/dQw4w9WgXcQ"], ratio: "auto", schedule: "2026-12-10 18:00" });
    expect(toEnqueueRequest({ urls: ["a", "b"] }).urls).toEqual(["a", "b"]);
  });
  it("requires a url", () => expect(() => toEnqueueRequest({})).toThrow());
});
