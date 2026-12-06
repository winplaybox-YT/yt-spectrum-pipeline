import { describe, expect, it } from "vitest";
import { parseYouTubeUrl } from "../src/youtubeSource.js";

describe("parseYouTubeUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", { kind: "video", videoId: "dQw4w9WgXcQ", shortUrl: false }],
    ["https://youtu.be/dQw4w9WgXcQ?si=x", { kind: "video", videoId: "dQw4w9WgXcQ", shortUrl: false }],
    ["https://youtube.com/shorts/aqz-KE-bpKQ", { kind: "video", videoId: "aqz-KE-bpKQ", shortUrl: true }],
    ["m.youtube.com/live/dQw4w9WgXcQ", { kind: "video", videoId: "dQw4w9WgXcQ", shortUrl: false }],
    ["https://www.youtube.com/@MrBeast/shorts", { kind: "channel", by: "handle", value: "MrBeast" }],
    ["https://www.youtube.com/channel/UCX6OQ3DkcsbYNE6H8uQQuVA", { kind: "channel", by: "id", value: "UCX6OQ3DkcsbYNE6H8uQQuVA" }],
    ["https://www.youtube.com/user/PewDiePie", { kind: "channel", by: "username", value: "PewDiePie" }],
    ["https://www.youtube.com/c/Foo", { kind: "channel", by: "custom", value: "Foo" }],
    ["https://www.youtube.com/playlist?list=PL123", { kind: "playlist", playlistId: "PL123" }],
  ])("%s", (url, want) => expect(parseYouTubeUrl(url)).toEqual(want));

  it("rejects non-YouTube URLs", () => {
    expect(() => parseYouTubeUrl("https://vimeo.com/123")).toThrow();
  });
});
