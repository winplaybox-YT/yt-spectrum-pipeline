// Song to Short Studio: a static GitHub Pages front end for the repurpose workflow (design: Claude "Song to Short Studio - Steps").
// The same page also runs inside creator.winplaybox.in (<body data-backend="creator">): there it talks to the Creator API,
// uses the Creator login + connected YouTube channels, and keeps requests and images private on the Creator server.
// Uploads the optional poster/thumbnail + request.json to requests/<id>/ on the spectrum-uploads branch,
// dispatches repurpose.yml with studio=<id> (or leaves it queued while the channel has a run waiting:
// scripts/studio-queue.cjs starts it when that run ends), then polls the run and requests/<id>/result.json.
import { findDeity } from "./deities.js";
import { overlayLayout, scrimStops, barCountFor, paletteFromPixels, scrimFor, SAFE, GOLD } from "./layout.js";

const OWNER = "winplaybox-YT";
const REPO = "yt-spectrum-pipeline";
const BRANCH = "spectrum-uploads";
const API = "https://api.github.com";
const MAX_IMAGE = 10 * 1024 * 1024;
const $ = (id) => document.getElementById(id);
const store = { get: (k) => localStorage.getItem(`studio.${k}`), set: (k, v) => (v == null ? localStorage.removeItem(`studio.${k}`) : localStorage.setItem(`studio.${k}`, v)) };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Only https links to YouTube / this repo's runs are rendered as links (result.json lives on a public branch). */
const safeLink = (u, text) => {
  try {
    const url = new URL(u);
    const ok = url.protocol === "https:" && ["youtu.be", "www.youtube.com", "youtube.com", "studio.youtube.com", "github.com"].includes(url.hostname);
    return ok ? `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(text ?? url.href)}</a>` : esc(text ?? "");
  } catch {
    return esc(text ?? "");
  }
};
const bytes = (s) => new TextEncoder().encode(s).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Creator backend (creator.winplaybox.in) ----------
const CREATOR = document.body.dataset.backend === "creator";
const CREATOR_APIS = ["https://creator-api.winplaybox.in", "http://localhost:8000", "http://127.0.0.1:8000"];
/** Only known Creator API origins: the session token is sent there. */
const CAPI = (() => {
  const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if (!local) return CREATOR_APIS[0];
  const want = new URLSearchParams(location.search).get("api");
  return CREATOR_APIS.includes(want) ? want : CREATOR_APIS[1];
})();
const creatorSession = () => {
  try {
    return JSON.parse(localStorage.getItem("ci_session") || "null");
  } catch {
    return null;
  }
};
const adminToken = () => {
  try {
    const t = JSON.parse(sessionStorage.getItem("ci_admin_2fa") || "null");
    return t && t.exp > Date.now() ? t.token : null;
  } catch {
    return null;
  }
};
let refreshing = null;
function refreshSession() {
  refreshing ??= fetch(`${CAPI}/v1/auth/refresh`, { method: "POST", credentials: "include" })
    .then(async (r) => {
      if (!r.ok) return false;
      localStorage.setItem("ci_session", JSON.stringify(await r.json()));
      return true;
    })
    .catch(() => false)
    .finally(() => (refreshing = null));
  return refreshing;
}
async function capiRaw(path, opts = {}) {
  const send = () => {
    const s = creatorSession();
    const admin = adminToken();
    return fetch(`${CAPI}${path}`, {
      ...opts,
      cache: "no-store",
      credentials: "include",
      headers: { ...(s ? { Authorization: `Bearer ${s.access_token}` } : {}), ...(admin ? { "X-Admin-Token": admin } : {}), ...(opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
    });
  };
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const d = body.detail;
    const err = new Error(typeof d === "string" ? d : d?.message || d?.error || (Array.isArray(d) ? d[0]?.msg : "") || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = d?.error;
    throw err;
  }
  return res;
}
const capi = async (path, opts) => (await capiRaw(path, opts)).json();

const state = {
  view: 0,
  token: store.get("token"),
  login: "",
  source: null, // { url, videoId, short, title, author, thumb }
  images: { poster: null, thumbnail: null }, // { file, url, ext, el }
  mode: { poster: "mine", thumbnail: "mine" },
  titleIdx: -1,
  tags: [],
  autoContrast: true,
  aiDisclosure: null, // null = follow uploads
  busy: false,
};

// ---------- GitHub API ----------
async function gh(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    ...opts,
    cache: "no-store",
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", Authorization: `Bearer ${state.token}`, ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
  });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${res.status} ${body.message || res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

async function ensureBranch() {
  try {
    await gh(`/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
  } catch (e) {
    if (e.status !== 404) throw e;
    const tree = await gh(`/repos/${OWNER}/${REPO}/git/trees`, { method: "POST", body: JSON.stringify({ tree: [{ path: "README.md", mode: "100644", type: "blob", content: "Song to Short Studio uploads (requests/<id>/).\n" }] }) });
    const commit = await gh(`/repos/${OWNER}/${REPO}/git/commits`, { method: "POST", body: JSON.stringify({ message: "studio uploads branch", tree: tree.sha, parents: [] }) });
    await gh(`/repos/${OWNER}/${REPO}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: commit.sha }) });
  }
}

const b64 = (buf) => {
  const arr = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < arr.length; i += 0x8000) s += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(s);
};
const b64text = (t) => b64(new TextEncoder().encode(t));

async function putFile(path, content, message) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await gh(`/repos/${OWNER}/${REPO}/contents/${path}`, { method: "PUT", body: JSON.stringify({ message, content, branch: BRANCH }) });
    } catch (e) {
      if (e.status !== 409 || attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

async function getResult(id) {
  try {
    const f = await gh(`/repos/${OWNER}/${REPO}/contents/requests/${id}/result.json?ref=${BRANCH}`);
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(f.content.replace(/\n/g, "")), (c) => c.charCodeAt(0))));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// ---------- login ----------
function tokenLink() {
  const p = new URLSearchParams({ name: "Song to Short Studio", description: "Studio page: upload images + start the repurpose workflow (yt-spectrum-pipeline only)", target_name: OWNER, expires_in: "365", contents: "write", actions: "write" });
  return `https://github.com/settings/personal-access-tokens/new?${p}`;
}
async function creatorLogin() {
  const say = (html) => {
    $("login").innerHTML = `<div class="card-title">Login</div><p class="muted">${html}</p>`;
    showLogin(true);
  };
  const s = creatorSession();
  if (!s) return say(`Creator me <a href="/login" target="_top">login karo</a>.`);
  try {
    const a = await capi("/v1/admin/access");
    if (!a.platform_admin) return say("Song to Short Studio sirf super admin ke liye hai.");
    if (!adminToken()) return say(`Pehle <a href="/admin" target="_top">Super admin</a> me 2FA verify karo, phir ye page reload karo.`);
    await loadChannels();
    state.token = "creator";
    state.login = s.user?.display_name || s.user?.email || "Myself";
    showLogin(false);
    await pollQueue();
    const watch = loadJobs().find((j) => !["done", "failed", "deferred"].includes(j.status));
    if (watch && state.view === 0) {
      go(5);
      track(watch.id, watch.since, watch.upload);
    }
  } catch (e) {
    if (e.code === "admin_2fa_required" || e.code === "admin_2fa_setup_required") return say(`<a href="/admin" target="_top">Super admin</a> me 2FA dobara verify karo, phir reload karo.`);
    say(`Creator API nahi chala: ${esc(e.message)}`);
  }
}
async function login() {
  if (CREATOR) return creatorLogin();
  $("tokenLink").href = tokenLink();
  if (!state.token) return showLogin(true);
  try {
    const [user, repo] = await Promise.all([gh("/user"), gh(`/repos/${OWNER}/${REPO}`)]);
    if (!repo.permissions?.push) throw new Error(`Token ko ${REPO} pe write access nahi hai`);
    state.login = user.login;
    showLogin(false);
  } catch (e) {
    $("loginMsg").textContent = `Token nahi chala: ${e.message}`;
    $("loginMsg").className = "msg bad";
    showLogin(true);
  }
  refreshChecks();
}
function showLogin(on) {
  $("login").classList.toggle("hidden", !on);
  $("who").innerHTML = on ? `Login nahi hai` : CREATOR ? `Logged in as <b>Myself</b> (${esc(state.login)})` : `Logged in as <b>Myself</b> (@${esc(state.login)}) <button id="logout">Logout</button>`;
  if (!on && !CREATOR)
    $("logout").onclick = () => {
      store.set("token", null);
      location.reload();
    };
  refreshChecks();
}
if (!CREATOR) $("tokenSave").onclick = () => {
  const t = $("tokenInput").value.trim();
  if (!t) return;
  state.token = t;
  store.set("token", t);
  $("tokenInput").value = "";
  login();
};

// ---------- navigation ----------
const STEPS = ["Source", "Images", "Poster", "Details", "Publish"];
const OVERVIEW = [
  ["1", "Source URL", "Myself select karo, requirement batao, us hisaab se URL paste karo.", "u"],
  ["2", "Images", "Thumbnail aur poster ka AI prompt copy karo, image banao, dono upload karo. Optional.", "u"],
  ["3", "Poster + overlay", "Poster video ka background. Upar spectrum aur caption, kisi bhi image par readable.", "w"],
  ["4", "YT details", "Title, description, tags, hashtags auto. Tum sirf edit ya approve karo.", "w"],
  ["5", "Publish", "Render, upload, thumbnail set, aur schedule. Status live dikhta hai.", "w"],
  ["+", "Auto mode", "Auto slots chuno to har naya video agle khaali slot (08:00, 13:00, 19:30 IST) par apne aap jaata hai.", "w"],
];
$("overview").innerHTML = OVERVIEW.map(
  ([n, t, b, w]) => `<div class="card ov"><div class="between"><div class="n">${n}</div><div class="who-chip ${w}">${w === "u" ? "Tum" : "Workflow"}</div></div><div class="t">${t}</div><div class="b">${b}</div></div>`,
).join("");
function stepDone(n) {
  if (n === 1) return !!state.source && $("rights").checked;
  if (n === 2) return !!(state.images.poster || state.images.thumbnail) || (state.mode.poster === "auto" && state.mode.thumbnail === "auto");
  return false;
}
function renderHeader() {
  const onOverview = state.view === 0;
  $("who").classList.toggle("hidden", !onOverview);
  $("stepper").classList.toggle("hidden", onOverview);
  $("stepper").innerHTML = STEPS.map((n, i) => `<button data-go="${i + 1}" class="${state.view === i + 1 ? "on" : stepDone(i + 1) ? "done" : ""}">${i + 1} ${n}</button>`).join("");
}
function go(n) {
  state.view = Math.max(0, Math.min(5, n));
  history.replaceState(null, "", state.view ? `#step-${state.view}` : location.pathname);
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("on", Number(v.dataset.view) === state.view));
  renderHeader();
  if (state.view === 2) updatePrompts();
  if (state.view === 3) drawTiles();
  else cancelAnimationFrame(anim);
  if (state.view === 4) (makeTitles(), refreshChecks());
  if (state.view === 5) refreshPublish();
  window.scrollTo({ top: 0 });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]");
  if (b) go(Number(b.dataset.go));
});

