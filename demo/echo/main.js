// Écho: the page around the engine. The title (the maze wanders by itself
// behind it), the descents and their HUD, input (touch, mouse, keyboard,
// gamepad, a real clap into the microphone), the gifts between depths, the
// journal, saving, and the bridge from the engine's events and creatures to
// the binaural sound.

import { loadEngine, EV, HUD, PERK, BTN } from "./engine.js";
import { Renderer } from "./render.js";
import { theme, PERKS, PAGES, CREATURES, STEP_SOUND } from "./data.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const params = new URLSearchParams(location.search);
const LEVELS = 5; // the depths of a descent; after the fifth, it goes on if you want

// ---------------------------------------------------------------- saving

const SAVE_KEY = "echo.v1";
const DEFAULTS = {
  record: 0, descents: 0, seals: 0, pages: [], bottom: 0, jour: { date: "", best: 0 },
  musique: 70, effets: 90, sensi: 100, inverse: "non", micro: "non", qualite: "auto", tips: 0,
};
const save = (() => {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SAVE_KEY) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
})();
function store() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {}
}

// ---------------------------------------------------------------- audio (optional)

const silence = { unlock: async () => {}, setVolumes() {}, music() {}, intensity() {}, heartbeat() {}, breath() {}, room() {}, sfx() {}, voice() {}, stopVoice() {}, stop() {}, suspend() {}, resume() {} };
let audio = silence;
function unlockAudio() {
  audio.unlock().then(() => audio.setVolumes({ music: save.musique / 100, sfx: save.effets / 100 })).catch(() => {});
}
for (const type of ["pointerup", "touchend", "click", "keydown"]) window.addEventListener(type, unlockAudio, { passive: true });
const ui = (name) => audio.sfx(name);

// ---------------------------------------------------------------- state

let engine, renderer;
let mode = "boot"; // titre, jeu, atouts, mort, fin, carnet
let paused = false;
let run = null;
let level = null;
const input = { stick: null, look: null, keys: new Set(), pressed: 0, dyaw: 0, dpitch: 0, pad: false, padPrev: [], locked: false, unlockT: 0 };

function show(...ids) {
  for (const s of $$(".ecran")) if (s.id !== "chargement") s.classList.toggle("ouvert", ids.includes(s.id));
}

