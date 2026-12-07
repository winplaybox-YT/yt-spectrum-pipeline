// Song to Short Studio: a static GitHub Pages front end for the repurpose workflow (design: Claude "Song to Short Studio - Steps").
// Uploads the optional poster/thumbnail + request.json to requests/<id>/ on the spectrum-uploads branch,
// dispatches repurpose.yml with studio=<id>, then polls the run and requests/<id>/result.json.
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
async function login() {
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
  $("who").innerHTML = on ? `Login nahi hai` : `Logged in as <b>Myself</b> (@${esc(state.login)}) <button id="logout">Logout</button>`;
  if (!on)
    $("logout").onclick = () => {
      store.set("token", null);
      location.reload();
    };
  refreshChecks();
}
$("tokenSave").onclick = () => {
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
  if (id === "style" || id === "position") drawTiles();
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
const DEITIES = [
  { re: /hanuman|bajrang|balaji|pavan ?putra|anjani|हनुमान|बजरंग|बालाजी/i, en: "Lord Hanuman", hi: "जय हनुमान", look: "Lord Hanuman with orange-red complexion, golden crown and gada (mace), muscular and serene, devotion in his eyes, saffron flag behind" },
  { re: /shani|शनि/i, en: "Shani Dev", hi: "जय शनि देव", look: "Shani Dev, dark blue-black complexion, golden crown, holding a sword and bow, seated on a crow, calm powerful gaze, deep blue and gold palette" },
  { re: /mahadev|shiv|bhole|shankar|neelkanth|महादेव|शिव|भोले|शंकर/i, en: "Lord Shiva", hi: "हर हर महादेव", look: "Lord Shiva in meditation on Mount Kailash, blue skin, crescent moon and Ganga in his matted hair, trishul and damru, cobra around the neck, snowy peaks" },
  { re: /khatu|shyam baba|श्याम बाबा|खाटू/i, en: "Khatu Shyam Ji", hi: "जय श्री श्याम", look: "Khatu Shyam Baba with a richly decorated shringar, flower garlands, peacock feathers and a glowing golden crown, temple lamps" },
  { re: /krishna|kanha|kanhaiya|govind|gopal|murli|radhe|radha|कृष्ण|कान्हा|राधे|गोविंद/i, en: "Lord Krishna", hi: "राधे राधे", look: "Lord Krishna playing the flute under a kadamba tree, blue skin, peacock feather crown, yellow pitambar, cows and Yamuna river at golden hour" },
  { re: /\bram\b|raam|siya ?ram|raghu|राम|रघु/i, en: "Lord Rama", hi: "जय श्री राम", look: "Lord Rama with bow and arrow, blue-green complexion, golden crown, calm divine smile, saffron sky and Ayodhya temple behind" },
  { re: /ganesh|ganpati|vinayak|gajanan|गणेश|गणपति/i, en: "Lord Ganesha", hi: "गणपति बप्पा मोरया", look: "Lord Ganesha seated on a lotus throne, elephant head, golden ornaments, modak in hand, mouse at his feet, marigold flowers" },
  { re: /durga|ambe|sherawali|jagdamba|navratri|दुर्गा|अम्बे|शेरावाली/i, en: "Maa Durga", hi: "जय माता दी", look: "Maa Durga riding a lion, red saree, many arms holding divine weapons, golden crown, fierce yet compassionate, glowing red and gold" },
  { re: /kali|काली/i, en: "Maa Kali", hi: "जय माँ काली", look: "Maa Kali, dark blue skin, fierce eyes, flowing black hair, sword in hand, dramatic red and black sky" },
  { re: /lakshmi|laxmi|लक्ष्मी/i, en: "Maa Lakshmi", hi: "जय माँ लक्ष्मी", look: "Maa Lakshmi standing on a pink lotus, red saree, gold coins flowing from her hand, elephants on both sides, soft golden light" },
  { re: /saraswati|सरस्वती/i, en: "Maa Saraswati", hi: "जय माँ सरस्वती", look: "Maa Saraswati in a white saree playing the veena on a white lotus, swan beside her, soft pastel light" },
  { re: /sai|साईं/i, en: "Sai Baba", hi: "ॐ साईं राम", look: "Shirdi Sai Baba seated, white robe and head cloth, gentle blessing hand, warm diya light" },
  { re: /vishnu|narayan|विष्णु|नारायण/i, en: "Lord Vishnu", hi: "ॐ नमो नारायण", look: "Lord Vishnu resting on Sheshnag in the cosmic ocean, four arms with conch, chakra, mace and lotus, Lakshmi at his feet" },
  { re: /bhairav|भैरव/i, en: "Kaal Bhairav", hi: "जय काल भैरव", look: "Kaal Bhairav with a trident and a dog beside him, dark smoky temple, fiery glow" },
];
function subject() {
  const t = `${state.source?.title || ""} ${state.source?.author || ""}`;
  return DEITIES.find((d) => d.re.test(t)) || { en: "a Hindu deity from the song", hi: "भक्ति", look: "the deity the song is about, in traditional iconography, divine golden aura" };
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

// ---------- step 3: overlay preview (same rules as src/studio.ts + AudioSpectrumVideo) ----------
const BAND = { bottom: { "9:16": [0.52, 0.82], "16:9": [0.6, 0.96] }, middle: { "9:16": [0.37, 0.66], "16:9": [0.3, 0.72] } };
const scrimFor = (lum, detail) => Math.round(Math.min(0.85, Math.max(0.4, 0.4 + Math.max(0, lum - 0.25) * 0.9 + Math.min(detail, 0.25) * 0.8)) * 100) / 100;
function measure(el, r, pos) {
  const n = 96;
  const c = Object.assign(document.createElement("canvas"), { width: n, height: n });
  const x = c.getContext("2d");
  x.drawImage(el, 0, 0, n, n);
  const px = x.getImageData(0, 0, n, n).data;
  const g = (i) => (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  const [t, b] = BAND[pos][r];
  const y0 = Math.floor(t * n), y1 = Math.ceil(b * n);
  let sum = 0, grad = 0, cnt = 0;
  for (let y = y0; y < y1; y++)
    for (let xx = 0; xx < n; xx++) {
      const v = g(y * n + xx);
      sum += v;
      if (xx + 1 < n && y + 1 < y1) grad += Math.abs(v - g(y * n + xx + 1)) + Math.abs(v - g((y + 1) * n + xx));
      cnt++;
    }
  return { luminance: sum / cnt, detail: grad / cnt, scrim: scrimFor(sum / cnt, grad / cnt) };
}
/** Sample backgrounds like the design's tiles: dark, bright and busy/realistic. */
function sample(kind, W, H) {
  const c = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const x = c.getContext("2d");
  if (kind === "busy") {
    const cols = ["#C65D3B", "#2E6F8E", "#E8C547", "#4B8B4F"];
    x.save();
    x.translate(W / 2, H / 2);
    x.rotate(-Math.PI / 4);
    for (let i = -40; i < 40; i++) {
      x.fillStyle = cols[(i + 400) % 4];
      x.fillRect(i * 18, -H * 2, 18, H * 4);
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
let anim;
function drawTiles() {
  cancelAnimationFrame(anim);
  const r = ratio();
  const portrait = r === "9:16";
  const [W, H] = portrait ? [210, 373] : [340, 191];
  const pos = seg("position");
  const own = state.images.poster?.el;
  const list = [
    ...(own ? [{ name: "Tumhari poster", el: own, own: true }] : []),
    { name: "Dark image", el: sample("dark", W, H) },
    { name: "Bright image", el: sample("bright", W, H) },
    { name: "Busy / realistic", el: sample("busy", W, H) },
  ].map((t) => ({ ...t, c: measure(t.el, r, pos) }));
  const scrimOf = (t) => (state.autoContrast ? t.c.scrim : 0.15);
  const pct = (v) => `${Math.round(v * 100)}%`;
  const offNote = { "Dark image": "Scrim off", "Bright image": "Scrim off: spectrum kho jata hai", "Busy / realistic": "Scrim off: caption bheed me", "Tumhari poster": "Scrim off" };
  $("tiles").innerHTML = list
    .map((t, i) => `<div class="tile${t.own ? " own" : ""}"><canvas data-i="${i}" width="${W * 2}" height="${H * 2}" style="width:${W}px;height:${H}px"></canvas><div class="name">${t.name}</div><div class="note">${state.autoContrast ? `Scrim ${pct(t.c.scrim)}${t.own ? ` · brightness ${pct(t.c.luminance)}, detail ${pct(t.c.detail)}` : ""}` : offNote[t.name]}</div></div>`)
    .join("");
  const demo = list.filter((t) => !t.own);
  $("autoContrast").textContent = state.autoContrast ? "On: image ke hisaab se scrim" : "Off: koi scrim nahi";
  $("autoContrast").classList.toggle("on", state.autoContrast);
  $("autoContrast").setAttribute("aria-pressed", String(state.autoContrast));
  $("contrastNote").textContent = `Image ki brightness aur detail naap ke scrim ki strength set hoti hai: ${demo.map((t) => `${t.name.split(" ")[0].toLowerCase()} ${pct(t.c.scrim)}`).join(", ")}.${own ? "" : " Poster upload nahi hui to workflow wali image pe bhi yahi rule lagega."}`;
  const canvases = [...$("tiles").querySelectorAll("canvas")];
  const levels = new Array(portrait ? 48 : 64).fill(0.2);
  const t0 = performance.now();
  const frame = (now) => {
    const t = (now - t0) / 1000;
    for (let i = 0; i < levels.length; i++) levels[i] += ((0.5 + 0.5 * Math.sin(t * (3 + (i % 7)) + i)) * (1 - i / levels.length) * 0.9 + Math.random() * 0.15 - levels[i]) * 0.25;
    canvases.forEach((cv, i) => drawFrame(cv, list[i].el, scrimOf(list[i]), r, pos, seg("style"), levels, t));
    anim = requestAnimationFrame(frame);
  };
  anim = requestAnimationFrame(frame);
}
$("autoContrast").onclick = () => ((state.autoContrast = !state.autoContrast), drawTiles());
function drawFrame(cv, img, scrim, r, pos, style, levels, t) {
  const x = cv.getContext("2d");
  const W = cv.width, H = cv.height;
  const portrait = r === "9:16";
  x.fillStyle = "#05060a";
  x.fillRect(0, 0, W, H);
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const ir = iw / ih, fr = W / H;
  if (Math.abs(Math.log(ir / fr)) < 0.12) {
    const [sw, sh] = ir > fr ? [ih * fr, ih] : [iw, iw / fr];
    x.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, W, H);
  } else {
    x.filter = "blur(14px) brightness(0.5)";
    x.drawImage(img, 0, 0, W, H);
    x.filter = "none";
    const s = Math.min(W / iw, H / ih);
    x.drawImage(img, (W - iw * s) / 2, (H - ih * s) / 2, iw * s, ih * s);
  }
  const [bt, bb] = BAND[pos][r];
  const sg = x.createLinearGradient(0, 0, 0, H);
  const a = (k) => `rgba(0,0,0,${scrim * k})`;
  const cl = (v) => Math.min(1, Math.max(0, v));
  if (pos === "middle") {
    sg.addColorStop(cl(bt - 0.12), "rgba(0,0,0,0)"); sg.addColorStop(cl(bt + 0.04), a(1)); sg.addColorStop(cl(bb - 0.04), a(1)); sg.addColorStop(cl(bb + 0.12), "rgba(0,0,0,0)");
  } else {
    sg.addColorStop(cl(bt - 0.14), "rgba(0,0,0,0)"); sg.addColorStop(cl(bt + 0.02), a(0.85)); sg.addColorStop(cl(bb), a(1)); sg.addColorStop(1, a(1));
  }
  x.fillStyle = sg;
  x.fillRect(0, 0, W, H);
  // spectrum (same boxes as Spectrum.tsx)
  const left = portrait ? W * 0.08 : W * 0.12;
  const bw = W * 0.76;
  const base = H * (pos === "middle" ? 0.5 : portrait ? 0.66 : 0.8);
  const maxBar = H * (portrait ? 0.085 : 0.13);
  const half = levels.slice().reverse().concat(levels);
  const slot = bw / half.length, w = Math.max(2, slot * 0.62);
  const grad = x.createLinearGradient(left, 0, left + bw, 0);
  grad.addColorStop(0, "#ff4fd8"); grad.addColorStop(0.5, "#7cf7ff"); grad.addColorStop(1, "#ff4fd8");
  x.save();
  x.shadowColor = "rgba(0,0,0,0.85)";
  x.shadowBlur = 4;
  x.fillStyle = grad;
  half.forEach((v, i) => {
    const h = Math.max(w, Math.pow(v, 1.4) * maxBar * 1.5);
    const bx = left + i * slot + (slot - w) / 2;
    if (style === "dots") for (let k = 0; k < Math.max(1, Math.round(h / (w * 1.45))); k++) { x.beginPath(); x.arc(bx + w / 2, base - w / 2 - k * w * 1.45, w / 2, 0, Math.PI * 2); x.fill(); }
    else {
      x.fillRect(bx, base - h, w, h);
      if (style === "mirror") { x.globalAlpha = 0.3; x.fillRect(bx, base + w * 0.6, w, h * 0.4); x.globalAlpha = 1; }
    }
  });
  x.restore();
  // captions
  const fs = portrait ? W * 0.062 : H * 0.05;
  const cy = H * (pos === "middle" ? (portrait ? 0.555 : 0.59) : portrait ? 0.69 : 0.845) + fs;
  const words = subject().hi.split(/\s+/).concat(["बोलो"]);
  x.font = `800 ${fs}px "Noto Sans Devanagari", system-ui, sans-serif`;
  x.textAlign = "center";
  const text = words.join("  ");
  if (scrim >= 0.7) { const tw = x.measureText(text).width; x.fillStyle = "rgba(0,0,0,0.42)"; x.beginPath(); x.roundRect(W / 2 - tw / 2 - fs * 0.6, cy - fs * 1.1, tw + fs * 1.2, fs * 1.6, fs * 0.4); x.fill(); }
  x.lineWidth = Math.max(2, fs / 7);
  x.strokeStyle = "rgba(0,0,0,0.9)";
  x.strokeText(text, W / 2, cy);
  const active = Math.floor(t * 1.5) % words.length;
  let cx = W / 2 - x.measureText(text).width / 2;
  x.textAlign = "left";
  words.forEach((wd, i) => { x.fillStyle = i === active ? "#7cf7ff" : "#fff"; x.fillText(wd, cx, cy); cx += x.measureText(wd + "  ").width; });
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
    [state.login ? "ok" : "bad", state.login ? `Login: @${state.login}` : "Login karo (Overview page pe token)"],
    [state.source ? "ok" : "bad", state.source ? "URL check ho gaya" : "Step 1 me URL check karo"],
    [$("rights").checked ? "ok" : "bad", $("rights").checked ? "Rights confirm kiye" : "Step 1 me rights wala box tick karo"],
    [title.length > 100 || /[<>]/.test(title) ? "bad" : "ok", title ? (/[<>]/.test(title) ? "Title me < ya > nahi chalega" : `Title ${title.length}/100${title.length > 60 ? " (60 ke andar best)" : ""}`) : "Title: AI banayega"],
    [bytes(desc) > 5000 ? "bad" : "ok", desc ? `Description ${bytes(desc)}/5000 bytes` : "Description: AI banayega (credit line ke saath)"],
    [longTag || tagsLen > 500 || state.tags.length > 60 ? "bad" : "ok", state.tags.length > 60 ? `Tags ${state.tags.length}/60 max` : longTag ? `Tag 60 characters se lamba: "${longTag.slice(0, 20)}…"` : state.tags.length ? `Tags ${tagsLen}/500 characters` : "Tags: AI banayega"],
    [state.images.thumbnail ? "ok" : "warn", state.images.thumbnail ? "Thumbnail: tumhari image" : "Thumbnail: workflow banayega"],
    [state.images.poster ? "ok" : "warn", state.images.poster ? "Poster: tumhari image" : "Poster: workflow banayega (Commons painting)"],
    ...(own !== "myself" ? [["warn", own === "other" ? "Kisi aur ka content: sirf video banegi, upload band" : "Source ka credit aur license description me rakho"]] : []),
  ];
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
  $("warn").textContent = `Dhyan do: request (title, description, tags aur images) is repo ki public spectrum-uploads branch pe save hoti hai.${priv !== "public" ? " Unlisted/Private video ka link wahan nahi likha jaata, par details dikh sakti hain." : ""}`;
  $("go").textContent = !upload ? "Sirf video banao (render)" : w === "now" ? "Render and publish now" : w === "schedule" ? "Render and schedule" : "Add to auto queue";
  const pv = state.images.thumbnail?.url || state.source?.thumb;
  if (pv) $("pvThumb").src = pv;
  else $("pvThumb").removeAttribute("src");
  $("pvText").textContent = state.images.thumbnail ? "Tumhari thumbnail + video + details ek saath attach honge." : "Thumbnail workflow banayega; video + details ek saath attach honge.";
  if (!$("timeline").dataset.live) timeline({});
  refreshChecks();
}
$("upload").onchange = refreshPublish;

const STAGES = [
  ["render", "Video render", () => `${dims(ratio()).pw} x ${dims(ratio()).ph}, poster + spectrum + caption`],
  ["upload", "YouTube upload", () => "Resumable upload, retry on fail"],
  ["thumb", "Thumbnail set", () => "Tumhari image ya auto"],
  ["schedule", "Schedule", () => "Time lock hota hai"],
  ["live", "Live", () => "Link yahan aayega"],
];
function timeline(st) {
  $("timeline").innerHTML = STAGES.map(([k, label, def]) => {
    const [cls, html] = st[k] || ["", esc(def())];
    const mark = { done: "OK", run: "...", fail: "!" }[cls] || "";
    return `<div class="tl ${cls}"><div class="dot">${mark}</div><div><div class="t">${label}</div><div class="d">${html}</div></div></div>`;
  }).join("");
}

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
  $("timeline").dataset.live = "1";
  try {
    const when = seg("when");
    let schedule = "";
    if (when === "auto") schedule = "auto";
    if (when === "schedule") {
      if (!$("atDate").value || !$("atTime").value) throw new Error("Schedule ki date aur time chuno");
      if (Date.parse(`${$("atDate").value}T${$("atTime").value}:00+05:30`) < Date.now() + 15 * 60_000) throw new Error("Schedule kam se kam 15 min aage ka hona chahiye");
      schedule = `${$("atDate").value} ${$("atTime").value}`;
    }
    $("runLink").textContent = "Images + request save ho rahe hain…";
    timeline({});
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
      spectrumStyle: seg("style"),
      spectrumPosition: seg("position"),
      captions: want !== "audio",
      privacy: seg("privacy"),
      autoContrast: state.autoContrast,
      aiDisclosure: aiOn(),
      owner: seg("owner"),
      want,
      by: state.login,
    };
    await putFile(`requests/${id}/request.json`, b64text(JSON.stringify(req, null, 2) + "\n"), `studio ${id}: request`);
    const since = new Date(Date.now() - 60_000).toISOString();
    await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref: "main", inputs: { url: state.source.url, channel: $("channel").value, upload: String(upload), schedule, ratio: seg("ratio"), studio: id } }),
    });
    $("runLink").textContent = "Workflow start ho raha hai…";
    store.set("last", JSON.stringify({ id, since, upload }));
    track(id, since, upload);
  } catch (e) {
    msg.className = "msg bad";
    msg.textContent = `Ruk gaya: ${e.message}`;
    $("runLink").textContent = "";
    delete $("timeline").dataset.live;
    state.busy = false;
    refreshChecks();
  }
};