// option groups (one selected)
function seg(id) {
  return $(id).querySelector("button.on")?.dataset.v;
}
function setSeg(id, v) {
  $(id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.v === v));
}
document.querySelectorAll(".opts[id]").forEach((g) =>
  g.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    g.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    onChange(g.id);
  }),
);
function onChange(id) {
  if (id === "owner" || id === "want") sourceTexts();
  if (id === "ratio") (updatePrompts(), sourceTexts());
  if (["style", "position", "specSize", "density", "capStyle", "capSize", "capPlace", "ratio", "want"].includes(id) && state.view === 3) drawTiles();
  if (id === "when" || id === "privacy") refreshPublish();
  renderHeader();
  refreshChecks();
}

// ---------- step 1: source ----------
const OWNERS = {
  myself: "Content mera hai. Poora workflow chalega.",
  licensed: "License ya permission hai. Credit aur license line description me daal dena (Step 4).",
  other: "Kisi aur ka gaana upload karne pe Content ID claim ya strike aa sakta hai. Isliye upload band rahega: sirf video banegi (download ke liye).",
};
const WANTS = {
  audio: ["Song ya audio ka URL", "Sirf audio nikalega (poori length) aur poster + spectrum ke saath video banegi, bina lyrics.", [["Audio", "mp3, poori length"], ["Video", "Poster + spectrum"], ["Details", "Title, tags"]]],
  video: ["Video ka URL", "Video ka audio alag nikal ke naye poster, spectrum aur lyrics ke saath jodega.", [["Video", "mp4"], ["Audio", "mp3"], ["Details", "Title, duration"]]],
  lyrics: ["Song ka URL", "Audio sunke lyrics word-by-word sync honge (Whisper), karaoke style.", [["Audio", "mp3"], ["Lyrics timing", "Auto"], ["Details", "Title, duration"]]],
  details: ["Video ka URL", "Video banegi aur title, description, tags ka draft milega. YouTube pe upload nahi hoga.", [["Video", "mp4 (download)"], ["Details", "Title, tags, description"]]],
};
function sourceTexts() {
  const o = seg("owner");
  const w = seg("want");
  $("ownerHint").textContent = OWNERS[o];
  $("ownerHint").className = `hint${o === "other" ? " warn" : ""}`;
  if (o === "other" || w === "details") $("upload").checked = false;
  const [label, hint, outs] = WANTS[w];
  $("urlLabel").textContent = label;
  $("urlHint").textContent = hint;
  const s = state.source;
  const rows = s
    ? [["Format", `${s.short ? "Short" : "Video"} → ${ratio()}`, "teal"], ...outs.map(([k, v]) => [k, v, "teal"])]
    : outs.map(([k, v]) => [k, v, "teal"]);
  rows.push(["Poster + thumbnail", "Step 2", "amber"]);
  $("outputs").innerHTML = rows.map(([k, v, c]) => `<div><span>${esc(k)}</span><span class="${c}">${esc(v)}</span></div>`).join("");
  if (s) {
    $("srcThumb").style.backgroundImage = `url("${s.thumb}")`;
    $("srcText").innerHTML = `<div style="color:var(--text);font-weight:600">${esc(s.title || s.videoId)}</div><div>${esc(s.author)}</div>`;
  } else {
    $("srcThumb").style.backgroundImage = "";
    $("srcText").textContent = "Title, channel aur format URL check hote hi yahan aayenge.";
  }
  renderHeader();
}
function parseUrl(u) {
  try {
    const url = new URL(u.trim());
    if (!/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(url.hostname)) return null;
    let id = url.hostname.endsWith("youtu.be") ? url.pathname.slice(1) : url.searchParams.get("v");
    const shorts = url.pathname.match(/^\/(shorts|live|embed)\/([\w-]{11})/);
    if (shorts) id = shorts[2];
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    return { videoId: id, short: !!shorts && shorts[1] === "shorts", url: shorts?.[1] === "shorts" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}` };
  } catch {
    return null;
  }
}
async function checkUrl() {
  const typed = $("url").value;
  const ref = parseUrl(typed);
  const msg = $("urlMsg");
  state.source = null;
  if (!ref) {
    msg.className = "msg bad";
    msg.textContent = "Ye YouTube video ya Shorts URL nahi lagta. (Poore channel ke liye repo ka issue form use karo.)";
    return sourceTexts();
  }
  msg.className = "msg";
  msg.textContent = "Check kar raha hoon…";
  let meta = {};
  const watch = `https://www.youtube.com/watch?v=${ref.videoId}`;
  try {
    meta = await (await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`)).json();
  } catch {
    try {
      meta = await (await fetch(`https://noembed.com/embed?url=${encodeURIComponent(watch)}`)).json();
    } catch {}
  }
  if ($("url").value !== typed) return; // edited while checking
  state.source = { ...ref, title: meta.title || "", author: meta.author_name || "", thumb: `https://i.ytimg.com/vi/${ref.videoId}/hqdefault.jpg` };
  msg.className = "msg ok";
  msg.textContent = "URL sahi hai. MP3 workflow nikalega (OVD).";
  sourceTexts();
  updatePrompts();
  makeTitles();
  refreshChecks();
}
$("check").onclick = checkUrl;
$("url").addEventListener("keydown", (e) => e.key === "Enter" && checkUrl());
// A checked source belongs to the exact URL that was checked.
$("url").addEventListener("input", () => {
  if (!state.source) return;
  state.source = null;
  $("urlMsg").className = "msg";
  $("urlMsg").textContent = "URL badla: dobara Check URL dabao.";
  sourceTexts();
  refreshChecks();
});
$("rights").onchange = () => (renderHeader(), refreshChecks());

async function loadChannels() {
  if (CREATOR) {
    const { channels } = await capi("/v1/admin/spectrum/channels");
    const saved = store.get("channel");
    $("channel").innerHTML = channels.length
      ? channels.map((c) => `<option value="${esc(c.channel_id)}" ${c.channel_id === saved ? "selected" : ""}>${esc(c.title)}${c.can_upload ? "" : " (reconnect: sirf render)"}</option>`).join("")
      : `<option value="">Koi YouTube channel connected nahi</option>`;
    $("channel").onchange = () => store.set("channel", $("channel").value);
    return;
  }
  let list = ["DIGITAL_IMMORTALS"];
  try {
    const yml = await (await fetch(`https://raw.githubusercontent.com/${OWNER}/${REPO}/main/.github/workflows/repurpose.yml`)).text();
    const block = yml.split(/\n\s+channel:\n/)[1]?.split(/\n\s+schedule:\n/)[0] ?? "";
    const found = [...block.matchAll(/^\s+- ([A-Z0-9_]+)\s*$/gm)].map((m) => m[1]);
    if (found.length) list = found;
  } catch {}
  const saved = store.get("channel");
  $("channel").innerHTML = list.map((c) => `<option ${c === saved ? "selected" : ""}>${c}</option>`).join("");
  $("channel").onchange = () => store.set("channel", $("channel").value);
}

// ---------- step 2: prompts + uploads ----------
function subject() {
  const t = `${state.source?.title || ""} ${state.source?.author || ""}`;
  return findDeity(t) || { en: "a Hindu deity from the song", hi: "भक्ति", look: "the deity the song is about, in traditional iconography, divine golden aura" };
}
function ratio() {
  const r = seg("ratio");
  if (r !== "auto") return r;
  return state.source && !state.source.short ? "16:9" : "9:16";
}
const dims = (r) => (r === "9:16" ? { pw: 1080, ph: 1920, tw: 1080, th: 1920 } : { pw: 1920, ph: 1080, tw: 1280, th: 720 });
function updatePrompts() {
  const r = ratio();
  const d = subject();
  if (!$("headline").dataset.edited) $("headline").value = d.hi;
  const head = $("headline").value.trim() || d.hi;
  const portrait = r === "9:16";
  const { pw, ph, tw, th } = dims(r);
  $("posterSpec").textContent = `${r}, ${pw} x ${ph}, bina text`;
  $("thumbSpec").textContent = `${r}, ${tw} x ${th}, text overlay ke saath`;
  const song = state.source?.title ? ` The song: "${state.source.title}".` : "";
  if (!$("posterPrompt").dataset.edited)
    $("posterPrompt").value = [
      `${portrait ? "Vertical" : "Widescreen"} devotional poster, ${r}, ${pw}x${ph}. Subject: ${d.look}.${song}`,
      "Divine glowing aura, rich saturated colours, highly detailed painterly realism, cinematic lighting, sacred and peaceful mood.",
      portrait
        ? "Main subject in the top 60% of the frame. Bottom 35% calm, low detail, soft darker area (kept free for audio spectrum and captions)."
        : "Main subject in the upper and centre area. Bottom third calm, low detail, soft darker area (kept free for audio spectrum and captions).",
      "No text, no letters, no logos, no watermark, no border.",
    ].join("\n");
  if (!$("thumbPrompt").dataset.edited)
    $("thumbPrompt").value = [
      `YouTube ${portrait ? "Shorts cover" : "thumbnail"}, ${r}, ${tw}x${th}. Subject: ${d.look}.`,
      `Cinematic lighting, very high contrast, vivid colours, golden rim light, ${portrait ? "subject in the upper half, calm dark space in the middle-lower part for text" : "strong focal subject on the right third, calm dark space on the left for text"}.`,
      `Overlay text: "${head}" in huge bold ${/[\u0900-\u097F]/.test(head) ? "Hindi (Devanagari) " : ""}font, white/yellow with thick black outline, readable at phone size${portrait ? ", keep the bottom 15% empty" : ", keep the bottom-right corner empty"}.`,
      "Only that text. No logos, no watermark.",
    ].join("\n");
  fitPrompts();
}
function fitPrompts() {
  for (const id of ["posterPrompt", "thumbPrompt"]) {
    const el = $(id);
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }
}
["posterPrompt", "thumbPrompt", "headline"].forEach((id) =>
  $(id).addEventListener("input", () => {
    $(id).dataset.edited = "1";
    if (id === "headline") updatePrompts();
    else fitPrompts();
  }),
);
document.querySelectorAll(".copy").forEach(
  (b) =>
    (b.onclick = async () => {
      await navigator.clipboard.writeText($(b.dataset.copy).value);
      b.textContent = "Copied";
      b.classList.add("done");
      setTimeout(() => ((b.textContent = "Copy prompt"), b.classList.remove("done")), 1500);
    }),
);

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const imageSetters = {};
const loadImg = (src) => new Promise((ok, bad) => Object.assign(new Image(), { crossOrigin: "anonymous", onload() { ok(this); }, onerror: bad, src }));
document.querySelectorAll(".imgcard").forEach((card) => {
  const kind = card.dataset.kind;
  const drop = card.querySelector(".drop");
  const input = drop.querySelector("input");
  const empty = drop.querySelector(".drop-empty");
  const full = drop.querySelector(".drop-full");
  const img = full.querySelector("img");
  const status = full.querySelector(".status");
  const set = async (file) => {
    if (state.images[kind]?.url) URL.revokeObjectURL(state.images[kind].url);
    input.value = "";
    if (!file) {
      state.images[kind] = null;
      empty.classList.remove("hidden");
      full.classList.add("hidden");
    } else {
      if (!EXT[file.type]) return alert("Sirf JPG, PNG ya WebP");
      if (file.size > MAX_IMAGE) return alert("Image 10 MB se chhoti honi chahiye");
      const url = URL.createObjectURL(file);
      const el = await loadImg(url);
      state.images[kind] = { file, url, ext: EXT[file.type], el };
      img.src = url;
      empty.classList.add("hidden");
      full.classList.remove("hidden");
      const [a, b] = ratio().split(":").map(Number);
      const off = Math.abs(Math.log(el.naturalWidth / el.naturalHeight / (a / b)));
      status.className = "small status ok";
      status.textContent = `Ye image lagegi (${el.naturalWidth} x ${el.naturalHeight}).${off > 0.12 ? ` Ratio ${ratio()} nahi hai, isliye poori image blur background ke upar dikhegi.` : ""}`;
    }
    renderHeader();
    refreshChecks();
  };
  imageSetters[kind] = set;
  card.querySelectorAll(".pick").forEach((b) => (b.onclick = (e) => (e.preventDefault(), input.click())));
  input.onchange = () => set(input.files[0]);
  full.querySelector(".remove").onclick = (e) => (e.preventDefault(), set(null));
  drop.addEventListener("dragover", (e) => (e.preventDefault(), drop.classList.add("over")));
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    if (e.dataTransfer.files[0]) set(e.dataTransfer.files[0]);
  });
  card.querySelector(".mode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.mode[kind] = b.dataset.v;
    card.querySelectorAll(".mode button").forEach((x) => x.classList.toggle("on", x === b));
    card.querySelector(".mine").classList.toggle("hidden", b.dataset.v !== "mine");
    card.querySelector(".autobox").classList.toggle("hidden", b.dataset.v === "mine");
    if (b.dataset.v === "auto") set(null);
    else fitPrompts();
    renderHeader();
  });
});