function announce(l1, l2, l3 = "", cls = "") {
  const d = document.createElement("div");
  d.className = `annonce ${cls}`;
  d.innerHTML = `<div class="l1"></div><div class="l2"></div><div class="l3"></div>`;
  d.querySelector(".l1").textContent = l1;
  d.querySelector(".l2").textContent = l2;
  d.querySelector(".l3").textContent = l3;
  const box = $("#annonces");
  for (const old of box.querySelectorAll(`.annonce${cls.includes("conseil") ? ".conseil" : ":not(.conseil)"}`)) old.remove();
  box.appendChild(d);
  d.addEventListener("animationend", () => d.remove());
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function mulberry(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const fmtTime = (s) => `${Math.floor(s / 60)} min ${String(Math.floor(s % 60)).padStart(2, "0")} s`;
const depths = (n) => `${n} profondeur${n > 1 ? "s" : ""}`;

function vibrate(ms) {
  try {
    navigator.vibrate?.(ms);
  } catch {}
}

// ---------------------------------------------------------------- the title

function attract() {
  const seed = Math.floor(Math.random() * 2 ** 32);
  engine.init(seed, Math.floor(Math.random() * 4), [], true);
  renderer.clear();
  renderer.grab = 0;
}

function toTitle() {
  mode = "titre";
  paused = false;
  run = null;
  level = null;
  releaseLock();
  stopVoices();
  attract();
  fade.to = 1;
  show("titre");
  $(".val-record").textContent = save.record ? `record · ${depths(save.record)}` : "";
  $(".val-jour").textContent = save.jour.date === today() && save.jour.best ? `aujourd'hui · ${depths(save.jour.best)}` : today().split("-").reverse().join("/");
  $(".val-carnet").textContent = `${save.pages.length}/${PAGES.length}`;
  audio.intensity(0);
  audio.heartbeat(0);
  audio.breath(0);
  audio.room(14, 0.4);
  audio.music("titre", { seed: 3 });
}

// ---------------------------------------------------------------- a descent

function startRun(daily = false) {
  const seed = daily ? hashStr(`echo:${today()}`) : params.has("seed") ? Number(params.get("seed")) >>> 0 : Math.floor(Math.random() * 2 ** 32);
  const perks = new Array(16).fill(1);
  perks[PERK.startStones] = 0;
  run = { seed, daily, depth: 0, perks, taken: [], stones: 3, time: 0, seals: 0, pages: 0, endless: false };
  save.descents++;
  store();
  startLevel();
}

function startLevel() {
  const d = run.depth;
  run.perks[PERK.startStones] = Math.max(2, run.stones);
  engine.init(run.seed * 64 + d, d, run.perks, false);
  engine.budget(quality.budget);
  renderer.clear();
  renderer.grab = 0;
  level = { t: 0, end: 0, need: -1, seals: 0, open: false, killer: -1, tips: save.tips < 2 && d === 0, tip: 0 };
  mode = "jeu";
  paused = false;
  fade.v = 0;
  fade.to = 1;
  show("hud");
  const th = theme(d);
  $(".val-prof").textContent = `Profondeur ${d + 1}${run.daily ? " · du jour" : ""}`;
  $(".val-lieu").textContent = th.name;
  setTimeout(() => announce(`Profondeur ${d + 1}`, th.name, th.text), 400);
  audio.music("niveau", { theme: Math.min(d, 4), seed: (run.seed + d) & 0xffff });
  if (mouseMode()) requestLock();
}

// Between depths: three gifts, the same for everyone on the daily descent.
function toPerks() {
  mode = "atouts";
  releaseLock();
  stopVoices();
  const rnd = mulberry(run.seed + run.depth * 7919);
  const pool = PERKS.map((_, i) => i);
  const offer = [];
  while (offer.length < 3 && pool.length) offer.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  $(".val-atouts-sur").textContent = `Profondeur ${run.depth} franchie · ${theme(run.depth - 1).name}`;
  $(".val-atouts-citation").textContent = theme(run.depth).text;
  const box = $("#atouts .atouts");
  box.innerHTML = "";
  for (const i of offer) {
    const p = PERKS[i];
    const b = document.createElement("button");
    b.className = "atout";
    b.style.setProperty("--c", p.c);
    const n = run.taken.filter((t) => t === i).length;
    b.innerHTML = `${glyph(p.g, p.c)}<div><div class="nom"></div><div class="desc"></div>${n ? `<div class="deja">déjà pris ×${n}</div>` : ""}</div>`;
    b.querySelector(".nom").textContent = p.name;
    b.querySelector(".desc").textContent = p.text;
    b.addEventListener("click", () => {
      p.apply(run.perks, run);
      run.taken.push(i);
      audio.sfx("atout");
      if (run.depth === LEVELS && !run.endless) toEnd();
      else startLevel();
    });
    box.appendChild(b);
  }
  const list = $("#atouts .pris-liste");
  list.innerHTML = "";
  for (const i of run.taken) {
    const s = document.createElement("span");
    s.textContent = PERKS[i].name;
    list.appendChild(s);
  }
  show("atouts");
}

function toEnd() {
  mode = "fin";
  save.bottom++;
  store();
  const lines = $(".val-fin-lignes");
  lines.innerHTML = "";
  line(lines, "Temps", fmtTime(run.time));
  line(lines, "Sceaux brisés", run.seals);
  line(lines, "Pages trouvées", run.pages);
  show("fin");
  audio.music("carnet", { seed: 5 });
}

function line(box, label, value, record = false) {
  const d = document.createElement("div");
  d.className = `l${record ? " record" : ""}`;
  d.innerHTML = "<span></span><b></b>";
  d.children[0].textContent = label;
  d.children[1].textContent = value;
  box.appendChild(d);
}

function toDeath() {
  mode = "mort";
  releaseLock();
  stopVoices();
  const isRecord = run.depth > 0 && run.depth >= save.record;
  const th = theme(run.depth);
  $(".val-mort-sur").textContent = `Profondeur ${run.depth + 1} · ${th.name}`;
  $(".val-mort-qui").textContent = level.killer >= 0 ? CREATURES[level.killer].who : "";
  const lines = $(".val-mort-lignes");
  lines.innerHTML = "";
  line(lines, "Profondeurs franchies", run.depth, isRecord);
  line(lines, "Sceaux brisés", run.seals);
  line(lines, "Pages trouvées", run.pages);
  line(lines, "Temps", fmtTime(run.time));
  show("mort");
}

// The end of a descent (death, giving up, coming back up): records.
function finishRun() {
  if (!run) return;
  save.record = Math.max(save.record, run.depth);
  if (run.daily) {
    if (save.jour.date !== today()) save.jour = { date: today(), best: 0 };
    save.jour.best = Math.max(save.jour.best, run.depth);
  }
  store();
}

// ---------------------------------------------------------------- the journal

function openJournal() {
  mode = "carnet";
  const r = $(".val-records");
  r.innerHTML = "";
  for (const [v, label] of [[save.record, "record"], [save.descents, "descentes"], [save.seals, "sceaux"]]) {
    const d = document.createElement("div");
    d.innerHTML = "<b></b><span></span>";
    d.children[0].textContent = v;
    d.children[1].textContent = label;
    r.appendChild(d);
  }
  $(".val-carnet-compte").textContent = `${save.pages.length} pages sur ${PAGES.length}`;
  $("#carnet .progression i").style.width = `${(100 * save.pages.length) / PAGES.length}%`;
  const box = $("#carnet .pages");
  box.innerHTML = "";
  PAGES.forEach((text, i) => {
    const found = save.pages.includes(i);
    const d = document.createElement("div");
    d.className = `p${found ? "" : " cache"}`;
    d.innerHTML = `<div class="n">${i + 1}</div><div class="t"></div>`;
    d.querySelector(".t").textContent = found ? text : "· · ·";
    box.appendChild(d);
  });
  show("carnet");
  audio.music("carnet", { seed: 2 });
}

let pageTimer = 0;
function foundPage() {
  let i = PAGES.findIndex((_, k) => !save.pages.includes(k));
  if (i < 0) i = Math.floor(Math.random() * PAGES.length);
  else {
    save.pages.push(i);
    store();
  }
  run.pages++;
  $(".val-feuillet-n").textContent = `Page ${i + 1} sur ${PAGES.length}`;
  $(".val-feuillet").textContent = PAGES[i];
  $("#feuillet").classList.add("vu");
  clearTimeout(pageTimer);
  pageTimer = setTimeout(() => $("#feuillet").classList.remove("vu"), 9000);
}

// ---------------------------------------------------------------- glyphs

const GLYPHS = {
  pas: '<ellipse cx="14" cy="26" rx="4" ry="6"/><ellipse cx="27" cy="16" rx="4" ry="6"/><path d="M10 36h8M23 27h8" opacity=".5"/>',
  onde: '<circle cx="21" cy="21" r="3"/><circle cx="21" cy="21" r="9" opacity=".7"/><circle cx="21" cy="21" r="15" opacity=".4"/>',
  pierre: '<path d="M11 27c-2-4 0-9 5-11s11-1 12 4-1 9-7 10-8 0-10-3z"/><path d="M26 9l3-3M30 13l4-1M22 8l0-4" opacity=".6"/>',
  oreille: '<path d="M15 30c-3-3-4-8-2-12s7-6 11-4 5 7 3 10-4 3-4 6-3 5-6 3"/><path d="M33 14a12 12 0 0 1 0 14M37 10a18 18 0 0 1 0 22" opacity=".6"/>',
  coeur: '<path d="M21 33s-11-6-11-14a6 6 0 0 1 11-3 6 6 0 0 1 11 3c0 8-11 14-11 14z"/><path d="M6 21h6l2-4 3 8 2-4h3" opacity=".6"/>',
  vent: '<path d="M6 15h20a4 4 0 1 0-4-4M6 22h26a4 4 0 1 1-4 4M6 29h14" />',
  mains: '<path d="M16 32l-5-12a2 2 0 0 1 4-2l3 6V9a2 2 0 0 1 4 0v12"/><path d="M26 32l5-12a2 2 0 0 0-4-2l-3 6" opacity=".7"/><path d="M8 8l3 3M34 8l-3 3M21 3v4" opacity=".5"/>',
  souffle: '<path d="M21 21m-2 0a2 2 0 1 0 4 0a5 5 0 1 0-10 0a8 8 0 1 0 16 0a11 11 0 1 0-22 0"/>',
  cloche: '<path d="M13 28V19a8 8 0 0 1 16 0v9l3 3H10z"/><path d="M18 34a3 3 0 0 0 6 0"/><path d="M5 18a16 16 0 0 1 4-8M37 18a16 16 0 0 0-4-8" opacity=".5"/>',
  impact: '<circle cx="21" cy="24" r="4"/><path d="M21 14v-6M13 18l-4-4M29 18l4-4M11 26H5M31 26h6" opacity=".7"/><path d="M8 34h26" opacity=".4"/>',
  jambes: '<path d="M9 12l8 9-8 9M19 12l8 9-8 9M29 12l8 9-8 9" />',
  memoire: '<path d="M13 7h16M13 35h16M15 7c0 8 12 8 12 14s-12 6-12 14M27 7c0 8-12 8-12 14s12 6 12 14"/>',
};
function glyph(name, color) {
  return `<svg viewBox="0 0 42 42" fill="none" stroke="${color}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[name] || GLYPHS.onde}</svg>`;
}

// ---------------------------------------------------------------- events → sound and screens

const TIPS_TOUCH = [
  [2.5, "Touchez <b>Claquer</b> : l'écho dessine le décor autour de vous."],
  [11, "Glissez à peine à gauche pour marcher sans bruit. Ils entendent les pas qui courent."],
  [21, "Trouvez les sceaux dorés : ils ouvrent la porte. Suivez le carillon vert."],
  [33, "Une pierre lancée au loin les attire ailleurs."],
];
const TIPS_MOUSE = [
  [2.5, "<b>Espace</b> : claquez des mains, l'écho dessine le décor."],
  [11, "<b>C</b> pour marcher sans bruit. <b>Maj</b> pour courir : ils entendent les pas qui courent."],
  [21, "Trouvez les sceaux dorés : ils ouvrent la porte. Suivez le carillon vert."],
  [33, "<b>Clic</b> : une pierre lancée au loin les attire ailleurs."],
];
function tips() {
  if (!level.tips) return;
  const list = mouseMode() ? TIPS_MOUSE : TIPS_TOUCH;
  const next = list[level.tip];
  if (next && level.t >= next[0]) {
    level.tip++;
    announce("", "", "", "conseil");
    const l3 = $("#annonces .conseil:last-child .l3");
    if (l3) l3.innerHTML = next[1];
    if (level.tip >= list.length) {
      save.tips++;
      store();
    }
  }
}

// Where a point of the world is, for the ears: azimuth (+ = right), elevation, distance.
function place(x, y, z, h) {
  const dx = x - h[HUD.x];
  const dy = y - h[HUD.eye];
  const dz = z - h[HUD.z];
  const yaw = h[HUD.yaw];
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  const f = dx * s + dz * c;
  const r = dx * c - dz * s;
  return { az: Math.atan2(r, f), el: Math.atan2(dy, Math.hypot(f, r)) + h[HUD.pitch] * 0.6, dist: Math.max(0.3, engine.hearDist(x, y, z)) };
}
const near = (extra = {}) => ({ az: 0, el: -0.3, dist: 0.6, ...extra });

function onEvents(ev, h) {
  for (let i = 0; i < ev.length; i += 6) {
    const [k, x, y, z, a, b] = ev.subarray(i, i + 6);
    switch (k) {
      case EV.STEP:
        // b: 0.2 creeping, 0.5 walking, 1 running (more in water): the synth is set for 0.5 walking, 1.2 running.
        audio.sfx(STEP_SOUND[a] || "pas_pierre", { az: 0, el: -1.1, dist: 1.3, gain: clamp(b <= 0.5 ? 0.25 + (b - 0.2) * 0.83 : 0.5 + (b - 0.5) * 1.4, 0.15, 1.4), pitch: 0.94 + Math.random() * 0.12 });
        break;
      case EV.THROW:
        audio.sfx("pierre_lancer", near());
        break;
      case EV.IMPACT:
        audio.sfx(a === 1 ? "pierre_eau" : "pierre_impact", { ...place(x, y, z, h), gain: 0.5 + 0.5 * b, pitch: a === 2 ? 1.3 : a === 3 ? 0.8 : 0.9 + Math.random() * 0.2 });
        break;
      case EV.CLAP:
        audio.sfx("clap", near({ el: -0.3, dist: 0.6 }));
        $("#b-clap").animate([{ boxShadow: "0 0 40px rgba(191,227,255,0.8)" }, { boxShadow: "0 0 0 rgba(191,227,255,0)" }], 500);
        break;
      case EV.PEBBLE:
        audio.sfx("ramasse", near({ el: -1 }));
        break;
      case EV.SEAL:
        run.seals++;
        save.seals++;
        audio.sfx("sceau", place(x, y, z, h));
        if (a < b) announce("Sceau", `${a} / ${b}`, "", "or court");
        vibrate(30);
        break;
      case EV.EXIT_OPEN:
        audio.sfx("porte", place(x, y, z, h));
        announce("Tous les sceaux", "La porte s'ouvre", "Suivez le carillon.", "vert");
        break;
      case EV.EXIT_LOCKED:
        ui("retour");
        announce("", a > 1 ? `Il manque ${a} sceaux` : "Il manque un sceau", "", "court");
        break;
      case EV.LEVEL_DONE:
        audio.music("sortie", { theme: Math.min(run.depth, 4), seed: 7 });
        break;
      case EV.CLICK:
        audio.sfx("clic", { ...place(x, y, z, h), gain: 0.85, pitch: CREATURES[b]?.pitch ?? 1 });
        break;
      case EV.GROWL:
        audio.sfx("grognement", { ...place(x, y, z, h), gain: b === 2 ? 1.2 : 0.9, pitch: CREATURES[b]?.pitch ?? 1 });
        break;
      case EV.SCREAM:
        audio.sfx("cri", { ...place(x, y, z, h), gain: 1.2 });
        vibrate(80);
        break;
      case EV.CSTEP:
        audio.sfx("pas_creature", { ...place(x, y, z, h), gain: b === 2 ? 1.1 : 0.55, pitch: b === 2 ? 0.65 : 1 + Math.random() * 0.1 });
        break;
      case EV.GRAB:
        level.killer = b;
        audio.sfx("saisie", { ...place(x, y, z, h), dist: 0.35, gain: 1.4 });
        $("#flash").animate([{ opacity: 0.9, background: "#fff" }, { opacity: 0.6, background: "#ff2010", offset: 0.15 }, { opacity: 0, background: "#300" }], { duration: 900, easing: "ease-out" });
        vibrate([60, 40, 120]);
        setTimeout(() => level && mode === "jeu" && audio.music("mort", { seed: 1 }), 350);
        break;
      case EV.SURVIVE:
        audio.sfx("survie", near());
        $("#flash").animate([{ opacity: 0.5, background: "#ff4030" }, { opacity: 0 }], 700);
        announce("", "Second souffle", "Vous leur avez échappé. Une fois.", "sang court");
        vibrate(60);
        break;
      case EV.DRIP:
        audio.sfx("goutte", { ...place(x, y, z, h), gain: 0.6, pitch: 0.85 + Math.random() * 0.4 });
        break;
      case EV.DEBRIS:
        audio.sfx("gravats", { ...place(x, y, z, h), gain: 0.8 });
        break;
      case EV.CHIME:
        audio.sfx("carillon", { ...place(x, y, z, h), gain: (a ? 1 : 0.6) * Math.min(1.6, run.perks[PERK.chime]) });
        break;
      case EV.SENSE:
        // It felt the air move, right there: freeze, or slip away.
        audio.sfx("grognement", { ...place(x, y, z, h), gain: 0.6, pitch: 0.8 * (CREATURES[b]?.pitch ?? 1) });
        vibrate(40);
        break;
      case EV.GLINT:
        // A seal nearby hums: find it by ear.
        audio.sfx("sceau", { ...place(x, y, z, h), gain: 0.22, pitch: 1.9 });
        break;
      case EV.PAGE:
        audio.sfx("souvenir", place(x, y, z, h));
        foundPage();
        break;
    }
  }
}

// The blind ones breathe and run: positional loops that follow them.
const voices = new Set();
function creatureVoices(h) {
  const c = engine.creatures();
  for (let i = 0; i < c.length / 6; i++) {
    const [x, y, z, kind, state, breath] = c.subarray(i * 6, i * 6 + 6);
    const p = place(x, y, z, h);
    const pitch = CREATURES[kind]?.pitch ?? 1;
    const hunting = state === 3;
    // The silent one only breathes when it is right behind you.
    const g = kind === 3 ? clamp(1 - p.dist / 4, 0, 1) * 0.7 : breath * (hunting ? 1 : 0.55);
    if (p.dist < 30 && g > 0.01) {
      audio.voice(100 + i, "souffle", { ...p, gain: g, pitch });
      voices.add(100 + i);
    } else if (voices.delete(100 + i)) audio.stopVoice(100 + i);
    if (hunting && kind !== 3 && p.dist < 35) {
      audio.voice(200 + i, "course_creature", { ...p, gain: kind === 2 ? 1 : 0.8, pitch });
      voices.add(200 + i);
    } else if (voices.delete(200 + i)) audio.stopVoice(200 + i);
  }
}
function stopVoices() {
  for (const id of voices) audio.stopVoice(id);
  voices.clear();
}

// ---------------------------------------------------------------- pause and menus

let settingsBack = "titre";
function setPause(on) {
  if (mode !== "jeu" || on === paused) return;
  paused = on;
  if (on) {
    releaseLock();
    $(".val-pause-info").textContent = `Profondeur ${run.depth + 1} · ${theme(run.depth).name}`;
    show("hud", "menu-pause");
    audio.suspend();
  } else {
    show("hud");
    audio.resume();
    if (mouseMode()) requestLock();
  }
}

function openSettings(back) {
  settingsBack = back;
  for (const r of $$("[data-reglage]")) {
    const k = r.dataset.reglage;
    if (r.tagName === "INPUT") r.value = save[k];
    else for (const b of r.querySelectorAll("button")) b.classList.toggle("actif", b.dataset.v === save[k]);
  }
  labels();
  show(...(back === "pause" ? ["hud", "reglages"] : ["reglages"]));
}
function labels() {
  $(".val-musique").textContent = `${save.musique} %`;
  $(".val-effets").textContent = `${save.effets} %`;
  $(".val-sensi").textContent = `${save.sensi} %`;
}
for (const r of $$("input[data-reglage]")) {
  r.addEventListener("input", () => {
    save[r.dataset.reglage] = Number(r.value);
    labels();
    audio.setVolumes({ music: save.musique / 100, sfx: save.effets / 100 });
    store();
  });
}
for (const r of $$(".choixs[data-reglage]")) {
  for (const b of r.querySelectorAll("button")) {
    b.addEventListener("click", () => {
      const k = r.dataset.reglage;
      save[k] = b.dataset.v;
      for (const o of r.querySelectorAll("button")) o.classList.toggle("actif", o === b);
      if (k === "qualite") {
        quality.scale = maxScale();
        quality.budget = baseBudget();
        resize();
      }
      if (k === "micro") (save.micro === "oui" ? micStart() : micStop());
      store();
    });
  }
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-action]");
  if (!b) return;
  const a = b.dataset.action;
  ui(a === "titre" || a === "fermer-reglages" ? "retour" : "valider");
  switch (a) {
    case "descendre":
      startRun(false);
      break;
    case "jour":
      startRun(true);
      break;
    case "carnet":
      openJournal();
      break;
    case "reglages":
      openSettings(mode === "jeu" ? "pause" : "titre");
      break;
    case "fermer-reglages":
      if (settingsBack === "pause") show("hud", "menu-pause");
      else toTitle();
      break;
    case "reprendre":
      setPause(false);
      break;
    case "abandonner":
      paused = false;
      audio.resume();
      finishRun();
      toTitle();
      break;
    case "redescendre":
      startRun(run?.daily);
      break;
    case "titre":
      toTitle();
      break;
    case "continuer":
      run.endless = true;
      startLevel();
      break;
    case "remonter":
      finishRun();
      toTitle();
      break;
  }
});
document.addEventListener("pointerover", (e) => {
  if (e.pointerType === "mouse" && e.target.closest?.(".bouton, .atout")) ui("survol");
});
$("#pause").addEventListener("click", (e) => {
  e.stopPropagation();
  setPause(true);
});

