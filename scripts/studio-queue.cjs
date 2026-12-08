// Song to Short Studio queue: starts the oldest waiting request (requests/<id>/request.json "queue" on the
// spectrum-uploads branch, no result.json yet, no live run) for a channel that has no repurpose run waiting.
// GitHub keeps one run per channel running and only one waiting (concurrency group), so the queue lives here.
// Used from actions/github-script: require(...)({ github, context, channel? }) at the end of each run + on a cron.
const BRANCH = "spectrum-uploads";
const MAX_AGE = 7 * 86400_000;
const WAITING = ["queued", "pending", "waiting", "requested"];
const CHANNEL = /^[A-Z0-9_]{1,64}$/;
const ID = /^[a-z0-9-]{6,64}$/;

/** Studio ids start with Date.now() in base 36. */
const idTime = (id) => parseInt(id.split("-")[0], 36) || 0;

/** Only the inputs the page sets; repurpose.yml validates choices again. */
function cleanInputs(q, id) {
  if (!q || typeof q !== "object" || !CHANNEL.test(q.channel ?? "")) return undefined;
  const i = q.inputs ?? {};
  if (typeof i.url !== "string" || !/^https:\/\/(www\.)?youtube\.com\//.test(i.url)) return undefined;
  const str = (v, re) => (typeof v === "string" && re.test(v) ? v : "");
  return {
    url: i.url.slice(0, 200),
    channel: q.channel,
    upload: i.upload === "false" ? "false" : "true",
    schedule: str(i.schedule, /^(auto|\d{4}-\d{2}-\d{2} \d{2}:\d{2})$/),
    ratio: str(i.ratio, /^(auto|16:9|9:16)$/) || "auto",
    studio: id,
  };
}

/** The request to start next for `channel`, or undefined while one of its runs is still waiting. */
function pickNext(requests, runs, channel, now = Date.now()) {
  if (runs.some((r) => WAITING.includes(r.status) && r.display_title.startsWith(`repurpose ${channel} `))) return undefined;
  // A run cancelled while waiting (a newer dispatch replaced it) gives its request back to the queue.
  const started = (id) => runs.some((r) => r.display_title.endsWith(` studio:${id}`) && !(r.status === "completed" && r.conclusion === "cancelled"));
  return requests
    .filter((r) => r.channel === channel && !r.done && now - idTime(r.id) < MAX_AGE && !started(r.id))
    .sort((a, b) => idTime(a.id) - idTime(b.id))[0];
}

async function readJson(github, context, path) {
  const { data } = await github.rest.repos.getContent({ ...context.repo, path, ref: BRANCH });
  return JSON.parse(Buffer.from(data.content, "base64").toString("utf8"));
}

module.exports = async function studioQueue({ github, context, channel, now = Date.now() }) {
  let tree;
  try {
    tree = (await github.rest.git.getTree({ ...context.repo, tree_sha: BRANCH, recursive: "true" })).data.tree;
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
  const files = new Map();
  for (const { path } of tree) {
    const m = path.match(/^requests\/([^/]+)\/(request|result)\.json$/);
    if (m && ID.test(m[1])) files.set(m[1], { ...files.get(m[1]), [m[2]]: true });
  }
  const requests = [];
  for (const [id, f] of files) {
    if (!f.request || f.result || now - idTime(id) >= MAX_AGE) continue;
    const req = await readJson(github, context, `requests/${id}/request.json`).catch(() => null);
    const inputs = cleanInputs(req?.queue, id);
    if (inputs && (!channel || inputs.channel === channel)) requests.push({ id, channel: inputs.channel, inputs });
  }
  if (!requests.length) return [];
  const created = `>=${new Date(now - MAX_AGE).toISOString().slice(0, 10)}`;
  const runs = await github.paginate(github.rest.actions.listWorkflowRuns, { ...context.repo, workflow_id: "repurpose.yml", created, per_page: 100 });
  const { data: repo } = await github.rest.repos.get(context.repo);
  const started = [];
  for (const ch of new Set(requests.map((r) => r.channel))) {
    const next = pickNext(requests, runs, ch, now);
    if (!next) continue;
    await github.rest.actions.createWorkflowDispatch({ ...context.repo, workflow_id: "repurpose.yml", ref: repo.default_branch, inputs: next.inputs });
    console.log(`queue: started ${next.id} on ${ch}`);
    started.push(next.id);
  }
  return started;
};
module.exports.pickNext = pickNext;
module.exports.cleanInputs = cleanInputs;