function finalStages(res, upload) {
  const j = res.jobs?.[0] || {};
  const runA = safeLink(res.run, "run ka log");
  const st = {};
  if (res.status === "failed" || j.state === "failed") {
    st.render = ["fail", `${esc(j.error || "Fail hua")}: ${runA}`];
    return st;
  }
  st.render = ["done", "Video ban gayi"];
  if (!upload) {
    st.upload = ["", "Upload band tha"];
    st.live = ["done", `${safeLink(res.run, "Artifacts → spectrum-renders")} (video, poster, thumbnail, details)`];
    return st;
  }
  const ist = (iso) => `${new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST`;
  const onYt = j.onYoutube || j.youtubeUrl;
  if (res.status === "deferred") {
    const again = `YouTube quota khatam: ${esc(j.deferredUntil || "")} (UTC) ke baad ${runA} me Re-run karo`;
    st.upload = onYt ? ["done", "Upload ho gaya"] : ["fail", again];
    st.thumb = onYt ? ["fail", again] : ["", "Upload ke baad"];
    return st;
  }
  st.upload = ["done", "Upload ho gaya"];
  st.thumb = j.thumbnailSet ? ["done", "Lag gaya"] : ["fail", "Thumbnail nahi laga (channel verified hona chahiye)"];
  const later = j.publishAt && Date.parse(j.publishAt) > Date.now();
  st.schedule = j.publishAt ? ["done", ist(j.publishAt)] : ["", "Abhi publish"];
  st.live = j.youtubeUrl
    ? ["done", safeLink(j.youtubeUrl)]
    : later
      ? ["run", `${ist(j.publishAt)} pe live hoga · ${safeLink("https://studio.youtube.com/", "YouTube Studio")}`]
      : ["done", `Link public branch pe nahi rakha: ${safeLink("https://studio.youtube.com/", "YouTube Studio me dekho")}`];
  return st;
}