// ---------------------------------------------------------------- input

const playing = () => mode === "jeu" && !paused && level && level.end === 0;
let mouseSeen = false;
const mouseMode = () => mouseSeen && !("ontouchstart" in window && !matchMedia("(pointer: fine)").matches);
function setMouse(on) {
  if (mouseSeen === on) return;
  mouseSeen = on;
  document.body.classList.toggle("souris", on);
}
function requestLock() {
  if (params.has("test")) return;
  const c = $("#scene");
  if (document.pointerLockElement === c || !c.requestPointerLock) return;
  try {
    const p = c.requestPointerLock({ unadjustedMovement: true });
    if (p?.catch) p.catch(() => c.requestPointerLock()?.catch?.(() => {}));
  } catch {}
}
function releaseLock() {
  if (document.pointerLockElement) document.exitPointerLock();
}
document.addEventListener("pointerlockchange", () => {
  input.locked = document.pointerLockElement === $("#scene");
  if (!input.locked) input.unlockT = performance.now();
  document.body.classList.toggle("verrou", input.locked);
  if (!input.locked && playing()) setPause(true);
});

function press(bit) {
  if (playing()) input.pressed |= bit;
}
for (const [id, bit] of [["#b-clap", BTN.CLAP], ["#b-pierre", BTN.THROW]]) {
  $(id).addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    e.preventDefault();
    press(bit);
  });
}

