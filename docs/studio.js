// Song to Short Studio: a static GitHub Pages front end for the repurpose workflow.
// Uploads the optional poster/thumbnail + request.json to requests/<id>/ on the spectrum-uploads branch,
// dispatches repurpose.yml with studio=<id>, then polls the run and requests/<id>/result.json.
const OWNER = "winplaybox-YT";
const REPO = "yt-spectrum-pipeline";
const BRANCH = "spectrum-uploads";
const API = "https://api.github.com";
const $ = (id) => document.getElementById(id);
const store = { get: (k) => localStorage.getItem(`studio.${k}`), set: (k, v) => (v == null ? localStorage.removeItem(`studio.${k}`) : localStorage.setItem(`studio.${k}`, v)) };

const state = {
  step: 1,
  token: store.get("token"),
  login: "",
  source: null, // { url, videoId, short, title, author, thumb }
  images: { poster: null, thumbnail: null }, // { file, url, ext, contrast? }
  titleIdx: -1,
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
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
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
    $("who").innerHTML = `Myself: <b>@${user.login}</b> <button id="logout">Logout</button>`;
    $("logout").onclick = () => {
      store.set("token", null);
      location.reload();
    };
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
  if (on) $("who").innerHTML = `<span>Login nahi hai</span>`;
}
$("tokenSave").onclick = () => {
  const t = $("tokenInput").value.trim();
  if (!t) return;
  state.token = t;
  store.set("token", t);
  $("tokenInput").value = "";
  login();
};

// ---------- stepper ----------
const STEPS = ["Source", "Images", "Poster overlay", "YT details", "Publish"];
function renderStepper() {
  $("stepper").innerHTML = STEPS.map((n, i) => `<button data-s="${i + 1}" class="${state.step === i + 1 ? "on" : ""}"><b>${i + 1}. ${n}</b><span class="st">${stepStatus(i + 1)}</span></button>`).join("");
  $("stepper").querySelectorAll("button").forEach((b) => (b.onclick = () => go(Number(b.dataset.s))));
}
function stepStatus(n) {
  if (n === 1) return state.source ? "✓ " + (state.source.short ? "Short" : "Video") : "URL do";
  if (n === 2) return [state.images.thumbnail ? "thumb ✓" : "thumb auto", state.images.poster ? "poster ✓" : "poster auto"].join(" · ");
  if (n === 3) return `${seg("style")} · ${seg("position") === "bottom" ? "neeche" : "beech"}`;
  if (n === 4) return $("title").value.trim() ? "title ✓" : "AI details";
  return { now: "Abhi", schedule: "Schedule", auto: "Auto slot" }[seg("when")];
}
function go(n) {
  state.step = Math.max(1, Math.min(5, n));
  document.querySelectorAll(".step").forEach((s) => s.classList.toggle("on", Number(s.dataset.step) === state.step));
  renderStepper();
  if (state.step === 3) drawPreview();
  if (state.step === 4) refreshChecks();
  if (state.step === 5) refreshPublish();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
document.querySelectorAll(".next").forEach((b) => (b.onclick = () => go(state.step + 1)));
document.querySelectorAll(".back").forEach((b) => (b.onclick = () => go(state.step - 1)));

// segmented buttons
function seg(id) {
  return $(id).querySelector("button.on")?.dataset.v;
}
document.querySelectorAll(".seg").forEach((g) =>
  g.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    g.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    onChange(g.id);
  }),
);
function onChange(id) {
  if (id === "owner") ownerNote();
  if (id === "ratio" || id === "kind") updatePrompts();
  if (id === "style" || id === "position") drawPreview();
  if (id === "when") refreshPublish();
  renderStepper();
  refreshChecks();
}

