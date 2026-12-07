import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { logger } from "../src/logger.js";
import { PipelineOrchestrator } from "../src/pipelineOrchestrator.js";

describe("enqueue", () => {
  it("limit caps new jobs, so a re-run continues with the next videos and retries failed ones", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "enq-"));
    const orch = new PipelineOrchestrator(loadConfig({ DATA_DIR: dir, WORK_DIR: dir } as NodeJS.ProcessEnv), logger);
    const urls = ["https://youtu.be/aaaaaaaaaaa", "https://youtu.be/bbbbbbbbbbb", "https://youtu.be/ccccccccccc"];
    const first = await orch.enqueue({ urls, ratio: "16:9", limit: 2, schedule: "2030-01-01 10:00", interval: "4h" });
    expect(first).toHaveLength(2);
    expect(first.map((j) => j.publishAt)).toEqual(["2030-01-01T04:30:00Z", "2030-01-01T08:30:00Z"]);
    orch.store.setState(first[0]!.id, "failed", { failedStage: "pending", lastError: "x" });
    const second = await orch.enqueue({ urls, ratio: "16:9", limit: 2, schedule: "2030-01-02 10:00" });
    expect(second).toHaveLength(3);
    expect(second[0]!.state).toBe("pending");
    expect(second[2]!.publishAt).toBe("2030-01-02T04:30:00Z");
  });
});