const sens = () => save.sensi / 100;
const vflip = () => (save.inverse === "oui" ? -1 : 1);

window.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse") setMouse(true);
  else if (e.pointerType === "touch") setMouse(false);
  if (mode !== "jeu" || paused || e.target.closest(".panneau, button")) return;
  if (e.pointerType === "mouse") {
    if (!input.locked) {
      requestLock();
      return;
    }
    if (e.button === 0) press(BTN.THROW);
    if (e.button === 2) press(BTN.CLAP);
    return;
  }
  if (e.clientX < window.innerWidth * 0.45 && !input.stick) {
    input.stick = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
    const s = $("#stick");
    s.style.left = `${e.clientX}px`;
    s.style.top = `${e.clientY}px`;
    s.classList.add("vu");
  } else if (!input.look) {
    input.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
    const r = $("#regard");
    r.style.left = `${e.clientX}px`;
    r.style.top = `${e.clientY}px`;
    r.classList.add("vu");
  }
});
window.addEventListener("pointermove", (e) => {
  if (e.pointerType === "mouse") {
    if (input.locked && playing()) {
      input.dyaw += e.movementX * 0.0024 * sens();
      input.dpitch += e.movementY * 0.0024 * sens() * vflip();
    }
    return;
  }
  if (input.stick && e.pointerId === input.stick.id) {
    input.stick.x = e.clientX;
    input.stick.y = e.clientY;
  } else if (input.look && e.pointerId === input.look.id) {
    input.dyaw += (e.clientX - input.look.x) * 0.0062 * sens();
    input.dpitch += (e.clientY - input.look.y) * 0.0062 * sens() * vflip();
    input.look.x = e.clientX;
    input.look.y = e.clientY;
    const r = $("#regard");
    r.style.left = `${e.clientX}px`;
    r.style.top = `${e.clientY}px`;
  }
});
const lift = (e) => {
  if (input.stick && e.pointerId === input.stick.id) {
    input.stick = null;
    $("#stick").classList.remove("vu");
  }
  if (input.look && e.pointerId === input.look.id) {
    input.look = null;
    $("#regard").classList.remove("vu");
  }
};
window.addEventListener("pointerup", lift);
window.addEventListener("pointercancel", lift);
document.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("gesturestart", (e) => e.preventDefault());

