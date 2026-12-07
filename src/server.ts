import crypto from "node:crypto";
import http from "node:http";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import type { EnqueueRequest, PipelineOrchestrator } from "./pipelineOrchestrator.js";

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage, max = 1_000_000): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new Error("payload too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const safeEqual = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function toEnqueueRequest(body: Record<string, unknown>): EnqueueRequest {
  const urls = ([] as unknown[]).concat(body.urls ?? [], body.url ?? []).filter((u): u is string => typeof u === "string" && !!u.trim());
  if (!urls.length) throw new Error("Provide `url` or `urls`");
  return {
    urls,
    ratio: (body.ratio as EnqueueRequest["ratio"]) ?? "auto",
    schedule: typeof body.schedule === "string" ? body.schedule : undefined,
    timezone: typeof body.timezone === "string" ? body.timezone : undefined,
    interval: typeof body.interval === "string" ? body.interval : undefined,
    include: (body.include as EnqueueRequest["include"]) ?? "all",
    limit: typeof body.limit === "number" ? body.limit : undefined,
    upload: body.upload !== false,
  };
}

/**
 * POST /jobs            (Authorization: Bearer API_TOKEN)        enqueue + start
 * POST /webhooks/ingest (X-Signature: sha256=<hmac(WEBHOOK_SECRET, body)>)
 * GET  /jobs, GET /jobs/:id, POST /jobs/:id/retry, GET /health
 */
export function startServer(cfg: Config, orch: PipelineOrchestrator, log: Logger): http.Server {
  if (!cfg.API_TOKEN && !cfg.WEBHOOK_SECRET) throw new Error("Set API_TOKEN and/or WEBHOOK_SECRET before starting the server");
  const kick = (ids: string[]) => void orch.drain(ids).catch((err) => log.error({ err: String(err) }, "background drain failed"));

  const server = http.createServer(async (req, res) => {
    let url = new URL("http://localhost/");
    try {
      url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });

      if (req.method === "POST" && url.pathname === "/webhooks/ingest") {
        const raw = await readBody(req);
        const sig = String(req.headers["x-signature"] ?? "");
        const want = `sha256=${crypto.createHmac("sha256", cfg.WEBHOOK_SECRET ?? "").update(raw).digest("hex")}`;
        if (!cfg.WEBHOOK_SECRET || !safeEqual(sig, want)) return send(res, 401, { ok: false, error: "bad signature" });
        const jobs = await orch.enqueue(toEnqueueRequest(JSON.parse(raw)));
        kick(jobs.map((j) => j.id));
        return send(res, 202, { ok: true, jobs: jobs.map(({ id, state, sourceUrl, ratio, publishAt }) => ({ id, state, sourceUrl, ratio, publishAt })) });
      }

      const auth = String(req.headers.authorization ?? "");
      if (!cfg.API_TOKEN || !safeEqual(auth, `Bearer ${cfg.API_TOKEN}`)) return send(res, 401, { ok: false, error: "unauthorized" });

      if (req.method === "POST" && url.pathname === "/jobs") {
        const jobs = await orch.enqueue(toEnqueueRequest(JSON.parse(await readBody(req))));
        kick(jobs.map((j) => j.id));
        return send(res, 202, { ok: true, jobs: jobs.map(({ id, state, sourceUrl, ratio, publishAt }) => ({ id, state, sourceUrl, ratio, publishAt })) });
      }
      if (req.method === "GET" && url.pathname === "/jobs") return send(res, 200, { ok: true, jobs: orch.store.list() });
      const m = /^\/jobs\/([a-f0-9]{16})(\/retry)?$/.exec(url.pathname);
      if (m && req.method === "GET" && !m[2]) {
        const job = orch.store.get(m[1] as string);
        return job ? send(res, 200, { ok: true, job }) : send(res, 404, { ok: false, error: "not found" });
      }
      if (m && req.method === "POST" && m[2]) {
        const job = orch.retry(m[1] as string);
        kick([job.id]);
        return send(res, 202, { ok: true, job });
      }
      return send(res, 404, { ok: false, error: "not found" });
    } catch (err) {
      log.warn({ err: String(err), path: url.pathname }, "request failed");
      return send(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  server.listen(cfg.SERVER_PORT, () => log.info({ port: cfg.SERVER_PORT }, "pipeline API listening"));
  return server;
}