// ---------- step 3: overlay preview (same layout as the render: docs/layout.js is built from src/remotion/layout.ts) ----------
const SPEC_COLORS = [
  ["auto", "Auto (poster se)", null],
  ["gold", "Gold", GOLD],
  ["saffron", "Bhagwa", { from: "#ffb347", to: "#ff5a1f" }],
  ["neon", "Neon", { from: "#7cf7ff", to: "#ff4fd8" }],
  ["ocean", "Ocean", { from: "#6ee7ff", to: "#2563eb" }],
  ["white", "White", { from: "#ffffff", to: "#c9d2e3" }],
  ["custom", "Custom", null],
];
const CAP_COLORS = [
  ["auto", "Spectrum jaisa", null],
  ["gold", "Gold", "#ffd36b"],
  ["cyan", "Cyan", "#7cf7ff"],
  ["pink", "Pink", "#ff4fd8"],
  ["green", "Green", "#8dff7a"],
  ["custom", "Custom", null],
];
const HEXRE = /^#[0-9a-f]{6}$/i;
state.look = { specColor: "auto", capColor: "auto", captions: true, pvRatio: null, palette: null };
function swatches(id, list, key) {
  const auto = state.look.palette || GOLD;
  $(id).innerHTML = list
    .map(([v, name, c]) => {
      const bg = v === "auto" ? (key === "specColor" ? `linear-gradient(90deg,${auto.from},${auto.to})` : "linear-gradient(90deg,#fff,#7cf7ff)") : v === "custom" ? "conic-gradient(red,yellow,lime,cyan,blue,magenta,red)" : typeof c === "string" ? c : `linear-gradient(90deg,${c.from},${c.to})`;
      return `<button type="button" role="radio" data-v="${v}" aria-checked="${state.look[key] === v}" class="${state.look[key] === v ? "on" : ""}"><i style="background:${bg}"></i>${name}</button>`;
    })
    .join("");
}
function bindSwatches(id, list, key, custom) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.look[key] = b.dataset.v;
    $(custom).classList.toggle("hidden", b.dataset.v !== "custom");
    swatches(id, list, key);
    drawTiles();
  });
}
bindSwatches("specColor", SPEC_COLORS, "specColor", "specCustom");
bindSwatches("capColor", CAP_COLORS, "capColor", "capCustom");
["specFrom", "specTo", "capPick"].forEach((k) => $(k).addEventListener("input", () => drawTiles()));
$("capOn").onclick = () => ((state.look.captions = !state.look.captions), drawTiles(), refreshChecks());
$("pvRatio").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) (state.look.pvRatio = b.dataset.v === ratio() ? null : b.dataset.v), drawTiles();
});
/** What the request sends for the overlay (undefined = pipeline default / poster palette). */
function lookRequest() {
  const sc = SPEC_COLORS.find(([v]) => v === state.look.specColor);
  const spectrumColors = state.look.specColor === "custom" ? { from: $("specFrom").value.toLowerCase(), to: $("specTo").value.toLowerCase() } : sc?.[2] || undefined;
  const cc = CAP_COLORS.find(([v]) => v === state.look.capColor);
  const captionColor = state.look.capColor === "custom" ? $("capPick").value.toLowerCase() : cc?.[2] || undefined;
  return {
    spectrumStyle: seg("style"),
    spectrumPosition: seg("position"),
    spectrumSize: seg("specSize"),
    spectrumDensity: seg("density"),
    ...(spectrumColors ? { spectrumColors } : {}),
    captionStyle: seg("capStyle"),
    captionSize: seg("capSize"),
    captionPlacement: seg("capPlace"),
    ...(captionColor ? { captionColor } : {}),
  };
}
const captionsOn = () => state.look.captions && seg("want") !== "audio";
function layoutFor(r) {
  const l = lookRequest();
  return { ratio: r, position: l.spectrumPosition, style: l.spectrumStyle, size: l.spectrumSize, captions: captionsOn(), captionSize: l.captionSize, captionPlacement: l.captionPlacement };
}
/** Poster drawn the way the pipeline fits it: cover when the ratio is close, else blurred fill + whole image. */
function drawBg(x, img, W, H) {
  x.fillStyle = "#05060a";
  x.fillRect(0, 0, W, H);
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const ir = iw / ih, fr = W / H;
  if (Math.abs(Math.log(ir / fr)) < 0.12) {
    const [sw, sh] = ir > fr ? [ih * fr, ih] : [iw, iw / fr];
    x.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, W, H);
  } else {
    x.filter = `blur(${Math.max(4, W / 30)}px) brightness(0.5)`;
    const s0 = Math.max(W / iw, H / ih);
    x.drawImage(img, (W - iw * s0) / 2, (H - ih * s0) / 2, iw * s0, ih * s0);
    x.filter = "none";
    const s = Math.min(W / iw, H / ih);
    x.drawImage(img, (W - iw * s) / 2, (H - ih * s) / 2, iw * s, ih * s);
  }
}
/** Same measure as src/studio.ts measureContrast, on the fitted frame. */
function measure(el, input) {
  const n = 96;
  const H = input.ratio === "9:16" ? Math.round((n * 16) / 9) : Math.round((n * 9) / 16);
  const c = Object.assign(document.createElement("canvas"), { width: n, height: H });
  const x = c.getContext("2d", { willReadFrequently: true });
  drawBg(x, el, n, H);
  const px = x.getImageData(0, 0, n, H).data;
  const g = (i) => (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  const { band } = overlayLayout(input);
  const y0 = Math.floor(band.top * H), y1 = Math.ceil(band.bottom * H);
  let sum = 0, grad = 0, cnt = 0;
  for (let y = y0; y < y1; y++)
    for (let xx = 0; xx < n; xx++) {
      const v = g(y * n + xx);
      sum += v;
      if (xx + 1 < n && y + 1 < y1) grad += Math.abs(v - g(y * n + xx + 1)) + Math.abs(v - g((y + 1) * n + xx));
      cnt++;
    }
  const lum = sum / Math.max(1, cnt), det = grad / Math.max(1, cnt);
  const p = x.getImageData(0, 0, n, H).data;
  return { luminance: lum, detail: det, scrim: scrimFor(lum, det), palette: paletteFromPixels(p, 4) };
}
/** Sample backgrounds like the design's tiles: dark, bright and busy/realistic. */
function sample(kind, W, H) {
  const c = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const x = c.getContext("2d");
  if (kind === "busy") {
    const cols = ["#C65D3B", "#2E6F8E", "#E8C547", "#4B8B4F"];
    const st = Math.max(10, Math.min(W, H) / 12);
    x.save();
    x.translate(W / 2, H / 2);
    x.rotate(-Math.PI / 4);
    for (let i = -80; i < 80; i++) {
      x.fillStyle = cols[(i + 400) % 4];
      x.fillRect(i * st, -H * 2, st, H * 4);
    }
    x.restore();
  } else {
    const g = x.createLinearGradient(0, 0, W * 0.35, H);
    (kind === "dark" ? ["#1B2447", "#3A1F4D", "#101018"] : ["#FFF4C9", "#FFD98A", "#F5F1E6"]).forEach((col, i) => g.addColorStop(i / 2, col));
    x.fillStyle = g;
    x.fillRect(0, 0, W, H);
  }
  return c;
}
/** Tile size from the space the tiles column actually has (phone: 1-2 per row, desktop: all in a row). */
function tileSize(r, n) {
  const cw = Math.max(240, $("tiles").clientWidth || 600);
  const gap = 20;
  if (r === "9:16") {
    const cols = Math.max(1, Math.min(n, Math.floor((cw + gap) / (150 + gap))));
    const w = Math.min(240, Math.floor((cw - gap * (cols - 1)) / cols));
    return [w, Math.round((w * 16) / 9)];
  }
  const cols = cw >= 2 * 280 + gap ? 2 : 1;
  const w = Math.min(420, Math.floor((cw - gap * (cols - 1)) / cols));
  return [w, Math.round((w * 9) / 16)];
}
let anim;
let tilesWidth = 0;
function drawTiles() {
  cancelAnimationFrame(anim);
  const jobRatio = ratio();
  const r = state.look.pvRatio || jobRatio;
  setSeg("pvRatio", r);
  $("pvRatioNote").textContent = r === jobRatio ? `Video ${jobRatio} me banegi${seg("ratio") === "auto" ? " (source ke hisaab se auto)" : ""}.` : `Sirf preview: video ${jobRatio} me banegi. Step 1 me ratio badlo.`;
  const portrait = r === "9:16";
  const own = state.images.poster?.el;
  const n = own ? 4 : 3;
  const [W, H] = tileSize(r, n);
  tilesWidth = $("tiles").clientWidth;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const input = layoutFor(r);
  const layout = overlayLayout(input);
  const look = lookRequest();
  const list = [
    ...(own ? [{ name: "Tumhari poster", el: own, own: true }] : []),
    { name: "Dark image", el: sample("dark", W * dpr, H * dpr) },
    { name: "Bright image", el: sample("bright", W * dpr, H * dpr) },
    { name: "Busy / realistic", el: sample("busy", W * dpr, H * dpr) },
  ].map((t) => ({ ...t, c: measure(t.el, input) }));
  state.look.palette = own ? list[0].c.palette : null;
  swatches("specColor", SPEC_COLORS, "specColor");
  swatches("capColor", CAP_COLORS, "capColor");
  const colorsOf = (t) => look.spectrumColors || t.c.palette;
  const scrimOf = (t) => (state.autoContrast ? t.c.scrim : 0.15);
  const pct = (v) => `${Math.round(v * 100)}%`;
  const offNote = { "Dark image": "Scrim off", "Bright image": "Scrim off: spectrum kho jata hai", "Busy / realistic": "Scrim off: caption bheed me", "Tumhari poster": "Scrim off" };
  $("tiles").innerHTML = list
    .map((t, i) => `<div class="tile${t.own ? " own" : ""}" style="width:${W}px"><canvas data-i="${i}" width="${W * dpr}" height="${H * dpr}" style="width:${W}px;height:${H}px" aria-label="${t.name} preview"></canvas><div class="name">${t.name}</div><div class="note">${state.autoContrast ? `Scrim ${pct(t.c.scrim)}${t.own ? ` · brightness ${pct(t.c.luminance)}, detail ${pct(t.c.detail)}` : ""}` : offNote[t.name]}</div></div>`)
    .join("");
  const demo = list.filter((t) => !t.own);
  $("autoContrast").textContent = state.autoContrast ? "On: image ke hisaab se scrim" : "Off: koi scrim nahi";
  $("autoContrast").classList.toggle("on", state.autoContrast);
  $("autoContrast").setAttribute("aria-pressed", String(state.autoContrast));
  $("contrastNote").textContent = `Image ki brightness aur detail naap ke scrim ki strength set hoti hai: ${demo.map((t) => `${t.name.split(" ")[0].toLowerCase()} ${pct(t.c.scrim)}`).join(", ")}.${own ? "" : " Poster upload nahi hui to workflow wali image pe bhi yahi rule lagega."}`;
  const audioOnly = seg("want") === "audio";
  $("capOn").textContent = captionsOn() ? "On: lyrics word-by-word" : audioOnly ? "Off: Step 1 me 'sirf audio' chuna hai" : "Off: sirf spectrum";
  $("capOn").classList.toggle("on", captionsOn());
  $("capOn").setAttribute("aria-pressed", String(captionsOn()));
  $("capOn").disabled = audioOnly;
  $("capOpts").classList.toggle("off", !captionsOn());
  $("capNote").textContent = captionsOn() ? `Ek baar me ${layout.capWords} shabd, current shabd highlight. ${seg("capStyle") === "plain" ? "Plain me highlight nahi hota." : ""}` : "";
  const sz = SAFE[r];
  $("safeNote").textContent = portrait
    ? `Safe zone (9:16): upar ${pct(sz.top)} aur neeche ${pct(1 - sz.bottom)} me Shorts ka UI aata hai, right side pe buttons. Spectrum aur caption apne aap is ke andar shift hote hain, size jo bhi chuno.`
    : `Safe zone (16:9): neeche ${pct(1 - sz.bottom)} me player controls aur upar ${pct(sz.top)} me title aata hai. Spectrum aur caption apne aap is ke andar rehte hain.`;
  const canvases = [...$("tiles").querySelectorAll("canvas")];
  const bgs = list.map((t) => {
    const c = Object.assign(document.createElement("canvas"), { width: W * dpr, height: H * dpr });
    drawBg(c.getContext("2d"), t.el, W * dpr, H * dpr);
    return c;
  });
  const count = barCountFor(r, look.spectrumDensity);
  const levels = new Array(count).fill(0.2);
  const words = demoWords();
  const t0 = performance.now();
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const frame = (now) => {
    const t = (now - t0) / 1000;
    for (let i = 0; i < levels.length; i++) levels[i] += ((0.5 + 0.5 * Math.sin(t * (3 + (i % 7)) + i)) * (1 - i / levels.length) * 0.9 + Math.random() * 0.15 - levels[i]) * 0.25;
    canvases.forEach((cv, i) => {
      const colors = colorsOf(list[i]);
      drawFrame(cv, bgs[i], scrimOf(list[i]), { layout, look, colors, accent: look.captionColor || colors.from, position: look.spectrumPosition, words, captions: captionsOn() }, levels, t);
    });
    if (!reduce) anim = requestAnimationFrame(frame);
  };
  anim = requestAnimationFrame(frame);
}
new ResizeObserver(() => {
  if (state.view === 3 && Math.abs($("tiles").clientWidth - tilesWidth) > 8) drawTiles();
}).observe($("tiles"));
function demoWords() {
  const d = subject();
  return `${d.hi} बोलो ${d.hi} सदा सहाय`.split(/\s+/).filter(Boolean);
}
$("autoContrast").onclick = () => ((state.autoContrast = !state.autoContrast), drawTiles());
function drawFrame(cv, bg, scrim, o, levels, t) {
  const x = cv.getContext("2d");
  const W = cv.width, H = cv.height;
  const { layout: L, look, colors } = o;
  x.drawImage(bg, 0, 0);
  const sg = x.createLinearGradient(0, 0, 0, H);
  for (const [at, a] of scrimStops(L, o.position, scrim)) sg.addColorStop(Math.min(1, Math.max(0, at)), `rgba(0,0,0,${a})`);
  x.fillStyle = sg;
  x.fillRect(0, 0, W, H);
  drawSpectrum(x, W, H, L, look.spectrumStyle, levels, colors);
  if (o.captions) drawCaption(x, W, H, L, look, o.accent, o.words, t, scrim >= 0.7);
}
function drawSpectrum(x, W, H, L, style, levels, colors) {
  const half = levels.slice().reverse().concat(levels);
  const maxBar = L.maxBar * H;
  const amp = (v) => Math.pow(v, 1.4);
  x.save();
  x.shadowColor = "rgba(0,0,0,0.85)";
  x.shadowBlur = Math.max(3, W / 120);
  if (style === "circle") {
    const cx = L.cx * W, cy = L.cy * H, r = L.radius * H, len = maxBar * 0.9;
    const w = Math.max(1.5, Math.min(((2 * Math.PI * r) / half.length) * 0.55, maxBar * 0.12));
    const g = x.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    g.addColorStop(0, colors.from);
    g.addColorStop(1, colors.to);
    x.strokeStyle = g;
    x.lineCap = "round";
    x.globalAlpha = 0.7;
    x.lineWidth = Math.max(1.5, w * 0.5);
    x.beginPath();
    x.arc(cx, cy, r - w, 0, Math.PI * 2);
    x.stroke();
    x.globalAlpha = 1;
    x.lineWidth = w;
    half.forEach((v, i) => {
      const a = (i / half.length) * Math.PI * 2 - Math.PI / 2;
      const l = Math.max(w * 0.6, amp(v) * len);
      x.beginPath();
      x.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      x.lineTo(cx + Math.cos(a) * (r + l), cy + Math.sin(a) * (r + l));
      x.stroke();
    });
    x.restore();
    return;
  }
  const left = L.left * W, bw = L.width * W, base = L.baseline * H;
  const slot = bw / half.length, w = Math.max(1.5, slot * 0.62);
  const g = x.createLinearGradient(left, 0, left + bw, 0);
  g.addColorStop(0, colors.to);
  g.addColorStop(0.5, colors.from);
  g.addColorStop(1, colors.to);
  x.fillStyle = g;
  const h1 = (v) => Math.max(w, amp(v) * maxBar * 1.5);
  if (style === "wave") {
    const pts = half.map((v, i) => [left + i * slot + slot / 2, base - Math.max(2, amp(v) * maxBar * 1.2)]);
    const low = half.map((v, i) => [left + i * slot + slot / 2, base + Math.max(2, amp(v) * maxBar * 0.6)]).reverse();
    x.beginPath();
    x.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) x.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    x.lineTo(low[0][0], low[0][1]);
    for (let i = 1; i < low.length - 1; i++) x.quadraticCurveTo(low[i][0], low[i][1], (low[i][0] + low[i + 1][0]) / 2, (low[i][1] + low[i + 1][1]) / 2);
    x.closePath();
    x.globalAlpha = 0.85;
    x.fill();
    x.globalAlpha = 0.55;
    x.strokeStyle = "#fff";
    x.lineWidth = Math.max(1, maxBar * 0.012);
    x.stroke();
    x.restore();
    return;
  }
  half.forEach((v, i) => {
    const h = h1(v);
    const bx = left + i * slot + (slot - w) / 2;
    if (style === "dots") {
      for (let k = 0; k < Math.max(1, Math.round(h / (w * 1.45))); k++) (x.beginPath(), x.arc(bx + w / 2, base - w / 2 - k * w * 1.45, w / 2, 0, Math.PI * 2), x.fill());
      return;
    }
    x.beginPath();
    x.roundRect(bx, base - h, w, h, w / 2);
    x.fill();
    if (style === "mirror") {
      x.globalAlpha = 0.3;
      x.beginPath();
      x.roundRect(bx, base + w * 0.6, w, Math.max(w, amp(v) * maxBar * 0.6), w / 2);
      x.fill();
      x.globalAlpha = 1;
    }
  });
  x.restore();
}
/** Same rules as Captions.tsx: capWords per page, centred lines inside the side margins, active word in the accent. */
function drawCaption(x, W, H, L, look, accent, all, t, strong) {
  const fs = L.capFont * H;
  const per = L.capWords;
  const pages = Math.ceil(all.length / per);
  const step = 0.6;
  const k = Math.floor(t / step) % (pages * per);
  const page = Math.floor(k / per);
  const words = all.slice(page * per, page * per + per);
  const active = k % per;
  x.save();
  x.font = `800 ${fs}px "Noto Sans Devanagari", system-ui, sans-serif`;
  const gap = fs * 0.28;
  const maxW = W * (1 - L.capLeft - L.capRight);
  const lines = [[]];
  let lw = 0;
  words.forEach((wd, i) => {
    const ww = x.measureText(wd).width;
    if (lines.at(-1).length && lw + gap + ww > maxW) (lines.push([]), (lw = 0));
    lw += (lines.at(-1).length ? gap : 0) + ww;
    lines.at(-1).push({ wd, i, ww });
  });
  const lh = fs * 1.25;
  const blockH = lines.length * lh;
  const top = look.captionPlacement === "above" ? (L.capTop + L.capHeight) * H - blockH : L.capTop * H;
  const cx = W * L.capLeft + maxW / 2;
  const widths = lines.map((ln) => ln.reduce((s, w, j) => s + w.ww + (j ? gap : 0), 0));
  if (strong || look.captionStyle === "boxed") {
    const bw = Math.max(...widths) + fs * 0.5;
    x.fillStyle = "rgba(0,0,0,0.42)";
    x.beginPath();
    x.roundRect(cx - bw / 2, top - fs * 0.12, bw, blockH + fs * 0.24, fs * 0.4);
    x.fill();
  }
  x.lineJoin = "round";
  x.lineWidth = Math.max(2, fs / 7);
  x.strokeStyle = "rgba(0,0,0,0.9)";
  x.textBaseline = "middle";
  lines.forEach((ln, li) => {
    let px = cx - widths[li] / 2;
    const py = top + li * lh + lh / 2;
    ln.forEach(({ wd, i, ww }) => {
      const on = i === active && look.captionStyle !== "plain";
      const s = on ? (look.captionStyle === "pop" ? 1.2 : 1.08) : 1;
      x.save();
      x.translate(px + ww / 2, py);
      x.scale(s, s);
      x.strokeText(wd, -ww / 2, 0);
      x.fillStyle = on ? accent : look.captionStyle === "plain" || i < active ? "#fff" : "rgba(255,255,255,0.78)";
      x.fillText(wd, -ww / 2, 0);
      x.restore();
      px += ww + gap;
    });
  });
  x.restore();
}