const MOVE = { KeyW: [0, 1], KeyS: [0, -1], KeyA: [-1, 0], KeyD: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  if (mode === "jeu" && e.code === "Escape") {
    // Losing the pointer lock already pauses; without it, Escape toggles.
    if (!input.locked && performance.now() - input.unlockT > 400) setPause(!paused);
    return;
  }
  if (!playing()) return;
  input.keys.add(e.code);
  if (e.code === "Space") {
    press(BTN.CLAP);
    e.preventDefault();
  }
  if (e.code === "KeyF" || e.code === "KeyE") press(BTN.THROW);
  if (MOVE[e.code] || e.code === "Space") setMouse(true);
});
window.addEventListener("keyup", (e) => input.keys.delete(e.code));
window.addEventListener("blur", () => input.keys.clear());

// Gamepad: left stick to walk, right stick to look, A clap, B or right trigger throw.
function readPad(dt) {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const p = [...pads].find((g) => g && g.connected);
  if (!p) return null;
  const btn = (i) => !!p.buttons[i]?.pressed;
  const edge = (i) => btn(i) && !input.padPrev[i];
  const dz = (v) => (Math.abs(v) < 0.14 ? 0 : v);
  let mx = dz(p.axes[0] || 0);
  let mz = -dz(p.axes[1] || 0);
  const lx = dz(p.axes[2] || 0);
  const ly = dz(p.axes[3] || 0);
  if (mx || mz || lx || ly || p.buttons.some((b) => b.pressed)) input.pad = true;
  if (edge(9) && mode === "jeu") setPause(!paused);
  if (playing()) {
    if (edge(0)) press(BTN.CLAP);
    if (edge(1) || edge(7) || edge(2)) press(BTN.THROW);
    input.dyaw += lx * Math.abs(lx) * 3.0 * dt * sens();
    input.dpitch += ly * Math.abs(ly) * 2.2 * dt * sens() * vflip();
  }
  let held = 0;
  if (btn(6)) held |= BTN.SNEAK;
  if (btn(4) || btn(10)) held |= BTN.RUN;
  input.padPrev = p.buttons.map((b) => b.pressed);
  return { mx, mz, held };
}