// ---------- step 1: source ----------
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
  const ref = parseUrl($("url").value);
  const box = $("source");
  box.classList.remove("hidden");
  if (!ref) {
    state.source = null;
    box.innerHTML = `<span class="msg bad">Ye YouTube video/Shorts URL nahi lagta. (Channel URL ke liye purana form use karo.)</span>`;
    return renderStepper();
  }
  box.innerHTML = `<span class="note">Check kar raha hoon…</span>`;
  let meta = {};
  try {
    const watch = `https://www.youtube.com/watch?v=${ref.videoId}`;
    meta = await (await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`)).json();
  } catch {
    try {
      meta = await (await fetch(`https://noembed.com/embed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${ref.videoId}`)}`)).json();
    } catch {}
  }
  state.source = { ...ref, title: meta.title || "", author: meta.author_name || "", thumb: `https://i.ytimg.com/vi/${ref.videoId}/hqdefault.jpg` };
  if (ref.short) setSeg("ratio", "auto");
  box.innerHTML = `<img src="${state.source.thumb}" alt=""><div><b>${esc(state.source.title || ref.videoId)}</b><div class="note">${esc(state.source.author)}</div><div class="tag">✓ ${ref.short ? "Short → 9:16" : "Video → 16:9"} · MP3 workflow nikalega (poori length)</div></div>`;
  updatePrompts();
  makeTitles();
  renderStepper();
  refreshChecks();
}
$("check").onclick = checkUrl;
$("url").addEventListener("keydown", (e) => e.key === "Enter" && checkUrl());
function setSeg(id, v) {
  $(id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.v === v));
}
function ownerNote() {
  const o = seg("owner");
  $("ownerNote").className = `note${o === "other" ? " warn" : ""}`;
  $("ownerNote").textContent = o === "other" ? "Kisi aur ka gaana upload karne pe Content ID claim / strike aa sakta hai. Pehle 'upload band' karke sirf video banao, ya licence lo." : o === "licensed" ? "Licence ki details description me daal dena." : "";
  if (o === "other") $("upload").checked = false;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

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
  return state.source?.short ? "9:16" : "16:9";
}
function updatePrompts() {
  const r = ratio();
  const d = subject();
  if (!$("headline").dataset.edited) $("headline").value = d.hi;
  const head = $("headline").value.trim() || d.hi;
  const portrait = r === "9:16";
  const [pw, ph] = portrait ? [1080, 1920] : [1920, 1080];
  const [tw, th] = portrait ? [1080, 1920] : [1280, 720];
  $("posterSize").textContent = `${r} · ${pw}×${ph}`;
  $("thumbSize").textContent = `${r} · ${tw}×${th}`;
  const song = state.source?.title ? ` The song: "${state.source.title}".` : "";
  if (!$("posterPrompt").dataset.edited)
    $("posterPrompt").value = [
      `Devotional ${portrait ? "vertical" : "widescreen"} poster artwork of ${d.look}.${song}`,
      "Divine glowing aura, rich saturated colours, highly detailed painterly realism, cinematic lighting, sacred and peaceful mood.",
      portrait
        ? "Composition: the deity large and centred in the upper 55% of the frame; the lower 40% calm, darker and simple (soft clouds, glow or temple bokeh) because lyrics and a music visualizer go there."
        : "Composition: the deity large in the upper and centre area; the bottom third calm, darker and simple (soft clouds, glow or bokeh) because lyrics and a music visualizer go there.",
      `Aspect ratio ${r} (${pw}x${ph}).`,
      "Absolutely no text, letters, numbers, logos, watermark, signature, border or frame.",
    ].join("\n");
  if (!$("thumbPrompt").dataset.edited)
    $("thumbPrompt").value = [
      `YouTube ${portrait ? "Shorts cover" : "thumbnail"}, aspect ratio ${r} (${tw}x${th}), of ${d.look}.`,
      "Close-up, very high contrast, vivid saturated colours, dramatic rim light and golden glow, clean slightly dark background so text pops.",
      `Add the text "${head}" in big, thick, bold ${/[\u0900-\u097F]/.test(head) ? "Hindi (Devanagari)" : ""} letters, bright yellow/white with a heavy dark outline and glow, placed ${portrait ? "in the middle-lower part (keep the bottom 15% empty)" : "on the left side (keep the bottom-right corner empty for the duration badge)"}.`,
      "Only that text. No other words, no logo, no watermark.",
    ].join("\n");
  renderStepper();
}
["posterPrompt", "thumbPrompt", "headline"].forEach((id) =>
  $(id).addEventListener("input", () => {
    $(id).dataset.edited = "1";
    if (id === "headline") updatePrompts();
  }),
);
document.querySelectorAll(".copy").forEach((b) =>
  (b.onclick = async () => {
    await navigator.clipboard.writeText($(b.dataset.copy).value);
    b.textContent = "Copied ✓";
    b.classList.add("done");
    setTimeout(() => ((b.textContent = "Copy prompt"), b.classList.remove("done")), 1500);
  }),
);

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
document.querySelectorAll(".drop").forEach((drop) => {
  const kind = drop.dataset.kind;
  const input = drop.querySelector("input");
  const img = drop.querySelector("img");
  const rm = drop.querySelector(".remove");
  const status = $(kind === "poster" ? "posterStatus" : "thumbStatus");
  const set = async (file) => {
    if (state.images[kind]?.url) URL.revokeObjectURL(state.images[kind].url);
    if (!file) {
      state.images[kind] = null;
      img.classList.add("hidden");
      rm.classList.add("hidden");
      drop.querySelector(".dropText").classList.remove("hidden");
      status.textContent = "Upload nahi hua: workflow banayega";
      status.className = "status";
      input.value = "";
    } else {
      if (!EXT[file.type]) return alert("Sirf JPG, PNG ya WebP");
      if (file.size > 15 * 1024 * 1024) return alert("Image 15 MB se chhoti honi chahiye");
      const url = URL.createObjectURL(file);
      const el = await loadImg(url);
      state.images[kind] = { file, url, ext: EXT[file.type], el, w: el.naturalWidth, h: el.naturalHeight };
      img.src = url;
      img.classList.remove("hidden");
      rm.classList.remove("hidden");
      drop.querySelector(".dropText").classList.add("hidden");
      const r = ratio().split(":").map(Number);
      const off = Math.abs(Math.log(el.naturalWidth / el.naturalHeight / (r[0] / r[1])));
      status.textContent = `✓ Ye image lagegi (${el.naturalWidth}×${el.naturalHeight})${off > 0.12 ? ` · ratio ${ratio()} nahi hai, isliye poori image blur background ke upar dikhegi` : ""}`;
      status.className = "status ok";
    }
    renderStepper();
    refreshChecks();
  };
  input.onchange = () => set(input.files[0]);
  rm.onclick = (e) => (e.preventDefault(), set(null));
  drop.addEventListener("dragover", () => drop.classList.add("over"));
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", () => drop.classList.remove("over"));
});
const loadImg = (src) => new Promise((ok, bad) => Object.assign(new Image(), { crossOrigin: "anonymous", onload() { ok(this); }, onerror: bad, src }));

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
let anim;
function drawPreview() {
  cancelAnimationFrame(anim);
  const cv = $("preview");
  const r = ratio();
  const portrait = r === "9:16";
  cv.width = portrait ? 360 : 640;
  cv.height = portrait ? 640 : 360;
  cv.style.maxWidth = portrait ? "360px" : "100%";
  const W = cv.width, H = cv.height;
  const x = cv.getContext("2d");
  const style = seg("style"), pos = seg("position");
  const img = state.images.poster?.el;
  let contrast = null;
  if (img) contrast = measure(img, r, pos);
  $("contrast").textContent = contrast ? `Brightness ${Math.round(contrast.luminance * 100)}% · detail ${Math.round(contrast.detail * 100)}% → scrim ${Math.round(contrast.scrim * 100)}%` : "Poster upload nahi hua: workflow wali image pe bhi isi tarah scrim lagega.";
  const scrim = contrast?.scrim ?? 0.5;
  const [bt, bb] = BAND[pos][r];
  const n = portrait ? 48 : 64;
  const levels = new Array(n).fill(0.2);
  const t0 = performance.now();
  const frame = (now) => {
    const t = (now - t0) / 1000;
    x.fillStyle = "#05060a";
    x.fillRect(0, 0, W, H);
    if (img) {
      const ir = img.naturalWidth / img.naturalHeight, fr = W / H;
      if (Math.abs(Math.log(ir / fr)) < 0.12) {
        const [sw, sh] = ir > fr ? [img.naturalHeight * fr, img.naturalHeight] : [img.naturalWidth, img.naturalWidth / fr];
        x.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, W, H);
      } else {
        x.filter = "blur(14px) brightness(0.5)";
        x.drawImage(img, 0, 0, W, H);
        x.filter = "none";
        const s = Math.min(W / img.naturalWidth, H / img.naturalHeight);
        x.drawImage(img, (W - img.naturalWidth * s) / 2, (H - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
      }
    } else {
      const gr = x.createLinearGradient(0, 0, W, H);
      gr.addColorStop(0, "#3a1d0a");
      gr.addColorStop(1, "#120a1c");
      x.fillStyle = gr;
      x.fillRect(0, 0, W, H);
      x.fillStyle = "rgba(255,200,120,0.25)";
      x.beginPath();
      x.arc(W / 2, H * 0.28, W * 0.3, 0, Math.PI * 2);
      x.fill();
    }
    // scrim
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
    const bw = portrait ? W * 0.76 : W * 0.76;
    const base = H * (pos === "middle" ? 0.5 : portrait ? 0.66 : 0.8);
    const maxBar = H * (portrait ? 0.085 : 0.13);
    for (let i = 0; i < n; i++) levels[i] += ((0.5 + 0.5 * Math.sin(t * (3 + (i % 7)) + i)) * (1 - i / n) * 0.9 + Math.random() * 0.15 - levels[i]) * 0.25;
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
    const fs = portrait ? 22 : 18;
    const cy = H * (pos === "middle" ? (portrait ? 0.555 : 0.59) : portrait ? 0.69 : 0.845) + fs;
    const words = ["जय", "जय", "शनि", "देव"];
    x.font = `800 ${fs}px "Noto Sans Devanagari", system-ui, sans-serif`;
    x.textAlign = "center";
    const text = words.join("  ");
    if (scrim >= 0.7) { const tw = x.measureText(text).width; x.fillStyle = "rgba(0,0,0,0.42)"; x.beginPath(); x.roundRect(W / 2 - tw / 2 - 12, cy - fs * 1.1, tw + 24, fs * 1.6, fs * 0.4); x.fill(); }
    x.lineWidth = Math.max(2, fs / 7);
    x.strokeStyle = "rgba(0,0,0,0.9)";
    x.strokeText(text, W / 2, cy);
    const active = Math.floor(t * 1.5) % words.length;
    let cx = W / 2 - x.measureText(text).width / 2;
    x.textAlign = "left";
    words.forEach((wd, i) => { x.fillStyle = i === active ? "#7cf7ff" : "#fff"; x.fillText(wd, cx, cy); cx += x.measureText(wd + "  ").width; });
    anim = requestAnimationFrame(frame);
  };
  anim = requestAnimationFrame(frame);
}

// ---------- step 4: YouTube details ----------
function makeTitles() {
  const raw = (state.source?.title || "").replace(/#\w+/g, "").replace(/\s*[|｜-]\s*[^|｜-]*$/, (m) => (m.length < 30 ? "" : m)).trim();
  const d = subject();
  const short = ratio() === "9:16" ? " #Shorts" : "";
  const opts = raw ? [`${raw} | Lyrics${short}`, `${raw} 🙏 ${d.hi}${short}`, `${d.en} Bhajan with Lyrics | ${raw}`.slice(0, 100 - short.length) + short] : [];
  $("titles").innerHTML = [`<button data-i="-1" class="${state.titleIdx === -1 ? "on" : ""}">Auto: AI title banayega (source se)</button>`, ...opts.map((o, i) => `<button data-i="${i}">${esc(o.slice(0, 100))}</button>`)].join("");
  $("titles").querySelectorAll("button").forEach((b) =>
    (b.onclick = () => {
      state.titleIdx = Number(b.dataset.i);
      $("titles").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      $("title").value = state.titleIdx < 0 ? "" : opts[state.titleIdx].slice(0, 100);
      refreshChecks();
      renderStepper();
    }),
  );
}
["title", "description", "tags"].forEach((id) => $(id).addEventListener("input", () => (refreshChecks(), renderStepper())));
const tagList = () => $("tags").value.split(",").map((t) => t.trim()).filter(Boolean);
function checks() {
  const title = $("title").value.trim();
  const tagsLen = tagList().join(",").length;
  return [
    [!!state.login, state.login ? `Login: @${state.login}` : "Login karo (upar)"],
    [!!state.source, state.source ? "URL sahi hai" : "Step 1 me URL check karo"],
    [$("rights").checked, $("rights").checked ? "Rights confirm kiye" : "Step 1 me rights wala box tick karo"],
    [title.length <= 100, title ? `Title ${title.length}/100` : "Title: AI banayega"],
    [$("description").value.length <= 5000, `Description: ${$("description").value.length ? `${$("description").value.length}/5000` : "AI banayega"}`],
    [tagsLen <= 500, tagList().length ? `Tags ${tagsLen}/500 characters` : "Tags: AI banayega"],
    ["warn-thumb", state.images.thumbnail ? "Thumbnail: tumhari image" : "Thumbnail: workflow banayega"],
    ["warn-poster", state.images.poster ? "Poster: tumhari image" : "Poster: workflow banayega (Commons painting)"],
  ];
}
function refreshChecks() {
  $("titleCount").textContent = `${$("title").value.length}/100`;
  $("checks").innerHTML = checks().map(([ok, t]) => `<li class="${ok === true ? "" : typeof ok === "string" ? "" : "bad"}">${esc(t)}</li>`).join("");
  $("go").disabled = !checks().every(([ok]) => ok !== false);
}

// ---------- step 5: publish ----------
function refreshPublish() {
  const w = seg("when");
  $("at").classList.toggle("hidden", w !== "schedule");
  $("privacy").querySelectorAll("button").forEach((b) => (b.disabled = w !== "now"));
  $("whenNote").textContent = w === "now" ? "Render hote hi YouTube pe (~15–20 min)." : w === "auto" ? "Agla khali slot: 18:00 IST, ya channel ke last scheduled video ke 24 ghante baad." : "IST time. Us time tak video Private rahega, phir apne aap Public.";
  $("pvThumb").src = state.images.thumbnail?.url || state.source?.thumb || "";
  $("pvPoster").src = state.images.poster?.url || "";
  $("pvPoster").alt = state.images.poster ? "" : "workflow banayega";
  refreshChecks();
}
$("rights").onchange = () => (refreshChecks(), renderStepper());

const STAGES = [
  ["save", "Images + request save"],
  ["run", "Workflow run"],
  ["render", "MP3 → captions → video render"],
  ["upload", "YouTube upload + thumbnail"],
  ["live", "YouTube link"],
];
function timeline(st) {
  $("timeline").classList.remove("hidden");
  $("timeline").innerHTML = STAGES.map(([k, label]) => {
    const [cls, txt] = st[k] || ["", "baaki"];
    return `<li class="${cls}"><span>${label}</span><span>${txt}</span></li>`;
  }).join("");
}

$("go").onclick = async () => {
  const msg = $("goMsg");
  msg.className = "msg";
  $("go").disabled = true;
  const upload = $("upload").checked;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const st = { save: ["run", "chal raha hai…"] };
  timeline(st);
  try {
    if (seg("when") === "schedule" && !$("at").value) throw new Error("Schedule ka time chuno");
    await ensureBranch();
    for (const kind of ["poster", "thumbnail"]) {
      const im = state.images[kind];
      if (im) await putFile(`requests/${id}/${kind}.${im.ext}`, b64(await im.file.arrayBuffer()), `studio ${id}: ${kind}`);
    }
    const title = $("title").value.trim();
    const req = {
      url: state.source.url,
      ratio: seg("ratio"),
      ...(title ? { title } : {}),
      ...($("description").value.trim() ? { description: $("description").value.trim() } : {}),
      ...(tagList().length ? { tags: tagList() } : {}),
      spectrumStyle: seg("style"),
      spectrumPosition: seg("position"),
      captions: seg("kind") === "lyrics",
      privacy: seg("privacy"),
      owner: seg("owner"),
      by: state.login,
    };
    await putFile(`requests/${id}/request.json`, b64text(JSON.stringify(req, null, 2) + "\n"), `studio ${id}: request`);
    st.save = ["done", "✓"];
    const when = seg("when");
    const schedule = when === "auto" ? "auto" : when === "schedule" ? $("at").value.replace("T", " ") : "";
    const since = new Date(Date.now() - 60_000).toISOString();
    await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref: "main", inputs: { url: state.source.url, channel: $("channel").value, upload: String(upload), schedule, ratio: seg("ratio"), studio: id } }),
    });
    st.run = ["run", "start ho raha hai…"];
    timeline(st);
    store.set("last", JSON.stringify({ id, since, upload }));
    track(id, since, upload, st);
  } catch (e) {
    st.save = ["fail", e.message];
    timeline(st);
    msg.className = "msg bad";
    msg.textContent = `Ruk gaya: ${e.message}`;
    $("go").disabled = false;
  }
};