// ---------- step 4: YouTube details ----------
let titleOpts = [];
/** `sync` rewrites the title field to the picked suggestion; typing in the field only re-highlights. */
function makeTitles(sync = true) {
  const raw = (state.source?.title || "").replace(/#[^\s#]+/g, "").replace(/\s*[|｜-]\s*[^|｜-]*$/, (m) => (m.length < 30 ? "" : m)).trim();
  const d = subject();
  const short = ratio() === "9:16" ? " #Shorts" : "";
  titleOpts = raw ? [`${raw} | Lyrics${short}`, `${raw} 🙏 ${d.hi}${short}`, `${d.en} Bhajan with Lyrics | ${raw}`.slice(0, 100 - short.length) + short].map((o) => o.slice(0, 100)) : [];
  if (sync && state.titleIdx >= 0) {
    if (titleOpts[state.titleIdx]) $("title").value = titleOpts[state.titleIdx];
    else (state.titleIdx = -1), ($("title").value = "");
  }
  const all = [["Auto: AI title banayega (source se)", -1], ...titleOpts.map((o, i) => [o, i])];
  $("titles").innerHTML = all
    .map(([t, i]) => `<label class="${state.titleIdx === i ? "on" : ""}"><input type="radio" name="title" value="${i}" ${state.titleIdx === i ? "checked" : ""}><span class="t">${esc(t)}</span><span class="len">${i < 0 ? "" : `${t.length} / 100`}</span></label>`)
    .join("");
  $("titles").querySelectorAll("input").forEach(
    (inp) =>
      (inp.onchange = () => {
        state.titleIdx = Number(inp.value);
        $("title").value = state.titleIdx < 0 ? "" : titleOpts[state.titleIdx];
        makeTitles();
        refreshChecks();
      }),
  );
}
$("title").addEventListener("input", () => {
  const v = $("title").value.trim();
  state.titleIdx = !v ? -1 : titleOpts.indexOf(v) >= 0 ? titleOpts.indexOf(v) : -2;
  makeTitles(false);
  refreshChecks();
});
$("description").addEventListener("input", refreshChecks);
function addTags(text) {
  for (const t of text.split(",").map((s) => s.trim().replace(/^#/, "")).filter(Boolean)) if (!state.tags.some((x) => x.toLowerCase() === t.toLowerCase())) state.tags.push(t);
  renderTags();
}
function renderTags() {
  $("tagChips").innerHTML = state.tags.map((t, i) => `<span class="${t.length > 60 ? "bad" : ""}">${esc(t)}<button data-i="${i}" aria-label="remove">×</button></span>`).join("");
  $("tagChips").querySelectorAll("button").forEach((b) => (b.onclick = () => (state.tags.splice(Number(b.dataset.i), 1), renderTags())));
  refreshChecks();
}
$("tagInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault();
    addTags($("tagInput").value);
    $("tagInput").value = "";
  } else if (e.key === "Backspace" && !$("tagInput").value && state.tags.length) (state.tags.pop(), renderTags());
});
$("tagInput").addEventListener("blur", () => {
  if ($("tagInput").value.trim()) (addTags($("tagInput").value), ($("tagInput").value = ""));
});
const aiOn = () => (state.aiDisclosure ?? !!(state.images.poster || state.images.thumbnail));
$("aiDisclosure").onclick = () => ((state.aiDisclosure = !aiOn()), refreshChecks());

// YouTube limits (same as src/studio.ts + metadataGenerator): title 100 chars, description 5000 bytes, tags <= 60 chars each, 500 total.
function checks() {
  const title = $("title").value.trim();
  const desc = $("description").value.trim();
  const tagsLen = state.tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), 0) + Math.max(0, state.tags.length - 1);
  const longTag = state.tags.find((t) => t.length > 60);
  const own = seg("owner");
  return [
    [state.login ? "ok" : "bad", state.login ? `Login: ${CREATOR ? "" : "@"}${state.login}` : CREATOR ? "Login + super admin 2FA chahiye (Overview dekho)" : "Login karo (Overview page pe token)"],
    ...(CREATOR && state.login && !$("channel").value ? [["bad", "Step 5: YouTube channel connect karo (Connections)"]] : []),
    [state.source ? "ok" : "bad", state.source ? "URL check ho gaya" : "Step 1 me URL check karo"],
    [$("rights").checked ? "ok" : "bad", $("rights").checked ? "Rights confirm kiye" : "Step 1 me rights wala box tick karo"],
    [title.length > 100 || /[<>]/.test(title) ? "bad" : "ok", title ? (/[<>]/.test(title) ? "Title me < ya > nahi chalega" : `Title ${title.length}/100${title.length > 60 ? " (60 ke andar best)" : ""}`) : "Title: AI banayega"],
    [bytes(desc) > 5000 ? "bad" : "ok", desc ? `Description ${bytes(desc)}/5000 bytes` : "Description: AI banayega (credit line ke saath)"],
    [longTag || tagsLen > 500 || state.tags.length > 60 ? "bad" : "ok", state.tags.length > 60 ? `Tags ${state.tags.length}/60 max` : longTag ? `Tag 60 characters se lamba: "${longTag.slice(0, 20)}…"` : state.tags.length ? `Tags ${tagsLen}/500 characters` : "Tags: AI banayega"],
    [state.images.thumbnail ? "ok" : "warn", state.images.thumbnail ? "Thumbnail: tumhari image" : "Thumbnail: workflow banayega"],
    [state.images.poster ? "ok" : "warn", state.images.poster ? "Poster: tumhari image" : "Poster: workflow banayega (Commons painting)"],
    overlayCheck(),
    ...(own !== "myself" ? [["warn", own === "other" ? "Kisi aur ka content: sirf video banegi, upload band" : "Source ka credit aur license description me rakho"]] : []),
  ];
}
function overlayCheck() {
  const l = lookRequest();
  const bad = [l.spectrumColors?.from, l.spectrumColors?.to, l.captionColor].some((c) => c !== undefined && !HEXRE.test(c));
  if (bad) return ["bad", "Step 3: custom rang #rrggbb hona chahiye"];
  const name = (id) => $(id).querySelector("button.on")?.textContent;
  return ["ok", `Overlay: ${name("style")} · ${name("position")} · ${l.spectrumSize.toUpperCase()}${captionsOn() ? ` · caption ${name("capStyle")} ${l.captionSize.toUpperCase()}` : " · bina caption"}`];
}
function refreshChecks() {
  const list = checks();
  $("checks").innerHTML = list.map(([k, t]) => `<div class="check"><span class="mark ${k}">${k === "ok" ? "OK" : k === "warn" ? "!" : "✕"}</span><span>${esc(t)}</span></div>`).join("");
  $("descCount").textContent = `${bytes($("description").value.trim())} / 5000 bytes (Hindi ka ek akshar 3 bytes)`;
  $("tagCount").textContent = state.tags.length ? `${state.tags.length} tags` : "";
  $("aiDisclosure").textContent = aiOn() ? "Yes" : "No";
  $("aiDisclosure").classList.toggle("on", aiOn());
  $("go").disabled = state.busy || list.some(([k]) => k === "bad");
}