function sendInput(dt) {
  let mx = 0;
  let mz = 0;
  let held = 0;
  if (input.stick) {
    const R = 58;
    const s = input.stick;
    let dx = (s.x - s.x0) / R;
    let dy = (s.y - s.y0) / R;
    const m = Math.hypot(dx, dy);
    if (m > 1) {
      dx /= m;
      dy /= m;
    }
    mx = dx;
    mz = -dy;
    const k = Math.min(1, m);
    const el = $("#stick");
    el.querySelector("i").style.transform = `translate(${dx * R * 0.8}px, ${dy * R * 0.8}px)`;
    el.classList.toggle("course", k > 0.93);
    const label = k < 0.08 ? "" : k < 0.45 ? "discret" : k > 0.93 ? "course" : "marche";
    if (el.dataset.l !== label) el.querySelector("span").textContent = el.dataset.l = label;
  }
  let kx = 0;
  let kz = 0;
  for (const k of input.keys) {
    const v = MOVE[k];
    if (v) {
      kx += v[0];
      kz += v[1];
    }
  }
  if (kx || kz) {
    const l = Math.hypot(kx, kz);
    // Keys walk; Shift runs, C (or Ctrl) creeps.
    mx = (kx / l) * 0.75;
    mz = (kz / l) * 0.75;
  }
  if (input.keys.has("ShiftLeft") || input.keys.has("ShiftRight")) held |= BTN.RUN;
  if (input.keys.has("KeyC") || input.keys.has("ControlLeft") || input.keys.has("ControlRight")) held |= BTN.SNEAK;
  const pad = readPad(dt);
  if (pad && (pad.mx || pad.mz)) {
    mx = pad.mx;
    mz = pad.mz;
  }
  if (pad) held |= pad.held;
  if (micPoll(dt)) press(BTN.CLAP);
  if (!playing()) {
    mx = mz = 0;
    input.pressed = 0;
    input.dyaw = input.dpitch = 0;
  }
  engine.input(mx, mz, input.dyaw, input.dpitch, input.pressed, held);
  input.pressed = 0;
  input.dyaw = 0;
  input.dpitch = 0;
}