async function track(id, since, upload) {
  $("timeline").dataset.live = "1";
  state.busy = true;
  refreshChecks();
  let run = null;
  let misses = 0;
  for (;;) {
    try {
      const runs = await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/runs?event=workflow_dispatch&created=>=${since}&per_page=30`);
      run = runs.workflow_runs.find((r) => r.display_title.includes(`studio:${id}`)) || run;
      if (run) $("runLink").innerHTML = `Workflow: ${safeLink(run.html_url, "run dekho")}`;
      const res = await getResult(id);
      const final = res && res.status !== "running";
      // The run ended without writing a final result (e.g. it failed before the report step).
      if (!final && run?.status === "completed" && ++misses >= 2) {
        timeline({ render: ["fail", `Run ${esc(run.conclusion || "fail")} hua, result nahi aaya: ${safeLink(run.html_url, "log dekho")}`] });
        break;
      }
      if (final) {
        timeline(finalStages(res, upload));
        break;
      }
      timeline(res?.status === "running" ? { render: ["run", "Chal raha hai (~10–20 min): MP3 → captions → render"] } : {});
      $("goMsg").textContent = "";
    } catch (e) {
      $("goMsg").textContent = `Status check: ${e.message} (dobara try karega)`;
    }
    await new Promise((r) => setTimeout(r, 15_000));
  }
  store.set("last", null);
  state.busy = false;
  refreshChecks();
}

// ---------- boot ----------
loadChannels();
sourceTexts();
updatePrompts();
renderTags();
login();
const last = store.get("last");
if (last && state.token) {
  const l = JSON.parse(last);
  go(5);
  track(l.id, l.since, l.upload);
} else go(Number(location.hash.match(/^#step-([0-5])$/)?.[1] ?? 0));