// ---------- step 5: publish ----------
function istDate(offsetDays = 0) {
  return new Date(Date.now() + 5.5 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}
$("atDate").value = istDate(1);
function refreshPublish() {
  const w = seg("when");
  const upload = $("upload").checked;
  $("whenBox").classList.toggle("hidden", w !== "schedule");
  $("slotsBox").classList.toggle("hidden", w !== "auto");
  $("privacy").querySelectorAll("button").forEach((b) => (b.disabled = w !== "now"));
  if (w !== "now" && state.lastWhen === "now") state.nowPrivacy = seg("privacy");
  if (w !== "now") setSeg("privacy", "public");
  else if (state.lastWhen && state.lastWhen !== "now" && state.nowPrivacy) setSeg("privacy", state.nowPrivacy);
  state.lastWhen = w;
  $("privacyNote").textContent = w === "now" ? "" : "Schedule wali video publish time tak Private rehti hai, phir apne aap Public.";
  const priv = seg("privacy");
  $("warn").textContent = CREATOR ? "Request, images aur video Creator server pe private rehte hain. Render GitHub Actions pe free hota hai, upload is channel ke Creator login se." : `Dhyan do: request (title, description, tags aur images) is repo ki public spectrum-uploads branch pe save hoti hai.${priv !== "public" ? " Unlisted/Private video ka link wahan nahi likha jaata, par details dikh sakti hain." : ""}`;
  $("go").textContent = !upload ? "Sirf video banao (render)" : w === "now" ? "Render and publish now" : w === "schedule" ? "Render and schedule" : "Add to auto queue";
  const pv = state.images.thumbnail?.url || state.source?.thumb;
  if (pv) $("pvThumb").src = pv;
  else $("pvThumb").removeAttribute("src");
  $("pvText").textContent = state.images.thumbnail ? "Tumhari thumbnail + video + details ek saath attach honge." : "Thumbnail workflow banayega; video + details ek saath attach honge.";
  if (!$("timeline").dataset.live) timeline({});
  refreshChecks();
}
$("upload").onchange = refreshPublish;

$("go").onclick = async () => {
  const msg = $("goMsg");
  msg.className = "msg";
  addTags($("tagInput").value);
  $("tagInput").value = "";
  if (checks().some(([k]) => k === "bad")) return refreshChecks();
  state.busy = true;
  refreshChecks();
  const upload = $("upload").checked;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const when = seg("when");
    let schedule = "";
    if (when === "auto") schedule = "auto";
    if (when === "schedule") {
      if (!$("atDate").value || !$("atTime").value) throw new Error("Schedule ki date aur time chuno");
      if (Date.parse(`${$("atDate").value}T${$("atTime").value}:00+05:30`) < Date.now() + 15 * 60_000) throw new Error("Schedule kam se kam 15 min aage ka hona chahiye");
      schedule = `${$("atDate").value} ${$("atTime").value}`;
    }
    msg.textContent = "Images + request save ho rahe hain…";
    if (CREATOR) await creatorSubmit(upload, when, msg);
    else {
      await ensureBranch();
      for (const kind of ["poster", "thumbnail"]) {
        const im = state.images[kind];
        if (im) await putFile(`requests/${id}/${kind}.${im.ext}`, b64(await im.file.arrayBuffer()), `studio ${id}: ${kind}`);
      }
      const title = $("title").value.trim();
      const desc = $("description").value.trim();
      const want = seg("want");
      const req = {
        url: state.source.url,
        ratio: seg("ratio"),
        ...(title ? { title } : {}),
        ...(desc ? { description: desc } : {}),
        ...(state.tags.length ? { tags: state.tags } : {}),
        ...lookRequest(),
        captions: captionsOn(),
        privacy: seg("privacy"),
        autoContrast: state.autoContrast,
        aiDisclosure: aiOn(),
        owner: seg("owner"),
        want,
        by: state.login,
        queue: { channel: $("channel").value, inputs: { url: state.source.url, upload: String(upload), schedule, ratio: seg("ratio") } },
      };
      await putFile(`requests/${id}/request.json`, b64text(JSON.stringify(req, null, 2) + "\n"), `studio ${id}: request`);
      const since = new Date(Date.now() - 60_000).toISOString();
      const channel = $("channel").value;
      // While the channel has any live run, only save: that run's last step starts the oldest saved request,
      // so requests go one by one in order and never hit GitHub's one-waiting-run limit.
      const queued = await channelBusy(channel);
      if (!queued)
        await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/dispatches`, {
          method: "POST",
          body: JSON.stringify({ ref: "main", inputs: { ...req.queue.inputs, channel, studio: id } }),
        });
      addJob({ id, since, upload, channel, title: title || state.source.title || state.source.videoId, at: Date.now() });
      resetForNext();
      msg.className = "msg ok";
      msg.innerHTML = `${queued ? "Line me lag gaya: is channel ka pichla video khatam hote hi apne aap shuru hoga." : "Shuru ho gaya."} Ab agla video daal sakte ho. <button class="btn-ghost" data-go="1">+ Agla video</button>`;
      track(id, since, upload);
    }
  } catch (e) {
    msg.className = "msg bad";
    msg.textContent = `Ruk gaya: ${e.message}`;
  }
  state.busy = false;
  refreshChecks();
};

async function creatorSubmit(upload, when, msg) {
  const title = $("title").value.trim();
  const desc = $("description").value.trim();
  const sel = $("channel").selectedOptions[0];
  const req = {
    url: state.source.url,
    channel_id: $("channel").value,
    upload,
    when: upload ? when : "now",
    ...(upload && when === "schedule" ? { publish_at: new Date(Date.parse(`${$("atDate").value}T${$("atTime").value}:00+05:30`)).toISOString() } : {}),
    ratio: seg("ratio"),
    ...(title ? { title } : {}),
    ...(desc ? { description: desc } : {}),
    ...(state.tags.length ? { tags: state.tags } : {}),
    ...lookRequest(),
    captions: captionsOn(),
    privacy: seg("privacy"),
    autoContrast: state.autoContrast,
    aiDisclosure: aiOn(),
  };
  const form = new FormData();
  form.set("request", JSON.stringify(req));
  for (const kind of ["poster", "thumbnail"]) {
    const im = state.images[kind];
    if (im) form.set(kind, im.file, `${kind}.${im.ext}`);
  }
  const row = await capi("/v1/admin/spectrum/requests", { method: "POST", body: form });
  const since = row.created_at || new Date().toISOString();
  addJob({ id: row.id, since, upload, status: "queued", channel: sel?.textContent || req.channel_id, title: title || state.source.title || state.source.videoId, at: Date.now() });
  resetForNext();
  msg.className = "msg ok";
  msg.innerHTML = `Line me lag gaya: is channel pe ek-ek karke render hoga. Ab agla video daal sakte ho. <button class="btn-ghost" data-go="1">+ Agla video</button>`;
  track(row.id, since, upload);
}

async function channelBusy(channel) {
  const runs = await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/runs?per_page=50`);
  return runs.workflow_runs.some((r) => r.status !== "completed" && r.display_title.startsWith(`repurpose ${channel} `));
}

/** Clear the per-video fields (URL, images, title, description, tags, rights) and keep the look + publish choices. */
function resetForNext() {
  $("url").value = "";
  state.source = null;
  $("urlMsg").className = "msg";
  $("urlMsg").textContent = "";
  $("rights").checked = false;
  for (const kind of ["poster", "thumbnail"]) imageSetters[kind]?.(null);
  $("title").value = "";
  $("description").value = "";
  state.titleIdx = -1;
  state.tags = [];
  state.aiDisclosure = null;
  renderTags();
  sourceTexts();
  makeTitles();
}

// ---------- my queue (localStorage): every request sent from this browser, newest first ----------
const JOBS_MAX = 20;
function loadJobs() {
  try {
    const list = JSON.parse(store.get("jobs") || "[]");
    return Array.isArray(list) ? list.filter((j) => j && /^[a-z0-9-]{6,64}$/.test(j.id) && Date.now() - (j.at || 0) < 7 * 86400_000) : [];
  } catch {
    return [];
  }
}
function saveJobs(list) {
  store.set("jobs", JSON.stringify(list.slice(0, JOBS_MAX)));
}
function addJob(job) {
  saveJobs([job, ...loadJobs().filter((j) => j.id !== job.id)]);
  renderQueue();
}
function updateJob(id, patch) {
  saveJobs(loadJobs().map((j) => (j.id === id ? { ...j, ...patch } : j)));
  renderQueue();
}
const STATUS_TEXT = { queued: ["", "Line me"], running: ["run", "Chal raha hai"], done: ["done", "Ho gaya"], deferred: ["warn", "Quota: baad me"], failed: ["fail", "Fail"] };
function renderQueue() {
  const list = loadJobs();
  $("queueCard").classList.toggle("hidden", !list.length);
  $("queue").innerHTML = list
    .map((j) => {
      const [cls, text] = STATUS_TEXT[j.status || "queued"] || STATUS_TEXT.queued;
      const pct = j.status === "running" && j.pct !== undefined ? ` ${j.pct}%` : "";
      return `<button class="qrow${live.id === j.id ? " on" : ""}" data-job="${esc(j.id)}"><span class="qt">${esc(j.title || j.id)}</span><span class="qm">${esc(j.channel || "")} · ${esc(new Date(j.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }))}</span><span class="qs ${cls}">${esc(text + pct)}</span></button>`;
    })
    .join("");
}
$("queue").addEventListener("click", (e) => {
  const b = e.target.closest("[data-job]");
  const j = b && loadJobs().find((x) => x.id === b.dataset.job);
  if (j && j.id !== live.id) track(j.id, j.since, j.upload);
});
/** Light status poll for every unfinished request in the list (the watched one is polled in detail by track). */
const PAGE_STATUS = { queued: "queued", dispatched: "queued", rendering: "running", uploading: "running", done: "done", deferred: "deferred", failed: "failed", cancelled: "failed" };
function creatorPct(v) {
  if (v.status === "uploading") return Math.round(overall("upload", v.progress?.phase === "upload" ? v.progress.pct ?? 0 : 0, v.upload));
  const p = cleanProgress(v.progress);
  return Math.round(overall(p?.phase === "done" ? "live" : p?.phase ?? "setup", p?.pct ?? 0, v.upload));
}
async function pollQueue() {
  if (CREATOR) {
    if (!state.token) return;
    try {
      const { requests } = await capi("/v1/admin/spectrum/requests?limit=20");
      saveJobs(
        requests.map((v) => ({ id: v.id, since: v.created_at, upload: v.upload, channel: v.channel, title: v.title, at: Date.parse(v.created_at) || Date.now(), status: PAGE_STATUS[v.status] || "queued", ...(PAGE_STATUS[v.status] === "running" ? { pct: creatorPct(v) } : {}) })),
      );
      renderQueue();
    } catch {}
    return;
  }
  if (!state.token) return;
  for (const j of loadJobs().filter((x) => !["done", "failed", "deferred"].includes(x.status))) {
    if (j.id === live.id) continue;
    try {
      const res = await getResult(j.id);
      if (!res) continue;
      if (res.status !== "running") updateJob(j.id, { status: ["done", "failed", "deferred"].includes(res.status) ? res.status : "done" });
      else {
        const p = await getProgress(j.id);
        updateJob(j.id, { status: "running", pct: Math.round(overall(p?.phase === "done" ? "live" : p?.phase ?? "setup", p?.pct ?? 0, j.upload)) });
      }
    } catch {}
  }
}

function finalStages(res, upload) {
  const j = res.jobs?.[0] || {};
  const runA = safeLink(res.run, "run ka log");
  if (res.status === "failed" || j.state === "failed") {
    const at = ["audio", "captions", "artwork", "render", "upload", "thumbnail"].includes(live.phase) ? live.phase : "render";
    const st = runningStages(at, "");
    st[at] = ["fail", `${esc(j.error || "Fail hua")}: ${runA}`];
    return st;
  }
  const st = runningStages("render", "");
  st.render = ["done", "Video ban gayi"];
  if (!upload) {
    st.live = CREATOR
      ? ["done", `<button class="btn-ghost" data-dl="video">Video download</button> <button class="btn-ghost" data-dl="thumbnail">Thumbnail</button> <button class="btn-ghost" data-dl="details">Details (title, tags)</button>`]
      : ["done", `${safeLink(res.run, "Artifacts → spectrum-renders")} (video, poster, thumbnail, details)`];
    return st;
  }
  const ist = (iso) => `${new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST`;
  const onYt = j.onYoutube || j.youtubeUrl;
  if (res.status === "deferred") {
    const again = CREATOR
      ? `YouTube quota khatam: ${esc(j.deferredUntil ? ist(j.deferredUntil) : "kal")} ke baad apne aap upload hoga`
      : `YouTube quota khatam: ${esc(j.deferredUntil || "")} (UTC) ke baad ${runA} me Re-run karo`;
    st.upload = onYt ? ["done", "Upload ho gaya"] : ["fail", again];
    st.thumbnail = onYt ? ["fail", again] : ["", "Upload ke baad"];
    return st;
  }
  st.upload = ["done", "Upload ho gaya"];
  st.thumbnail = j.thumbnailSet ? ["done", "Lag gaya"] : ["fail", "Thumbnail nahi laga (channel verified hona chahiye)"];
  const later = j.publishAt && Date.parse(j.publishAt) > Date.now();
  st.live = j.youtubeUrl
    ? ["done", safeLink(j.youtubeUrl)]
    : later
      ? ["done", `Scheduled: ${ist(j.publishAt)} pe live hoga · ${safeLink("https://studio.youtube.com/", "YouTube Studio")}`]
      : ["done", `Link public branch pe nahi rakha: ${safeLink("https://studio.youtube.com/", "YouTube Studio me dekho")}`];
  return st;
}

/** Live progress: GitHub run + job steps (setup) and requests/<id>/progress.json (pipeline phases) → one bar + timeline. */
const PHASES = [
  ["queue", "Queue", () => "GitHub runner ka wait", 2],
  ["setup", "Setup", () => "Node, ffmpeg, Whisper install", 12],
  ["audio", "MP3 (OVD)", () => "Source se audio nikalna", 8],
  ["captions", "Lyrics captions", () => (captionsOn() ? "Whisper word timing" : "Band hai"), 15],
  ["artwork", "Poster + thumbnail", () => (state.images.poster || state.images.thumbnail ? "Tumhari image fit + compress" : "Commons painting / auto"), 5],
  ["render", "Video render", () => `${dims(ratio()).pw} x ${dims(ratio()).ph}, poster + spectrum + caption`, 45],
  ["upload", "YouTube upload", () => "Resumable upload, retry on fail", 10],
  ["thumbnail", "Thumbnail set", () => "Tumhari image ya auto", 1],
  ["live", "Live / schedule", () => "Link yahan aayega", 2],
];
const PHASE_KEYS = PHASES.map(([k]) => k);
function timeline(st, upload = $("upload").checked) {
  $("timeline").innerHTML = PHASES.map(([k, label, def]) => {
    const off = !upload && (k === "upload" || k === "thumbnail");
    const [cls, html] = st[k] || (off ? ["skip", "Upload band hai (sirf render)"] : ["", esc(def())]);
    const mark = { done: "OK", run: "", fail: "!", skip: "–" }[cls] || "";
    return `<div class="tl ${cls}"${cls === "run" ? ' aria-current="step"' : ""}><div class="dot">${mark}</div><div><div class="t">${label}</div><div class="d">${html}</div></div></div>`;
  }).join("");
}
const mmss = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
/** Overall % from the current phase and its own %, weighted by how long each phase usually takes. */
function overall(phase, pct, upload) {
  const w = PHASES.map(([k, , , wt]) => (!upload && (k === "upload" || k === "thumbnail") ? 0 : wt));
  const total = w.reduce((a, b) => a + b, 0);
  const i = PHASE_KEYS.indexOf(phase);
  const before = w.slice(0, Math.max(0, i)).reduce((a, b) => a + b, 0);
  return Math.min(100, ((before + (w[i] || 0) * ((pct ?? 0) / 100)) / total) * 100);
}
const live = { since: 0, phase: "", phaseAt: 0, pct0: 0, pct: 0, label: "", timer: 0, gen: 0, id: "" };
function showProgress(phase, pct, label, upload, cls = "") {
  const box = $("progress");
  box.classList.remove("hidden");
  box.className = `progress ${cls}`;
  if (phase !== live.phase) (live.phase = phase), (live.phaseAt = Date.now()), (live.pct0 = pct ?? 0);
  live.pct = pct;
  live.label = label;
  const all = cls === "done" ? 100 : overall(phase, pct, upload);
  box.querySelector(".bar i").style.width = `${all.toFixed(1)}%`;
  box.querySelector(".bar").setAttribute("aria-valuenow", String(Math.round(all)));
  $("pPct").textContent = `${Math.round(all)}%`;
  $("pPhase").textContent = label;
  tickElapsed();
}
function tickElapsed() {
  if (!live.since) return;
  const el = Date.now() - live.since;
  let eta = "";
  // Rate from what this page has seen, so opening the page mid-render doesn't give a near-zero ETA.
  const done = live.pct - live.pct0;
  if (live.phase === "render" && done >= 3 && live.pct < 100) eta = ` · render ~${mmss(((Date.now() - live.phaseAt) / done) * (100 - live.pct))} baaki`;
  $("pElapsed").textContent = `${$("progress").classList.contains("done") || $("progress").classList.contains("fail") ? "Kul samay" : "Chal raha hai"} ${mmss(el)}${eta}`;
}
function progressDetail(p) {
  if (!p) return "";
  if (p.phase === "render") return p.detail ? `${p.pct ?? 0}% · ${esc(p.detail)}` : `${p.pct ?? 0}%`;
  if (p.phase === "upload") return `${p.pct ?? 0}% upload hua`;
  return p.pct !== undefined ? `${p.pct}%${p.detail ? ` · ${esc(p.detail)}` : ""}` : esc(p.detail || "Chal raha hai…");
}
/** progress.json is on a public branch: keep only known phases, a 0-100 integer and a short plain-text detail. */
function cleanProgress(p) {
  if (!p || typeof p !== "object" || !(PHASE_KEYS.includes(p.phase) || p.phase === "done")) return null;
  const n = Number(p.pct);
  return {
    phase: p.phase,
    ...(p.pct != null && Number.isFinite(n) ? { pct: Math.round(Math.min(100, Math.max(0, n))) } : {}),
    ...(typeof p.detail === "string" ? { detail: p.detail.slice(0, 160) } : {}),
    ...(typeof p.at === "string" ? { at: p.at } : {}),
    ...(typeof p.startedAt === "string" ? { startedAt: p.startedAt } : {}),
  };
}
async function getProgress(id) {
  try {
    const f = await gh(`/repos/${OWNER}/${REPO}/contents/requests/${id}/progress.json?ref=${BRANCH}&t=${Date.now()}`);
    return cleanProgress(JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(f.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)))));
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}
/** Stage map while running: everything before `phase` done, `phase` running with `html`. */
function runningStages(phase, html) {
  const st = {};
  for (const k of PHASE_KEYS) {
    if (k === phase) break;
    st[k] = ["done", k === "captions" && !captionsOn() ? "Band tha" : "Ho gaya"];
  }
  st[phase] = ["run", html];
  return st;
}