// ---------------------------------------------------------------- the microphone (a real clap)

const mic = { an: null, buf: null, ctx: null, stream: null, avg: 0.02, cd: 0 };
async function micStart() {
  try {
    if (mic.an) return;
    mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    try {
      if (navigator.audioSession) navigator.audioSession.type = "play-and-record";
    } catch {}
    mic.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = mic.ctx.createMediaStreamSource(mic.stream);
    mic.an = mic.ctx.createAnalyser();
    mic.an.fftSize = 1024;
    mic.buf = new Float32Array(mic.an.fftSize);
    src.connect(mic.an);
    if (mic.ctx.state !== "running") await mic.ctx.resume();
  } catch (err) {
    console.warn(err);
    micStop();
    save.micro = "non";
    store();
    for (const b of $$('[data-reglage="micro"] button')) b.classList.toggle("actif", b.dataset.v === "non");
    announce("", "", "Le micro n'est pas disponible ici.", "conseil");
  }
}
function micStop() {
  mic.stream?.getTracks().forEach((t) => t.stop());
  mic.ctx?.close?.().catch(() => {});
  mic.an = mic.ctx = mic.stream = null;
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}
}
// A clap: a sudden, sharp peak far above the room's usual level.
function micPoll(dt) {
  if (!mic.an) return false;
  mic.an.getFloatTimeDomainData(mic.buf);
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < mic.buf.length; i++) {
    const v = mic.buf[i];
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / mic.buf.length);
  mic.cd -= dt;
  const clap = mic.cd <= 0 && peak > 0.28 && peak > mic.avg * 9 && peak / Math.max(rms, 1e-4) > 3.2;
  if (clap) mic.cd = 0.5;
  else mic.avg = mic.avg * 0.96 + Math.max(peak, 0.004) * 0.04;
  return clap;
}

// ---------------------------------------------------------------- HUD

const last = {};
function setText(sel, v) {
  if (last[sel] === v) return;
  last[sel] = v;
  $(sel).textContent = v;
}
const bars = $$("#bruit i");
const SHAPE = [0.35, 0.6, 0.85, 1, 0.85, 0.6, 0.35];
function updateHud(h, t) {
  const need = h[HUD.sealsNeed];
  if (need !== level.need) {
    level.need = need;
    const box = $("#hud .sceaux");
    box.innerHTML = "";
    for (let i = 0; i < need; i++) box.appendChild(document.createElement("i"));
  }
  const got = h[HUD.seals];
  if (got !== level.seals || !!h[HUD.exitOpen] !== level.open) {
    level.seals = got;
    level.open = !!h[HUD.exitOpen];
    $$("#hud .sceaux i").forEach((el, i) => el.classList.toggle("pris", i < got));
    $("#hud .sceaux").classList.toggle("ouvert", level.open);
  }
  const stones = h[HUD.stones];
  setText("#b-pierre .compte", String(stones));
  setText(".val-pierres-txt", `(${stones})`);
  $("#b-pierre").classList.toggle("vide", stones === 0);
  const cd = h[HUD.clapCd];
  $("#b-clap .recharge").style.setProperty("--p", (1 - cd).toFixed(3));
  $("#b-clap").classList.toggle("pret", cd <= 0);
  const noise = h[HUD.noise];
  const loud = noise > 0.7;
  if (last.loud !== loud) {
    last.loud = loud;
    $("#bruit").classList.toggle("fort", loud);
  }
  for (let i = 0; i < bars.length; i++) {
    const w = 0.75 + 0.25 * Math.sin(t * 19 + i * 1.9);
    bars[i].style.transform = `scaleY(${(0.08 + noise * SHAPE[i] * w * 0.92).toFixed(3)})`;
  }
}

// ---------------------------------------------------------------- quality

const quality = { scale: 1, acc: 0, n: 0, good: 0, budget: 3000 };
const isPhone = /iPhone|iPad|Android/.test(navigator.userAgent) || ("ontouchstart" in window && !matchMedia("(pointer: fine)").matches);
function baseBudget() {
  return save.qualite === "eco" ? 1600 : save.qualite === "haute" ? 4200 : isPhone ? 2600 : 3400;
}
function maxScale() {
  const dpr = window.devicePixelRatio || 1;
  return save.qualite === "eco" ? Math.min(dpr, 1) : save.qualite === "haute" ? Math.min(dpr, 2) : Math.min(dpr, 1.5);
}
function resize() {
  renderer.resize(window.innerWidth, window.innerHeight, quality.scale);
}
function adapt(dt) {
  if (save.qualite !== "auto" || document.hidden) return;
  quality.acc += dt;
  quality.n++;
  if (quality.acc < 2) return;
  const avg = quality.acc / quality.n;
  quality.acc = 0;
  quality.n = 0;
  if (avg > 0.0195) {
    quality.good = 0;
    if (quality.scale > 0.7) {
      quality.scale = Math.max(0.7, quality.scale - 0.2);
      resize();
    } else if (quality.budget > 1400) {
      quality.budget = Math.max(1400, quality.budget - 500);
      engine.budget(quality.budget);
    }
  } else if (avg < 0.0175 && ++quality.good >= 8) {
    quality.good = 0;
    if (quality.budget < baseBudget()) {
      quality.budget = Math.min(baseBudget(), quality.budget + 500);
      engine.budget(quality.budget);
    } else if (quality.scale < maxScale()) {
      quality.scale = Math.min(maxScale(), quality.scale + 0.2);
      resize();
    }
  }
}

// ---------------------------------------------------------------- the loop

