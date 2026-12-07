// Writes requests/<id>/result.json on the spectrum-uploads branch for the Song to Short Studio page (docs/) to poll.
// Used from actions/github-script: require(...)({ github, context, id, status, jobs, upload }).
const BRANCH = "spectrum-uploads";

function isPublicLink(j) {
  if (!j.youtubeUrl) return false;
  if (j.publishAt) return Date.parse(j.publishAt) <= Date.now();
  return (j.options?.studio?.privacy ?? process.env.YT_IMMEDIATE_PRIVACY ?? "public") === "public";
}

function rows(jobs) {
  return jobs.map((j) => ({
    state: j.state,
    ratio: j.ratio,
    title: !j.youtubeUrl || isPublicLink(j) ? j.metadata?.title || j.source?.title || j.sourceUrl : undefined,
    // This branch is public: never publish the link of an unlisted/private upload or of a scheduled one before it goes live.
    youtubeUrl: isPublicLink(j) ? j.youtubeUrl : undefined,
    onYoutube: !!j.youtubeUrl || undefined,
    publishAt: j.publishAt,
    deferredUntil: j.deferredUntil,
    thumbnailSet: j.thumbnailSet,
    error: j.state === "failed" ? String(j.lastError || j.attempts?.at(-1)?.error || "failed").slice(0, 300) : undefined,
  }));
}

module.exports = async function studioResult({ github, context, id, status, jobs = [], upload }) {
  if (!/^[a-z0-9-]{6,64}$/.test(id)) throw new Error(`bad studio request id ${id}`);
  const path = `requests/${id}/result.json`;
  const body = {
    status,
    upload,
    run: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
    updatedAt: new Date().toISOString(),
    jobs: rows(jobs),
  };
  const content = Buffer.from(JSON.stringify(body, null, 2) + "\n").toString("base64");
  for (let attempt = 1; attempt <= 5; attempt++) {
    let sha;
    try {
      sha = (await github.rest.repos.getContent({ ...context.repo, path, ref: BRANCH })).data.sha;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    try {
      await github.rest.repos.createOrUpdateFileContents({ ...context.repo, path, branch: BRANCH, message: `studio ${id}: ${status}`, content, sha });
      return body;
    } catch (e) {
      if (e.status !== 409 || attempt === 5) throw e;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
};
module.exports.rows = rows;