async function track(id, since, upload, st = {}) {
  st.save ??= ["done", "✓"];
  let runUrl = "";
  for (;;) {
    try {
      if (!runUrl) {
        const runs = await gh(`/repos/${OWNER}/${REPO}/actions/workflows/repurpose.yml/runs?event=workflow_dispatch&created=>=${since}&per_page=30`);
        const run = runs.workflow_runs.find((r) => r.display_title.includes(`studio:${id}`));
        if (run) runUrl = run.html_url;
      }
      if (runUrl) st.run = ["run", `<a href="${runUrl}" target="_blank" rel="noopener">run dekho</a>`];
      const res = await getResult(id);
      if (res?.status === "running") st.render = ["run", "chal raha hai (~10–20 min)"];
      if (res && res.status !== "running") {
        const j = res.jobs?.[0] || {};
        st.run = ["done", `<a href="${res.run}" target="_blank" rel="noopener">✓ run</a>`];
        if (res.status === "failed" || j.state === "failed") {
          st.render = ["fail", esc(j.error || "fail hua, run ka log dekho")];
        } else {
          st.render = ["done", "✓"];
          if (!upload) {
            st.upload = ["", "upload band tha"];
            st.live = ["done", `<a href="${res.run}" target="_blank" rel="noopener">Artifacts → spectrum-renders</a> (video, poster, thumbnail)`];
          } else if (res.status === "deferred") {
            st.upload = ["fail", `YouTube quota khatam: ${esc(j.deferredUntil || "")} (UTC) ke baad run ko Re-run karo`];
          } else {
            st.upload = ["done", j.thumbnailSet ? "✓ video + thumbnail" : "✓ video"];
            st.live = ["done", j.youtubeUrl ? `<a href="${j.youtubeUrl}" target="_blank" rel="noopener">${j.youtubeUrl}</a>${j.publishAt ? ` · schedule ${new Date(j.publishAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST` : ""}` : "—"];
          }
        }
        timeline(st);
        $("timeline").querySelectorAll("li span:last-child").forEach((s, i) => (s.innerHTML = (st[STAGES[i][0]] || ["", "—"])[1]));
        $("go").disabled = false;
        store.set("last", null);
        return;
      }
      timeline(st);
      $("timeline").querySelectorAll("li span:last-child").forEach((s, i) => (s.innerHTML = (st[STAGES[i][0]] || ["", "baaki"])[1]));
    } catch (e) {
      $("goMsg").textContent = `Status check: ${e.message} (dobara try karega)`;
    }
    await new Promise((r) => setTimeout(r, 15_000));
  }
}

// ---------- boot ----------
loadChannels();
login();
updatePrompts();
makeTitles();
go(1);
const last = store.get("last");
if (last && state.token) {
  const l = JSON.parse(last);
  go(5);
  track(l.id, l.since, l.upload);
}