const fade = { v: 0, to: 1 };
const heart = { phase: 0 };
let lastT = 0;
let audioT = 0;
let scene = "";
function loop(now) {
  requestAnimationFrame(loop);
  const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 1 / 60;
  lastT = now;
  let stepped = false;
  let ev = null;
  if (!paused && mode !== "boot") {
    if (mode === "jeu") sendInput(dt);
    else engine.input(0, 0, 0, 0, 0, 0);
    ev = engine.step(dt).slice();
    stepped = true;
  }
  const h = engine.hud();
  if (stepped) {
    const pts = engine.points();
    renderer.upload(pts.data, pts.spans);
  }
  if (mode === "jeu" && level) {
    if (ev && ev.length) onEvents(ev, h);
    if (!paused) play(h, dt);
  }
  // The heart, seen at the edges.
  const danger = mode === "jeu" ? h[HUD.danger] : 0;
  heart.phase += dt * (62 + 95 * danger + (h[HUD.running] ? 18 : 0)) / 60;
  const f = heart.phase % 1;
  const beat = Math.exp(-f * 16) + (f > 0.2 ? 0.6 * Math.exp(-(f - 0.2) * 16) : 0);
  fade.v += (fade.to - fade.v) * Math.min(1, dt * 1.6);
  renderer.fade = fade.v;
  renderer.draw({ x: h[HUD.x], y: h[HUD.eye], z: h[HUD.z], yaw: h[HUD.yaw], pitch: h[HUD.pitch], time: h[HUD.time], danger, beat, live: engine.live(h[HUD.time]) });
  adapt(dt);
}

// A level being played: time, sound, the end.
function play(h, dt) {
  const state = h[HUD.state];
  if (state === 0) {
    level.t += dt;
    run.time += dt;
    run.stones = h[HUD.stones];
    tips();
  }
  updateHud(h, level.t);
  audioT -= dt;
  if (audioT <= 0) {
    audioT = 1 / 30;
    if (state === 0) creatureVoices(h);
    const danger = h[HUD.danger];
    const hunting = h[HUD.hunting];
    audio.intensity(state === 0 ? clamp(hunting > 0 ? 0.55 + 0.45 * danger : danger * 0.6, 0, 1) : 0);
    audio.heartbeat(state === 0 ? clamp(danger * 0.9 + (h[HUD.running] ? 0.25 : 0), 0, 1) : 0);
    audio.breath(state === 0 ? h[HUD.breath] : 0);
    audio.room(h[HUD.roomSize], h[HUD.roomDamp]);
  }
  if (state === 1) {
    if (level.end === 0) {
      stopVoices();
      releaseLock();
    }
    level.end += dt;
    renderer.grab = clamp(1 - (level.end - 0.25) * 0.8, 0.25, 1);
    if (level.end > 2.1 && mode === "jeu") {
      finishRun();
      fade.to = 0.25;
      toDeath();
    }
  } else if (state === 2) {
    if (level.end === 0) {
      stopVoices();
      releaseLock();
      announce(`Profondeur ${run.depth + 1}`, "Franchie", "", "vert");
      run.depth++;
      save.record = Math.max(save.record, run.depth);
      store();
    }
    level.end += dt;
    fade.to = 0;
    if (level.end > 2.4 && mode === "jeu") {
      fade.to = 0.35;
      toPerks();
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden && playing()) setPause(true);
  lastT = 0;
});
window.addEventListener("resize", () => resize());

// ---------------------------------------------------------------- boot

async function boot() {
  const bar = $("#chargement .barre i");
  const step = $("#chargement .etape");
  const progress = (k, text) => {
    bar.style.transform = `scaleX(${k})`;
    step.textContent = text;
    return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  };
  try {
    if (!document.createElement("canvas").getContext("webgl2")) throw new Error("Ce navigateur ne sait pas afficher WebGL2.");
    await progress(0.1, "Silence");
    const enginePromise = loadEngine(new URL("echo.wasm", import.meta.url));
    const audioPromise = import("./audio/audio.js").then((m) => m.audio).catch(() => silence);
    engine = await enginePromise;
    await progress(0.5, "Les murs");
    renderer = new Renderer($("#scene"), { capacity: engine.capacity });
    $("#scene").addEventListener("webglcontextlost", (e) => e.preventDefault());
    $("#scene").addEventListener("webglcontextrestored", () => location.reload());
    quality.scale = maxScale();
    quality.budget = baseBudget();
    resize();
    await progress(0.8, "Le souffle");
    audio = await audioPromise;
    if (matchMedia("(pointer: fine)").matches && !("ontouchstart" in window)) setMouse(true);
    await progress(1, "Écoutez");
    toTitle();
    fade.v = 0;
    requestAnimationFrame(loop);
    if (save.micro === "oui") {
      // The microphone needs a gesture on most browsers: ask at the first one.
      const once = () => {
        window.removeEventListener("pointerup", once);
        micStart();
      };
      window.addEventListener("pointerup", once);
    }
    if (params.has("test")) window.echo = { engine, renderer, startRun, startLevel, toTitle, toPerks, setPause, save, input, get mode() { return mode; }, get run() { return run; }, get level() { return level; } };
    const c = $("#chargement");
    c.style.opacity = 0;
    c.style.pointerEvents = "none";
    setTimeout(() => c.classList.remove("ouvert"), 1200);
  } catch (err) {
    console.error(err);
    const e = $("#chargement .erreur");
    e.hidden = false;
    e.textContent = `Impossible de lancer le jeu : ${err.message}`;
  }
}

boot();