$("timeline").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-dl]");
  if (!b || !CREATOR || !live.id) return;
  try {
    const kind = b.dataset.dl;
    let blob;
    if (kind === "details") {
      const m = (await capi(`/v1/admin/spectrum/requests/${live.id}`)).result?.jobs?.[0]?.metadata || {};
      blob = new Blob([`Title:\n${m.title || ""}\n\nDescription:\n${m.description || ""}\n\nTags:\n${(m.tags || []).join(", ")}\n`], { type: "text/plain;charset=utf-8" });
    } else blob = await (await capiRaw(`/v1/admin/spectrum/requests/${live.id}/${kind}`)).blob();
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `song-to-short-${live.id}.${{ video: "mp4", thumbnail: "jpg", details: "txt" }[kind]}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  } catch (err) {
    $("trackMsg").textContent = `Download nahi hua: ${err.message}`;
  }
});
$("runLink").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || !CREATOR || !live.id) return;
  b.disabled = true;
  try {
    const v = await capi(`/v1/admin/spectrum/requests/${live.id}/${b.dataset.act}`, { method: "POST" });
    await pollQueue();
    track(v.id, v.created_at, v.upload);
  } catch (err) {
    $("trackMsg").textContent = `${b.textContent} nahi hua: ${err.message}`;
    b.disabled = false;
  }
});
function creatorLinks(v) {
  const acts = [];
  if (["queued", "deferred"].includes(v.status)) acts.push(`<button class="btn-ghost" data-act="cancel">Cancel</button>`);
  if (["failed", "cancelled", "deferred"].includes(v.status)) acts.push(`<button class="btn-ghost" data-act="retry">${v.status === "deferred" ? "Abhi try karo" : "Retry"}</button>`);
  $("runLink").innerHTML = [v.run ? `Workflow: ${safeLink(v.run, "run ka live log")}` : "", ...acts].filter(Boolean).join(" · ");
}
/** Creator: one GET per tick; the request row carries status, live progress and the final result. */
async function trackCreator(id, since, upload) {
  const gen = ++live.gen;
  live.id = id;
  live.phase = "";
  $("timeline").dataset.live = "1";
  timeline({}, upload);
  $("progress").classList.add("hidden");
  $("runLink").textContent = "";
  renderQueue();
  live.since = Date.parse(since) || Date.now();
  clearInterval(live.timer);
  live.timer = setInterval(tickElapsed, 1000);
  for (;;) {
    if (gen !== live.gen) return;
    try {
      const v = await capi(`/v1/admin/spectrum/requests/${id}`);
      if (gen !== live.gen) return;
      upload = v.upload;
      creatorLinks(v);
      live.since = Date.parse(v.started_at || v.created_at) || live.since;
      const page = PAGE_STATUS[v.status] || "queued";
      if (["done", "failed", "deferred"].includes(page)) {
        updateJob(id, { status: page });
        const st = finalStages(v.result, upload);
        timeline(st, upload);
        const failed = Object.values(st).some(([c]) => c === "fail");
        showProgress("live", 100, v.status === "cancelled" ? "Cancel hua" : failed ? "Ruk gaya: neeche dekho" : upload ? "Ho gaya" : "Video ban gayi", upload, failed ? "fail" : "done");
        break;
      }
      updateJob(id, { status: page, ...(page === "running" ? { pct: creatorPct(v) } : {}) });
      if (page === "queued") {
        timeline(runningStages("queue", v.status === "queued" ? "Is channel ka pichla video khatam hone ka wait" : "GitHub runner milne ka wait"), upload);
        showProgress("queue", 50, "Line me", upload);
      } else if (v.status === "uploading") {
        const pct = v.progress?.phase === "upload" ? v.progress.pct : undefined;
        timeline(runningStages("upload", pct !== undefined ? `${pct}% upload hua` : "Creator server se YouTube pe upload"), upload);
        showProgress("upload", pct ?? 0, `YouTube upload${pct !== undefined ? ` ${pct}%` : ""}`, upload);
      } else {
        const p = cleanProgress(v.progress);
        const phase = !p ? "setup" : p.phase === "done" ? "render" : p.phase;
        timeline(runningStages(phase, p ? progressDetail(p) : "Runner tayyar ho raha hai"), upload);
        showProgress(phase, p?.pct ?? 0, `${PHASES.find(([k]) => k === phase)[1]}${p?.pct !== undefined ? ` ${p.pct}%` : ""}`, upload);
      }
      $("trackMsg").textContent = "";
    } catch (e) {
      if (gen === live.gen) $("trackMsg").textContent = `Status check: ${e.message} (dobara try karega)`;
    }
    await sleep(document.hidden ? 15_000 : 3_000);
  }
  if (gen !== live.gen) return;
  clearInterval(live.timer);
  tickElapsed();
}

async function track(id, since, upload) {
  if (CREATOR) return trackCreator(id, since, upload);
  const gen = ++live.gen;
  live.id = id;
  live.phase = "";
  $("timeline").dataset.live = "1";
  timeline({}, upload);
  $("progress").classList.add("hidden");
  $("runLink").textContent = "";
  renderQueue();
  live.since = Date.parse(since) + 60_000;
  clearInterval(live.timer);
  live.timer = setInterval(tickElapsed, 1000);
  let run = null;
  let misses = 0;
  let tick = 0;
  let res = null;
  for (;; tick++) {
    if (gen !== live.gen) return;
    try {
      if (!run || run.status !== "completed") {
        const runs = await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/runs?event=workflow_dispatch&created=>=${since}&per_page=30`);
        run = runs.workflow_runs.find((r) => r.display_title.includes(`studio:${id}`)) || run;
      }
      if (run) {
        $("runLink").innerHTML = `Workflow: ${safeLink(run.html_url, "run ka live log")}`;
        live.since = Date.parse(run.run_started_at || run.created_at) || live.since;
      }
      if (!run || run.status === "completed" || tick % 4 === 0) res = await getResult(id);
      if (gen !== live.gen) return;
      const final = res && res.status !== "running";
      if (final) {
        updateJob(id, { status: ["done", "failed", "deferred"].includes(res.status) ? res.status : "done" });
        const st = finalStages(res, upload);
        timeline(st, upload);
        const failed = Object.values(st).some(([c]) => c === "fail");
        showProgress("live", 100, failed ? "Ruk gaya: neeche dekho" : upload ? "Ho gaya" : "Video ban gayi", upload, failed ? "fail" : "done");
        break;
      }
      // The run ended without writing a final result (e.g. it failed before the report step).
      if (run?.status === "completed" && ++misses >= 2) {
        timeline({ [live.phase && PHASE_KEYS.includes(live.phase) ? live.phase : "setup"]: ["fail", `Run ${esc(run.conclusion || "fail")} hua, result nahi aaya: ${safeLink(run.html_url, "log dekho")}`] }, upload);
        showProgress(live.phase || "setup", live.pct, `Run ${run.conclusion || "fail"} hua`, upload, "fail");
        updateJob(id, { status: "failed" });
        break;
      }
      if (!run || run.status === "queued" || run.status === "waiting" || run.status === "pending") {
        const why = !run || run.status === "waiting" || run.status === "pending" ? "Is channel ka pichla video khatam hone ka wait" : "GitHub runner milne ka wait";
        timeline(runningStages("queue", why), upload);
        showProgress("queue", 50, "Line me", upload);
      } else {
        const p = await getProgress(id);
        if (gen !== live.gen) return;
        updateJob(id, { status: "running", pct: Math.round(overall(p?.phase === "done" ? "live" : p?.phase ?? "setup", p?.pct ?? 0, upload)) });
        if (p) {
          const phase = p.phase === "done" ? "live" : p.phase;
          timeline(runningStages(phase, progressDetail(p)), upload);
          showProgress(phase, p.pct ?? 0, `${PHASES.find(([k]) => k === phase)[1]}${p.pct !== undefined ? ` ${p.pct}%` : ""}`, upload);
        } else {
          const jobs = await gh(`/repos/${OWNER}/${REPO}/actions/runs/${run.id}/jobs`);
          const steps = jobs.jobs?.[0]?.steps || [];
          const pipe = steps.findIndex((s) => s.name === "Run pipeline");
          const doneN = steps.filter((s, i) => (pipe < 0 || i < pipe) && s.status === "completed").length;
          const cur = steps.find((s) => s.status === "in_progress");
          const pct = pipe > 0 ? (doneN / pipe) * 100 : 0;
          const inPipe = cur?.name === "Run pipeline";
          timeline(runningStages(inPipe ? "audio" : "setup", esc(inPipe ? "Shuru ho raha hai…" : cur ? `Step: ${cur.name}` : "Runner tayyar ho raha hai")), upload);
          showProgress(inPipe ? "audio" : "setup", inPipe ? 0 : pct, inPipe ? "MP3 (OVD)" : `Setup ${Math.round(pct)}%`, upload);
        }
      }
      $("trackMsg").textContent = "";
    } catch (e) {
      if (gen === live.gen) $("trackMsg").textContent = `Status check: ${e.message} (dobara try karega)`;
    }
    await new Promise((r) => setTimeout(r, document.hidden ? 15_000 : 5_000));
  }
  if (gen !== live.gen) return;
  clearInterval(live.timer);
  tickElapsed();
}

// ---------- boot ----------
if (!CREATOR) loadChannels();
sourceTexts();
updatePrompts();
renderTags();
login();
// Older page versions kept only the last request.
const last = store.get("last");
if (last) {
  try {
    const l = JSON.parse(last);
    if (!loadJobs().some((j) => j.id === l.id)) saveJobs([{ ...l, title: l.id, at: Date.parse(l.since) || Date.now() }, ...loadJobs()]);
  } catch {}
  store.set("last", null);
}
renderQueue();
const watch = !CREATOR && state.token && loadJobs().find((j) => !["done", "failed", "deferred"].includes(j.status));
if (watch) {
  go(5);
  track(watch.id, watch.since, watch.upload);
} else go(Number(location.hash.match(/^#step-([0-5])$/)?.[1] ?? 0));
setInterval(pollQueue, 30_000);
