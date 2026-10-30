// Nébula: the page around the engine. Screens, HUD, input (touch, keyboard,
// gamepad), upgrades, the hangar, saving, and the bridge from the engine's
// events to the music and sounds.

import { loadEngine, EV, HUD } from "./engine.js";
import { Renderer } from "./render.js";
import { buildAtlas, frameToCanvas } from "./atlas.js";
import { SHIPS, SECTORS, BOSSES, UPGRADES, RARITY, UP, localize } from "./data.js";
import { t, setLang, getLang, locale, translatePage, LANGS } from "./i18n.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
let numbers = new Intl.NumberFormat("en-US");
const fmt = (n) => numbers.format(Math.floor(n));
// 70 % in French, 70% in English.
const pct = (n) => (getLang() === "fr" ? `${n}\u202f%` : `${n}%`);
// 1.2 in English, 1,2 in French.
const dec = (n, d = 1) => (getLang() === "fr" ? n.toFixed(d).replace(".", ",") : n.toFixed(d));
const ROMAN = ["I", "II", "III", "IV", "V"];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- saving

const SAVE_KEY = "nebula.v1";
const DEFAULTS = { credits: 0, best: 0, ship: 0, unlocked: [true, false, false, false], musique: 70, effets: 85, sensibilite: 120, qualite: "auto", decor: "doux", langue: "en", photo: "off", avert: false, jour: { date: "", best: 0 }, parties: 0, vuConsigne: false, record: { secteur: 0 }, fin: { vues: 0, temps: 0 } };
// How bright the sky and the gas are: the softer, the easier the bullets are to read.
const DECOR = { vif: 1, doux: 0.72, sombre: 0.45 };
const save = (() => {
  let s = {};
  try {
    s = JSON.parse(localStorage.getItem(SAVE_KEY) || "{}") || {};
  } catch {}
  return sanitize(s);
})();
// Whatever is stored, the game gets a save of the right shape: a damaged value falls back to its default.
function sanitize(s) {
  const d = structuredClone(DEFAULTS);
  if (typeof s !== "object" || Array.isArray(s)) return d;
  const num = (v, def, lo = 0, hi = 1e12) => (Number.isFinite(v) ? clamp(v, lo, hi) : def);
  const one = (v, list, def) => (list.includes(v) ? v : def);
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  d.credits = num(s.credits, 0);
  d.best = num(s.best, 0);
  d.unlocked = d.unlocked.map((u, i) => i === 0 || (Array.isArray(s.unlocked) && s.unlocked[i] === true));
  d.ship = Number.isInteger(s.ship) && d.unlocked[s.ship] ? s.ship : 0;
  d.musique = num(s.musique, d.musique, 0, 100);
  d.effets = num(s.effets, d.effets, 0, 100);
  d.sensibilite = num(s.sensibilite, d.sensibilite, 50, 250);
  d.qualite = one(s.qualite, ["auto", "haute", "eco"], d.qualite);
  d.decor = one(s.decor, Object.keys(DECOR), d.decor);
  d.langue = one(s.langue, LANGS, (navigator.language || "").toLowerCase().startsWith("fr") ? "fr" : "en");
  d.photo = one(s.photo, ["off", "on"], "off");
  d.avert = s.avert === true;
  d.parties = num(s.parties, 0);
  d.vuConsigne = s.vuConsigne === true;
  const j = obj(s.jour), r = obj(s.record), f = obj(s.fin);
  d.jour = { date: typeof j.date === "string" ? j.date : "", best: num(j.best, 0) };
  d.record = { secteur: num(r.secteur, 0) };
  d.fin = { vues: num(f.vues, 0), temps: num(f.temps, 0) };
  return d;
}
// Photosensitive mode: no strobing anywhere, flashes turned into slow, soft glows, a calmer camera.
const safe = () => save.photo === "on";
function applySafe() {
  document.body.classList.toggle("photosensible", safe());
  if (renderer) renderer.safe = safe();
  engine?.safe(safe());
}
function setLanguage(l) {
  setLang(l);
  numbers = new Intl.NumberFormat(locale());
  localize(getLang());
  translatePage();
}
setLanguage(save.langue);
function store() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {}
}

// ---------------------------------------------------------------- audio (optional: the game runs silent without it)

const silence = { unlock: async () => {}, setVolumes() {}, music() {}, intensity() {}, danger() {}, slowmo() {}, sfx() {}, beam() {}, stop() {}, suspend() {}, resume() {} };
let audio = silence;
function unlockAudio() {
  audio.unlock().then(() => audio.setVolumes({ music: save.musique / 100, sfx: save.effets / 100 })).catch(() => {});
}
for (const type of ["pointerup", "touchend", "click", "keydown"]) window.addEventListener(type, unlockAudio, { passive: true });

// ---------------------------------------------------------------- state

let engine, renderer, atlas;
const icons = new Map();
let mode = "boot"; // titre, jeu, fin, hangar
let paused = false;
let choosing = null; // { level } while the upgrade cards are up
let run = null;
let timeScale = 1;
let timeTarget = 1;
let ending = 0; // seconds since the run ended (death)
let clearedAt = -1;
let epilogue = null; // the ending after the tenth boss: { t, next } (seconds, index of the next step)
const levelsWaiting = [];
const input = { mode: 0, tx: 180, ty: 560, dx: 0, dy: 0, buttons: 0, lead: -1, pointers: new Map(), keys: new Set(), pad: false, padPrev: [], padNav: 0, mouse: false };

function icon(name, size) {
  const key = `${name}:${size}`;
  if (!icons.has(key)) {
    let c;
    try {
      c = frameToCanvas(atlas, name, size);
    } catch {
      c = document.createElement("canvas");
      c.width = c.height = size;
    }
    icons.set(key, c);
  }
  return icons.get(key);
}
function paint(canvas, name) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(icon(name, canvas.width), 0, 0);
}

// ---------------------------------------------------------------- screens

// Screens that open by themselves ignore taps for a moment: a tap meant for the game must not pick a card.
const SELF_OPENING = ["choix", "bilan", "fin", "victoire"];
let lockUntil = 0;
const locked = () => performance.now() < lockUntil;
function show(...ids) {
  if (ids.some((id) => SELF_OPENING.includes(id) && !shown(id))) lockUntil = performance.now() + 450;
  // Fingers down when a screen opens are forgotten: their lift may never come.
  if (ids.some((id) => id !== "hud")) {
    input.pointers.clear();
    input.lead = -1;
  }
  for (const s of $$(".ecran")) if (s.id !== "chargement") s.classList.toggle("ouvert", ids.includes(s.id));
}
function shown(id) {
  return $(`#${id}`).classList.contains("ouvert");
}

function announce(l1, l2, l3 = "", cls = "") {
  const box = $("#annonces");
  const d = document.createElement("div");
  d.className = `annonce ${cls}`;
  d.innerHTML = `${cls.includes("alerte") ? '<div class="rayures"></div>' : ""}<div class="l1"></div><div class="l2"></div><div class="l3"></div>${cls.includes("alerte") ? '<div class="rayures"></div>' : ""}`;
  $(".l1", d).textContent = l1;
  $(".l2", d).textContent = l2;
  $(".l3", d).textContent = l3;
  for (const old of $$(".annonce", box)) old.remove();
  box.append(d);
  d.addEventListener("animationend", (e) => e.target === d && d.remove());
}

function pop(text, x, y) {
  const box = $("#annonces");
  if ($$(".bulle", box).length > 4) return;
  const f = renderer.field;
  const d = document.createElement("div");
  d.className = "bulle";
  d.textContent = text;
  d.style.left = `${f.x + x * f.k}px`;
  d.style.top = `${f.y + y * f.k}px`;
  box.append(d);
  d.addEventListener("animationend", () => d.remove());
}

function sectorLabel(sector, loop) {
  return `${t("sector", sector + 1)}${loop ? ` · ${t("loop", loop + 1)}` : ""}`;
}

// ---------------------------------------------------------------- title

function seedNow() {
  return (Math.random() * 4294967296) >>> 0 || 1;
}
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function dailySeed() {
  let h = 2166136261;
  for (const c of `nebula:${today()}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function toTitle() {
  mode = "titre";
  clearVeil();
  paused = false;
  choosing = null;
  run = null;
  setTimeScale(1, true);
  const sector = params.has("secteur") ? Number(params.get("secteur")) % SECTORS.length : Math.floor(Math.random() * SECTORS.length);
  engine.init(seedNow(), save.ship, sector, true);
  engine.step(0);
  titleTexts();
  document.documentElement.style.setProperty("--accent", SHIPS[save.ship].color);
  show("titre");
  audio.music("titre", { seed: 7 });
  audio.danger(false);
  audio.slowmo(false);
}
function titleTexts() {
  // A star once the end has been seen.
  $(".val-record").textContent = `${save.fin?.vues ? "★ " : ""}${fmt(save.best)}`;
  $(".val-vaisseau").textContent = SHIPS[save.ship].name;
  $(".val-cristaux").textContent = t("crystals", fmt(save.credits));
  $(".val-jour").textContent = save.jour.date === today() && save.jour.best ? t("title.dailyBest", fmt(save.jour.best)) : new Date().toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

// ---------------------------------------------------------------- a run

function startRun(daily = false) {
  const seed = daily ? dailySeed() : params.has("graine") ? Number(params.get("graine")) : seedNow();
  run = { seed, daily, ship: save.ship, sector: 0, loop: 0, cleared: 0, taken: [], rng: mulberry(seed ^ 0x5bd1e995) };
  const first = params.has("depart") ? Number(params.get("depart")) % SECTORS.length : 0;
  engine.init(seed, run.ship, first, false);
  engine.step(0);
  const h = engine.hud();
  input.tx = h[HUD.x];
  input.ty = h[HUD.y];
  input.mode = 0;
  input.lead = -1;
  input.pointers.clear();
  mode = "jeu";
  paused = false;
  choosing = null;
  ending = 0;
  clearedAt = -1;
  levelsWaiting.length = 0;
  setTimeScale(1, true);
  lastHud.maxHull = lastHud.maxShield = -1;
  document.documentElement.style.setProperty("--accent", SHIPS[run.ship].color);
  show("hud");
  renderer.jump();
  $("#hud .boss").classList.remove("vu");
  announce(daily ? `${t("daily.prefix")} · ${sectorLabel(first, 0)}` : sectorLabel(first, 0), SECTORS[first].name, SECTORS[first].place);
  audio.music("secteur", { sector: first, seed: seed & 0xffff });
  audio.sfx("secteur");
  if (!save.vuConsigne) {
    $("#consigne .petit").textContent = matchMedia("(pointer: coarse)").matches ? t("hint.touch") : t("hint.mouse");
    $("#consigne").classList.add("vu");
  }
  if (params.has("boss")) engine.skipToBoss();
}

function mulberry(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function setTimeScale(x, now = false) {
  timeTarget = x;
  if (now) {
    timeScale = x;
    engine.timeScale(x);
  }
}

// The upgrade cards: three distinct modules, weighted by rarity, leaning on what the ship already carries.
function offer(n, minRarity = 0) {
  const h = engine.hud();
  const pool = [];
  for (let id = 0; id < UPGRADES.length; id++) {
    const lv = engine.level(id);
    if (lv >= engine.max(id)) continue;
    if (id === UP.PLASMA && run.ship === 3) continue;
    if (id === UP.REPARATION && h[HUD.hull] >= h[HUD.maxHull]) continue;
    const u = UPGRADES[id];
    let w = [1, 0.6, 0.3][u.rarity];
    if (lv > 0) w *= 1.6;
    if (id === UP.REPARATION) w *= h[HUD.hull] <= 2 ? 3 : 0.6;
    if (u.rarity < minRarity) w *= 0.1;
    pool.push({ id, w });
  }
  const out = [];
  while (out.length < n && pool.length) {
    let total = pool.reduce((s, p) => s + p.w, 0);
    let r = run.rng() * total;
    let i = 0;
    while (i < pool.length - 1 && (r -= pool[i].w) > 0) i++;
    out.push(pool[i].id);
    pool.splice(i, 1);
  }
  return out;
}

function card(id, onPick) {
  const u = UPGRADES[id];
  const lv = engine.level(id);
  const max = engine.max(id);
  const b = document.createElement("button");
  b.className = `carte r${u.rarity}`;
  const c = document.createElement("canvas");
  c.width = c.height = 112;
  paint(c, u.icon);
  b.innerHTML = `<div class="icone"></div><div><div class="rarete"></div><div class="nom"></div><div class="desc"></div><div class="pips"></div></div>`;
  $(".icone", b).append(c);
  $(".rarete", b).textContent = lv > 0 && max < 50 ? t("card.level", RARITY[u.rarity], lv + 1) : RARITY[u.rarity];
  $(".nom", b).textContent = u.name;
  $(".desc", b).textContent = u.text(lv + 1);
  if (max < 50) $(".pips", b).innerHTML = Array.from({ length: max }, (_, i) => `<i class="${i < lv ? "pris" : i === lv ? "nouveau" : ""}"></i>`).join("");
  b.addEventListener("click", () => !locked() && onPick(id, b));
  return b;
}

function openChoice(level) {
  // A ship already exploding gets no cards: the game over comes first.
  if (mode !== "jeu" || ending > 0) return;
  choosing = { level };
  setTimeScale(0.015);
  audio.slowmo(true);
  audio.sfx("niveau");
  $(".val-choix-sur").textContent = t("choice.sub", level);
  const box = $("#choix .cartes");
  box.innerHTML = "";
  const ids = offer(3, level % 5 === 0 ? 1 : 0);
  if (!ids.length) return closeChoice();
  for (const id of ids) box.append(card(id, pick));
  show("hud", "choix");
}

function pick(id, el) {
  if (!choosing || choosing.closing) return;
  engine.upgrade(id);
  run.taken.push(id);
  audio.sfx("amelioration");
  for (const c of $$("#choix .carte")) c.classList.add(c === el ? "choisie" : "ecartee");
  const closing = (choosing = { ...choosing, closing: true });
  setTimeout(() => choosing === closing && closeChoice(), 380);
}

function closeChoice() {
  choosing = null;
  show("hud");
  // Several levels gained at once: the next cards come straight away.
  if (levelsWaiting.length && mode === "jeu") return openChoice(levelsWaiting.shift());
  setTimeScale(1);
  audio.slowmo(false);
}

function openCleared() {
  const h = engine.hud();
  const s = h[HUD.sector];
  $(".val-bilan-secteur").textContent = `${sectorLabel(s, h[HUD.loop])} · ${SECTORS[s].name}`;
  $(".val-bilan-chiffres").innerHTML = rows([
    [t("row.score"), fmt(h[HUD.score])],
    [t("row.kills"), fmt(h[HUD.kills])],
    [t("row.grazes"), fmt(h[HUD.grazes])],
    [t("row.crystals"), fmt(h[HUD.credits])],
  ]);
  const box = $(".val-bilan-cartes");
  box.innerHTML = "";
  // The world all but stops under the reward: nothing moves, the clock barely runs.
  setTimeScale(0.02);
  const thisRun = run;
  let taken = false;
  const leave = () => run === thisRun && mode === "jeu" && shown("bilan") && nextSector();
  for (const id of offer(3, 1)) {
    box.append(
      card(id, (pid, el) => {
        if (taken) return;
        taken = true;
        engine.upgrade(pid);
        run.taken.push(pid);
        audio.sfx("amelioration");
        for (const c of $$(".carte", box)) c.classList.add(c === el ? "choisie" : "ecartee");
        setTimeout(leave, 420);
      }),
    );
  }
  if (!box.children.length) {
    const b = document.createElement("button");
    b.className = "bouton principal";
    b.innerHTML = `<span>${t("continue")}</span><span class='fleche'></span>`;
    b.onclick = () => !taken && (taken = true) && leave();
    box.append(b);
  }
  show("hud", "bilan");
}

function nextSector() {
  engine.nextSector();
  engine.step(0);
  setTimeScale(1, true);
  const h = engine.hud();
  run.cleared++;
  clearedAt = -1;
  const s = h[HUD.sector];
  show("hud");
  renderer.jump();
  $("#hud .boss").classList.remove("vu");
  announce(sectorLabel(s, h[HUD.loop]), SECTORS[s].name, SECTORS[s].place);
  audio.music("secteur", { sector: s, seed: (run.seed + run.cleared) & 0xffff });
  audio.sfx("secteur");
}

// ---------------------------------------------------------------- the ending

// The ship escapes through hyperspace, a white flash, a few lines, the title, then the victory.
// When each line of the epilogue appears, in seconds.
const EPILOGUE = [3.6, 6.4, 9.2, 12.0];
function clearVeil() {
  veilT = 0;
  $("#voile").style.opacity = 0;
}
function playEnding() {
  mode = "epilogue";
  clearVeil();
  clearedAt = -1;
  choosing = null;
  epilogue = { t: 0, next: 0, flash: false };
  $("#epilogue .lignes").innerHTML = "";
  show("epilogue");
  $("#hud .boss").classList.remove("vu");
  audio.danger(false);
  audio.intensity(0.2);
  // A scene of its own if the synthesizer has it; otherwise the victory music goes on.
  audio.music("fin", { seed: run.seed & 0xffff });
}
function epilogueStep(dt) {
  const e = epilogue;
  e.t += dt;
  // The ship comes to the middle, then rushes up and out while the stars streak past.
  const y = e.t < 1.6 ? 470 : Math.max(20, 470 - (e.t - 1.6) * 520);
  engine.input(0, 180, y, 0);
  if (e.t > 1.6 && Math.floor((e.t - 1.6) / 1.4) !== Math.floor((e.t - 1.6 - dt) / 1.4)) renderer.jump();
  if (!e.flash && e.t > 2.4) {
    e.flash = true;
    engine.hidePlayer(true); // gone, in the flash
    $("#fondu").classList.add("blanc");
    audio.sfx("secteur");
    setTimeout(() => $("#fondu").classList.remove("blanc"), 450);
  }
  const box = $("#epilogue .lignes");
  while (e.next < EPILOGUE.length && e.t >= EPILOGUE[e.next]) {
    const p = document.createElement("p");
    p.textContent = t("epilogue")[e.next];
    box.append(p);
    e.next++;
  }
  if (e.next === EPILOGUE.length && e.t >= 15) {
    e.next++;
    box.insertAdjacentHTML("beforeend", `<div class="titre-fin">NÉBULA</div><div class="sous-fin" style="animation-delay: 1.2s">${t("theEnd")}</div>`);
  }
  if (e.t >= 20.5) finishGame();
}
// A tap skips straight to the victory.
$("#epilogue").addEventListener("click", () => mode === "epilogue" && epilogue.t > 1 && finishGame());

function finishGame() {
  if (mode !== "epilogue") return;
  const h = engine.hud();
  mode = "fin";
  epilogue = null;
  run.cleared++;
  const score = Math.floor(h[HUD.score]);
  const time = Math.floor(h[HUD.time]);
  // Everything a run brings, plus the reward for seeing the end.
  const bonus = 1000;
  const gain = Math.floor(h[HUD.credits] + h[HUD.score] / 5000 + 25 * run.cleared) + bonus;
  const record = score > save.best;
  const fastest = !save.fin.temps || time < save.fin.temps;
  save.best = Math.max(save.best, score);
  save.credits += gain;
  save.parties++;
  save.fin.vues++;
  if (fastest) save.fin.temps = time;
  save.record.secteur = Math.max(save.record.secteur, SECTORS.length);
  if (run.daily) {
    if (save.jour.date !== today()) save.jour = { date: today(), best: 0 };
    save.jour.best = Math.max(save.jour.best, score);
  }
  store();
  const duree = (s) => t("duration", Math.floor(s / 60), String(s % 60).padStart(2, "0"));
  $(".val-vic-sur").textContent = t("victory.sub", run.daily, SHIPS[run.ship].name);
  $(".val-vic-score").textContent = fmt(score);
  $(".val-vic-record").hidden = !record;
  $(".val-vic-chiffres").innerHTML = rows([
    [t("row.sectors"), `${SECTORS.length} / ${SECTORS.length}`],
    [t("row.time"), duree(time) + (fastest && save.fin.vues > 1 ? ` · ${t("record")}` : "")],
    [t("row.level"), h[HUD.level]],
    [t("row.kills"), fmt(h[HUD.kills])],
    [t("row.grazes"), fmt(h[HUD.grazes])],
    [t("row.endings"), save.fin.vues],
  ]);
  $(".val-vic-gain").textContent = t("victory.gain", fmt(gain), fmt(bonus), fmt(save.credits));
  shareText = t("share.end", duree(time), fmt(score), SHIPS[run.ship].name);
  $(".val-partage").textContent = "";
  paint($("#victoire .gain canvas"), "cristal");
  $("#fondu").classList.remove("blanc");
  show("victoire");
}

function rows(list) {
  return list.map(([a, b]) => `<div>${a}</div><div>${b}</div>`).join("");
}

function endRun(abandon = false) {
  if (mode !== "jeu") return;
  const h = engine.hud();
  mode = "fin";
  clearVeil();
  paused = false;
  choosing = null;
  setTimeScale(1, true);
  const score = Math.floor(h[HUD.score]);
  // Crystals picked up, plus a bounty for the score and the sectors cleared.
  const gain = Math.floor(h[HUD.credits] + h[HUD.score] / 5000 + 25 * run.cleared);
  const record = score > save.best;
  save.best = Math.max(save.best, score);
  save.credits += gain;
  save.parties++;
  save.record.secteur = Math.max(save.record.secteur, h[HUD.sector] + SECTORS.length * h[HUD.loop]);
  if (run.daily) {
    if (save.jour.date !== today()) save.jour = { date: today(), best: 0 };
    save.jour.best = Math.max(save.jour.best, score);
  }
  store();
  const s = h[HUD.sector];
  const time = Math.floor(h[HUD.time]);
  $(".val-fin-titre").textContent = t(abandon ? "end.abandoned" : run.daily ? "end.dailyDestroyed" : "end.destroyed");
  $(".val-fin-lieu").textContent = SECTORS[s].name;
  $(".val-fin-score").textContent = fmt(score);
  $(".record-neuf").hidden = !record || score === 0;
  $(".val-fin-chiffres").innerHTML = rows([
    [t("row.reached"), sectorLabel(s, h[HUD.loop])],
    [t("row.time"), t("duration", Math.floor(time / 60), String(time % 60).padStart(2, "0"))],
    [t("row.level"), h[HUD.level]],
    [t("row.kills"), fmt(h[HUD.kills])],
    [t("row.grazes"), fmt(h[HUD.grazes])],
  ]);
  $(".val-fin-gain").textContent = t("end.gain", fmt(gain), fmt(save.credits));
  const date = new Date().toLocaleDateString(locale(), { day: "numeric", month: "long" });
  shareText = t("share.run", run.daily, date, fmt(score), sectorLabel(s, h[HUD.loop]), SECTORS[s].name, SHIPS[run.ship].name);
  $(".val-partage").textContent = "";
  paint($("#fin .gain canvas"), "cristal");
  show("fin");
  $("#consigne").classList.remove("vu");
  audio.danger(false);
  audio.slowmo(false);
  if (abandon) audio.music("defaite", { seed: 3 });
}

let shareText = "";
async function share() {
  const url = location.href.split(/[?#]/)[0];
  try {
    if (navigator.share) await navigator.share({ title: "Nébula", text: shareText, url });
    else {
      await navigator.clipboard.writeText(`${shareText}\n${url}`);
      $(".val-partage").textContent = t("end.copied");
    }
  } catch {}
}

// ---------------------------------------------------------------- pause, settings, hangar

function setPause(on) {
  if (mode !== "jeu" || choosing || shown("bilan")) return;
  paused = on;
  if (on) {
    const h = engine.hud();
    $(".val-pause-secteur").textContent = `${sectorLabel(h[HUD.sector], h[HUD.loop])} · ${SECTORS[h[HUD.sector]].name}`;
    const list = $(".liste-modules");
    list.innerHTML = "";
    const counts = new Map();
    for (const id of run.taken) counts.set(id, engine.level(id));
    for (const [id, lv] of counts) {
      const c = document.createElement("canvas");
      c.width = c.height = 72;
      c.style.cssText = "width:36px;height:36px";
      c.title = `${UPGRADES[id].name} ${lv}`;
      paint(c, UPGRADES[id].icon);
      list.append(c);
    }
    $(".modules").hidden = !counts.size;
    show("hud", "menu-pause");
    audio.suspend();
  } else {
    show("hud");
    audio.resume();
  }
}

let settingsBack = null;
function openSettings(back) {
  settingsBack = back;
  for (const r of $$("[data-reglage]")) {
    const k = r.dataset.reglage;
    if (r.tagName === "INPUT") {
      r.value = save[k];
      $(`.val-${k}`).textContent = k === "sensibilite" ? `${dec(save[k] / 100)}×` : pct(save[k]);
    } else for (const b of $$("button", r)) b.classList.toggle("actif", b.dataset.v === save[k]);
  }
  show(...(back === "pause" ? ["hud", "reglages"] : ["reglages"]));
}
for (const r of $$("input[data-reglage]")) {
  r.addEventListener("input", () => {
    const k = r.dataset.reglage;
    save[k] = Number(r.value);
    $(`.val-${k}`).textContent = k === "sensibilite" ? `${dec(save[k] / 100)}×` : pct(save[k]);
    audio.setVolumes({ music: save.musique / 100, sfx: save.effets / 100 });
    if (k === "effets") audio.sfx("survol");
    store();
  });
}
for (const b of $$("[data-reglage=decor] button")) {
  b.addEventListener("click", () => {
    save.decor = b.dataset.v;
    store();
    for (const o of $$("[data-reglage=decor] button")) o.classList.toggle("actif", o === b);
    renderer.decor = DECOR[save.decor] ?? 0.72;
  });
}
for (const b of $$("[data-reglage=photo] button")) {
  b.addEventListener("click", () => {
    save.photo = b.dataset.v;
    store();
    for (const o of $$("[data-reglage=photo] button")) o.classList.toggle("actif", o === b);
    applySafe();
  });
}
// The language row exists twice: in the settings and on the first-launch warning.
for (const b of $$("[data-reglage=langue] button")) {
  b.addEventListener("click", () => {
    save.langue = b.dataset.v;
    store();
    setLanguage(save.langue);
    for (const o of $$("[data-reglage=langue] button")) o.classList.toggle("actif", o.dataset.v === save.langue);
    // What the code wrote on screen, rewritten in the new language.
    if (shown("reglages")) openSettings(settingsBack);
    lastHud.sector = -1;
    lastHud.phase = "";
    titleTexts();
    if (run) {
      const h = engine.hud();
      $(".val-pause-secteur").textContent = `${sectorLabel(h[HUD.sector], h[HUD.loop])} · ${SECTORS[h[HUD.sector]].name}`;
      $(".val-boss").textContent = BOSSES[h[HUD.bossId]] ?? "";
    }
  });
}
for (const b of $$("[data-reglage=qualite] button")) {
  b.addEventListener("click", () => {
    save.qualite = b.dataset.v;
    store();
    for (const o of $$("[data-reglage=qualite] button")) o.classList.toggle("actif", o === b);
    renderer.noGas = params.has("sansgaz");
    quality.scale = maxScale();
    resize();
  });
}

let hangarSel = 0;
function openHangar() {
  if (run) {
    // Leaving a run for the hangar ends it for good: the sky goes back to the title's.
    run = null;
    choosing = null;
    levelsWaiting.length = 0;
    setTimeScale(1, true);
    engine.init(seedNow(), save.ship, Math.floor(Math.random() * SECTORS.length), true);
    engine.step(0);
  }
  mode = "hangar";
  hangarSel = save.ship;
  const box = $(".vaisseaux");
  box.innerHTML = "";
  SHIPS.forEach((s, i) => {
    const b = document.createElement("button");
    b.style.setProperty("--c", s.color);
    const c = document.createElement("canvas");
    c.width = c.height = 140;
    paint(c, s.sprite);
    b.append(c);
    if (!save.unlocked[i]) {
      const l = document.createElement("span");
      l.className = "cadenas";
      l.textContent = fmt(s.price);
      b.append(l);
    }
    b.addEventListener("click", () => {
      hangarSel = i;
      audio.sfx("clic");
      renderHangar();
    });
    box.append(b);
  });
  paint($(".solde canvas"), "cristal");
  renderHangar();
  show("hangar");
  audio.music("hangar", { seed: 11 });
}

function renderHangar() {
  const s = SHIPS[hangarSel];
  $$(".vaisseaux button").forEach((b, i) => {
    b.classList.toggle("actif", i === hangarSel);
    b.classList.toggle("verrou", !save.unlocked[i]);
  });
  $(".val-solde").textContent = fmt(save.credits);
  const f = $(".fiche");
  f.style.setProperty("--c", s.color);
  f.innerHTML = `<canvas class="apercu" width="220" height="220"></canvas><div class="role"></div><div class="nom"></div><p></p><div class="stats"></div>`;
  paint($(".apercu", f), s.sprite);
  if (!save.unlocked[hangarSel]) $(".apercu", f).style.filter = "brightness(0.2) saturate(0)";
  $(".role", f).textContent = s.role;
  $(".nom", f).textContent = s.name;
  $("p", f).textContent = s.text;
  $(".stats", f).innerHTML = Object.entries(s.stats)
    .map(([k, v]) => `<div>${t("stat." + k)}<span class="seg">${Array.from({ length: 7 }, (_, i) => `<i class="${i < v ? "plein" : ""}"></i>`).join("")}</span></div>`)
    .join("");
  const a = $(".val-hangar-action");
  a.style.setProperty("--c", s.color);
  if (save.unlocked[hangarSel]) {
    a.disabled = false;
    a.innerHTML = `<span>${hangarSel === save.ship ? t("hangar.fly") : t("hangar.choose", s.name)}</span><span class="fleche"></span>`;
  } else {
    a.disabled = save.credits < s.price;
    a.innerHTML = `<span>${t("hangar.unlock")}</span><small>${t("crystals", fmt(s.price))}</small>`;
  }
}

// ---------------------------------------------------------------- buttons

document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-action]");
  if (!b || locked()) return;
  const a = b.dataset.action;
  audio.sfx(a === "accueil" || a === "fermer-reglages" ? "retour" : "valider");
  if (a === "jouer") startRun(false);
  else if (a === "jour") startRun(true);
  else if (a === "hangar") openHangar();
  else if (a === "reglages") openSettings(mode === "jeu" ? "pause" : "titre");
  else if (a === "avert-photo" || a === "avert-normal") {
    save.avert = true;
    if (a === "avert-photo") save.photo = "on";
    store();
    applySafe();
    show("titre");
  } else if (a === "fermer-reglages") {
    if (settingsBack === "pause") show("hud", "menu-pause");
    else show("titre");
  } else if (a === "reprendre") setPause(false);
  else if (a === "abandonner") {
    paused = false;
    endRun(true);
  } else if (a === "rejouer") startRun(run?.daily);
  else if (a === "partager") share();
  else if (a === "accueil") toTitle();
  else if (a === "hangar-ok") {
    if (!save.unlocked[hangarSel]) {
      if (save.credits >= SHIPS[hangarSel].price) {
        save.credits -= SHIPS[hangarSel].price;
        save.unlocked[hangarSel] = true;
        save.ship = hangarSel;
        store();
        audio.sfx("amelioration");
        openHangar();
      }
    } else {
      save.ship = hangarSel;
      store();
      toTitle();
    }
  }
});
$("#pause").addEventListener("click", () => setPause(true));

// ---------------------------------------------------------------- input

function press(bit) {
  input.buttons |= bit;
}
for (const [id, bit] of [["#bombe", 1], ["#surcharge", 2]]) {
  $(id).addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (mode === "jeu" && !paused && !choosing) press(bit);
  });
}

function playing() {
  return mode === "jeu" && !paused && !choosing && !shown("bilan");
}

// The mouse: the ship goes where the pointer is, without clicking.
// Left click: overdrive (harmless when it is not ready); right click: bomb.
function aimMouse(e) {
  const f = renderer.field;
  input.tx = clamp((e.clientX - f.x) / f.k, 12, 348);
  input.ty = clamp((e.clientY - f.y) / f.k, 40, 616);
  input.mode = 0;
  input.pad = false;
  input.mouse = true;
}

window.addEventListener("pointerdown", (e) => {
  document.body.classList.remove("manette");
  if (!playing() || e.target.closest?.("button")) return;
  if (e.pointerType === "mouse") {
    aimMouse(e);
    press(e.button === 2 ? 1 : 2);
    hintSeen();
    return;
  }
  input.mouse = false;
  input.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (input.lead < 0 || !input.pointers.has(input.lead)) {
    input.lead = e.pointerId;
    input.mode = 0;
    input.pad = false;
    const h = engine.hud();
    // Pick up from where the ship is, so nothing jumps.
    if (Math.hypot(input.tx - h[HUD.x], input.ty - h[HUD.y]) > 40) {
      input.tx = h[HUD.x];
      input.ty = h[HUD.y];
    }
  } else if (input.pointers.size === 2) {
    press(1); // two fingers: bomb
  }
  hintSeen();
});
function hintSeen() {
  if (!save.vuConsigne) {
    save.vuConsigne = true;
    store();
  }
  $("#consigne").classList.remove("vu");
}
window.addEventListener("pointermove", (e) => {
  if (e.pointerType === "mouse") {
    // Small jitters do not count: a mouse resting on the desk must not take over from the keyboard.
    if (playing() && (input.mouse || Math.hypot(e.movementX || 0, e.movementY || 0) > 2)) {
      aimMouse(e);
      hintSeen();
    }
    return;
  }
  const p = input.pointers.get(e.pointerId);
  if (!p) return;
  if (e.pointerId === input.lead && playing()) {
    const k = renderer.field.k;
    const s = save.sensibilite / 100;
    input.tx = clamp(input.tx + ((e.clientX - p.x) / k) * s, 12, 348);
    input.ty = clamp(input.ty + ((e.clientY - p.y) / k) * s, 40, 616);
  }
  p.x = e.clientX;
  p.y = e.clientY;
});
const lift = (e) => {
  input.pointers.delete(e.pointerId);
  // After a two-finger bomb, the finger still down keeps steering from where it is.
  if (e.pointerId === input.lead) input.lead = input.pointers.size ? input.pointers.keys().next().value : -1;
};
window.addEventListener("pointerup", lift);
window.addEventListener("pointercancel", lift);
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("contextmenu", (e) => e.preventDefault());

const KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], KeyA: [-1, 0], KeyD: [1, 0], KeyW: [0, -1], KeyS: [0, 1] };
window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  input.keys.add(e.code);
  if (mode === "jeu") {
    if (e.code in KEYS) hintSeen();
    if (e.code === "Escape" || e.code === "KeyP") setPause(!paused);
    if (playing()) {
      if (e.code === "Space" || e.code === "KeyX") press(1);
      if (e.code === "ShiftLeft" || e.code === "ShiftRight" || e.code === "KeyC") press(2);
    }
  }
  if (e.code === "Enter") activatePrimary();
  if ((e.code in KEYS || e.code === "Space") && !(e.target instanceof HTMLInputElement)) e.preventDefault();
});
window.addEventListener("keyup", (e) => input.keys.delete(e.code));
window.addEventListener("blur", () => input.keys.clear());

function activatePrimary() {
  if (choosing) return $("#choix .carte")?.click();
  const open = $$(".ecran.ouvert").pop();
  open?.querySelector(".carte, .bouton.principal")?.click();
}

function readKeys() {
  let x = 0;
  let y = 0;
  for (const k of input.keys) if (KEYS[k]) [x, y] = [x + KEYS[k][0], y + KEYS[k][1]];
  if (x || y) {
    const l = Math.hypot(x, y);
    input.mouse = false;
    input.mode = 1;
    input.dx = x / l;
    input.dy = y / l;
    input.lead = -1;
    return true;
  }
  return false;
}

function readPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const p = [...pads].find(Boolean);
  if (!p) return false;
  const down = (i) => !!p.buttons[i]?.pressed;
  const edge = (i) => down(i) && !input.padPrev[i];
  let x = p.axes[0] || 0;
  let y = p.axes[1] || 0;
  if (down(14)) x = -1;
  if (down(15)) x = 1;
  if (down(12)) y = -1;
  if (down(13)) y = 1;
  const l = Math.hypot(x, y);
  if (mode === "jeu") {
    if (edge(9)) setPause(!paused);
    if (playing()) {
      if (edge(0)) press(1);
      if (edge(1) || edge(7) || edge(5)) press(2);
    }
  }
  if (!playing()) padMenu(edge, y);
  input.padPrev = p.buttons.map((b) => b.pressed);
  if (l > 0.18) {
    input.mode = 1;
    input.dx = (x / Math.max(l, 1)) * Math.min(1, (l - 0.18) / 0.7);
    input.dy = (y / Math.max(l, 1)) * Math.min(1, (l - 0.18) / 0.7);
    input.pad = true;
    input.mouse = false;
    return true;
  }
  // Stick back in the middle: the ship stops.
  if (input.pad) input.dx = input.dy = 0;
  return input.pad;
}

// Menus with a gamepad: up and down move between the buttons, A presses, B goes back.
function padMenu(edge, y) {
  const open = $$(".ecran.ouvert").filter((s) => s.id !== "hud").pop();
  if (!open) return;
  const items = $$(".carte, .bouton, .choixs button, .vaisseaux button, .retour-haut", open).filter((b) => !b.disabled && b.offsetParent);
  const nav = y > 0.5 ? 1 : y < -0.5 ? -1 : 0;
  const step = nav !== input.padNav ? nav : 0;
  input.padNav = nav;
  const at = items.indexOf(document.activeElement);
  if (step && items.length) {
    document.body.classList.add("manette");
    items[at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length].focus();
  }
  if (edge(0)) (at >= 0 ? items[at] : open.querySelector(".carte, .bouton.principal"))?.click();
  if (edge(1)) open.querySelector(".retour-haut, [data-action=reprendre]")?.click();
}

function sendInput() {
  const keys = readKeys();
  const pad = readPad();
  if (!keys && !pad && input.mode === 1) {
    input.dx = input.dy = 0;
  }
  if (input.mode === 1 && !keys && !(pad && input.pad)) {
    input.dx = 0;
    input.dy = 0;
  }
  if (input.mode === 0) {
    engine.input(0, input.tx, input.ty, input.buttons);
  } else {
    engine.input(1, input.dx, input.dy, input.buttons);
    const h = engine.hud();
    input.tx = h[HUD.x];
    input.ty = h[HUD.y];
  }
  input.buttons = 0;
}

// ---------------------------------------------------------------- events → sound, screens

let pickChain = 0;
let pickT = 0;
let impacts = 0;
function onEvents(ev, now) {
  // A run that is over (given up, lost, won) keeps no say over the screens: no level-up popping up
  // over the hangar or the title.
  if (mode !== "jeu" && mode !== "epilogue") return;
  impacts = 0;
  for (let i = 0; i < ev.length; i += 5) {
    const k = ev[i];
    const x = ev[i + 1];
    const y = ev[i + 2];
    const a = ev[i + 3];
    const pan = clamp((x / 180 - 1) * 0.7, -1, 1);
    switch (k) {
      case EV.TIR:
        audio.sfx("tir", { pan, pitch: (a === 1 ? 0.75 : a === 3 ? 0.85 : 1) * (0.97 + Math.random() * 0.06), gain: 0.55 });
        break;
      case EV.IMPACT:
        if (impacts++ < 3) audio.sfx("impact", { pan, gain: a ? 0.9 : 0.5, pitch: 0.9 + Math.random() * 0.2 });
        break;
      case EV.EXPLOSION:
        audio.sfx(a >= 3 ? "explosion_grosse" : a >= 2 ? "explosion_moyenne" : "explosion_petite", { pan, pitch: 0.9 + Math.random() * 0.2 });
        if (a >= 2) vibrate(a >= 3 ? 60 : 25);
        break;
      case EV.TOUCHE:
        audio.sfx("touche", { pan });
        vibrate(120);
        flashVeil();
        break;
      case EV.BOUCLIER:
        audio.sfx("bouclier", { pan });
        break;
      case EV.RAMASSE:
        if (a <= 1) {
          pickChain = now - pickT < 600 ? pickChain + 1 : 0;
          pickT = now;
          audio.sfx("ramasse", { pan, pitch: 1 + Math.min(pickChain, 14) * 0.06, gain: a === 1 ? 1 : 0.55 });
        } else audio.sfx(a === 2 ? "amelioration" : "ramasse", { pan, pitch: 0.75 });
        break;
      case EV.NIVEAU:
        if (choosing || shown("bilan")) levelsWaiting.push(a);
        else openChoice(a);
        break;
      case EV.ALERTE: {
        const s = engine.hud()[HUD.sector];
        announce(t("alert.l1"), BOSSES[s], t("alert.l3"), "alerte");
        audio.sfx("alerte");
        audio.music("boss", { sector: s, seed: run.seed & 0xffff });
        break;
      }
      case EV.BOSS:
        $(".val-boss").textContent = BOSSES[a] ?? "";
        $("#hud .boss").classList.add("vu");
        break;
      case EV.PHASE:
        announce(BOSSES[ev[i + 4]] ?? "", t("phase", ROMAN[a] ?? a + 1), "", "court");
        audio.sfx("explosion_grosse", { pan });
        vibrate(80);
        break;
      case EV.BOSS_MORT:
        audio.sfx("boss_mort", { pan });
        audio.slowmo(true);
        setTimeout(() => !choosing && audio.slowmo(false), 2200);
        vibrate(200);
        $("#hud .boss").classList.remove("vu");
        break;
      case EV.VAGUE:
        audio.sfx("vague", { gain: 0.5 });
        break;
      case EV.SECTEUR_FINI:
        clearedAt = 0;
        audio.music("victoire", { seed: run.seed & 0xffff });
        announce(t("cleared.title"), SECTORS[engine.hud()[HUD.sector]].name, "", "court");
        break;
      case EV.FIN:
        audio.sfx("explosion_grosse", { pan });
        audio.music("defaite", { seed: 3 });
        vibrate(300);
        ending = 0.001;
        break;
      case EV.BOMBE:
        audio.sfx("bombe");
        vibrate(80);
        break;
      case EV.TROU_NOIR:
        audio.sfx("trou_noir", { pan });
        break;
      case EV.GRAZE:
        audio.sfx("graze", { pan, gain: 0.5, pitch: 1 + Math.min(a % 20, 10) * 0.02 });
        break;
      case EV.COMBO:
        if (a >= 2) {
          pop(`×${a}`, x, y);
          audio.sfx("combo", { pan, pitch: 1 + Math.min(a, 12) * 0.03 });
        }
        break;
      case EV.OVERDRIVE:
        audio.sfx("overdrive");
        announce("", t("overdrive"), "", "court");
        break;
      case EV.OVERDRIVE_PRET:
        audio.sfx("valider", { gain: 0.6, pitch: 1.3 });
        break;
      case EV.MISSILE:
        audio.sfx("missile", { pan });
        break;
      case EV.RAIL:
        audio.sfx("rail", { pan });
        break;
      case EV.LASER:
        break; // the beam has a continuous voice of its own, fed every frame (loop)
    }
  }
}

function vibrate(ms) {
  try {
    navigator.vibrate?.(ms);
  } catch {}
}
let veilT = 0;
function flashVeil() {
  veilT = 0.5;
}

// ---------------------------------------------------------------- HUD

const lastHud = { score: -1, mult: -1, hull: -1, maxHull: -1, shield: -1, maxShield: -1, level: -1, bombs: -1, sector: -1, loop: -1, phase: "" };
function cells(box, n, full) {
  if (box.children.length !== n) box.innerHTML = "<i></i>".repeat(n);
  [...box.children].forEach((c, i) => c.classList.toggle("vide", i >= full));
}
function updateHud(h, dt) {
  if (mode !== "jeu") return;
  const score = Math.floor(h[HUD.score]);
  if (score !== lastHud.score) $("#hud .score").textContent = fmt((lastHud.score = score));
  const mult = Math.floor(h[HUD.mult] * 10) / 10;
  if (mult !== lastHud.mult) $(".val-mult").textContent = `×${dec((lastHud.mult = mult))}`;
  $("#hud .mult .jauge i").style.transform = `scaleX(${clamp(h[HUD.combo], 0, 1)})`;
  $("#hud .mult").style.opacity = mult > 1 ? 1 : 0.35;
  if (h[HUD.sector] !== lastHud.sector || h[HUD.loop] !== lastHud.loop) {
    lastHud.sector = h[HUD.sector];
    lastHud.loop = h[HUD.loop];
    $("#hud .secteur").textContent = `${sectorLabel(lastHud.sector, lastHud.loop)} · ${SECTORS[lastHud.sector].name}`;
  }
  $("#hud .avance i").style.transform = `scaleX(${h[HUD.progress]})`;
  if (h[HUD.hull] !== lastHud.hull || h[HUD.maxHull] !== lastHud.maxHull) {
    lastHud.hull = h[HUD.hull];
    lastHud.maxHull = h[HUD.maxHull];
    cells($("#hud .cases.vie"), lastHud.maxHull, Math.max(0, lastHud.hull));
  }
  if (h[HUD.shield] !== lastHud.shield || h[HUD.maxShield] !== lastHud.maxShield) {
    lastHud.shield = h[HUD.shield];
    lastHud.maxShield = h[HUD.maxShield];
    cells($("#hud .cases.bouclier"), lastHud.maxShield, lastHud.shield);
  }
  if (h[HUD.level] !== lastHud.level) $(".val-niveau").textContent = lastHud.level = h[HUD.level];
  $("#hud .xp i").style.transform = `scaleX(${clamp(h[HUD.xp] / h[HUD.xpNext], 0, 1)})`;
  if (h[HUD.bombs] !== lastHud.bombs) {
    lastHud.bombs = h[HUD.bombs];
    $("#bombe .compte").textContent = lastHud.bombs;
    $("#bombe").classList.toggle("vide", lastHud.bombs <= 0);
  }
  const od = $("#surcharge");
  od.style.setProperty("--p", h[HUD.odTime] > 0 ? 1 : h[HUD.od]);
  od.classList.toggle("prete", h[HUD.odReady] > 0);
  const boss = h[HUD.boss];
  if (boss >= 0) {
    $("#hud .boss .vie i").style.transform = `scaleX(${boss})`;
    $("#hud .boss .vie b").style.transform = `scaleX(${boss})`;
    const phase = t("phase", ROMAN[h[HUD.bossPhase]] ?? "");
    if (phase !== lastHud.phase) $(".val-phase").textContent = lastHud.phase = phase;
    if (!$("#hud .boss").classList.contains("vu") && h[HUD.state] === 0) {
      $(".val-boss").textContent = BOSSES[h[HUD.bossId]] ?? "";
      $("#hud .boss").classList.add("vu");
    }
  }
  const danger = h[HUD.danger] > 0 && h[HUD.state] === 0;
  $("#hud").classList.toggle("danger", danger);
  veilT = Math.max(0, veilT - dt);
  $("#voile").style.opacity = safe() ? (danger ? 0.35 : 0) : Math.max(veilT * 1.6, danger ? 0.35 + 0.15 * Math.sin(performance.now() / 160) : 0);
}

// ---------------------------------------------------------------- quality

const quality = { scale: 1, acc: 0, n: 0, good: 0, dts: [], probe: null, capped: false, dpr: window.devicePixelRatio || 1 };
function maxScale() {
  const dpr = window.devicePixelRatio || 1;
  return save.qualite === "eco" ? Math.min(dpr, 1) : Math.min(dpr, 2);
}
function resize() {
  renderer.resize(window.innerWidth, window.innerHeight, quality.scale);
  // The HUD sits over the playfield, which is a column on a wide screen.
  const f = renderer.field;
  const wide = f.w < window.innerWidth - 40;
  const root = document.documentElement.style;
  root.setProperty("--fx", wide ? `${f.x}px` : "0px");
  root.setProperty("--fw", wide ? `${f.w}px` : "100%");
  $("#hud").classList.toggle("large", wide);
}
function adapt(dt) {
  if (save.qualite !== "auto" || document.hidden) return;
  quality.acc += dt;
  quality.n++;
  quality.dts.push(dt);
  if (quality.acc < 2) return;
  const avg = quality.acc / quality.n;
  // A steady 30 or 50 Hz may be the screen's own pace (Low Power Mode, a 50 Hz display), not a struggle.
  const steady = quality.dts.filter((d) => Math.abs(d - avg) < 0.003).length > quality.dts.length * 0.85;
  quality.acc = 0;
  quality.n = 0;
  quality.dts.length = 0;
  const probe = quality.probe;
  quality.probe = null;
  if (probe) {
    // One step coarser changed nothing: the pace is not ours to fix, go back to the sharp picture.
    if (avg > probe.avg * 0.85) {
      quality.scale = probe.scale;
      quality.capped = true;
      resize();
      return;
    }
  }
  if (avg < 0.0175) quality.capped = false;
  if (avg > 0.0195 && quality.scale > 0.75 && !(steady && quality.capped)) {
    if (steady) quality.probe = { scale: quality.scale, avg };
    quality.scale = Math.max(0.75, quality.scale - 0.25);
    quality.good = 0;
    resize();
  } else if (avg < 0.0175 && quality.scale < maxScale()) {
    // A 60 Hz screen never shows its headroom: after 20 smooth seconds, try one step finer.
    if (++quality.good >= 10) {
      quality.scale = Math.min(maxScale(), quality.scale + 0.25);
      quality.good = 0;
      resize();
    }
  } else quality.good = 0;
}

// ---------------------------------------------------------------- the loop

const perf = { step: 0, prep: 0, draw: 0, n: 0, box: null };
function showPerf(f) {
  if (params.has("perf")) {
    if (!perf.box) {
      perf.box = document.createElement("pre");
      perf.box.style.cssText = "position:fixed;left:8px;top:120px;margin:0;font:11px monospace;color:#9f9;pointer-events:none;z-index:99";
      document.body.append(perf.box);
    }
    const h = f.hud;
    perf.box.textContent = `wasm ${(perf.step / 60).toFixed(2)} ms\nprep ${(perf.prep / 60).toFixed(2)} ms\ngl   ${(perf.draw / 60).toFixed(2)} ms\nscale ${quality.scale}\nennemis ${h[HUD.enemies]} balles ${h[HUD.bullets]}\nparticules ${h[HUD.particles]} sprites ${f.litCount + f.addCount}`;
  }
  perf.step = perf.prep = perf.draw = perf.n = 0;
}

let last = 0;
let softFlash = 0;
let intensityT = 0;
let intensity = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
  last = now;
  if (timeScale !== timeTarget) {
    timeScale += (timeTarget - timeScale) * Math.min(1, dt * (timeTarget < timeScale ? 9 : 5));
    if (Math.abs(timeScale - timeTarget) < 0.01) timeScale = timeTarget;
    engine.timeScale(timeScale);
  }
  // Behind the end screens the run is over: its scene stays still.
  const frozen = paused || mode === "boot" || mode === "fin";
  const steering = !frozen && mode === "jeu" && playing();
  if (!frozen) {
    if (steering) sendInput();
    else if (mode === "jeu") engine.input(0, input.tx, input.ty, 0);
    else if (mode === "epilogue") epilogueStep(dt);
    const t0 = performance.now();
    const ev = engine.step(dt);
    perf.step += performance.now() - t0;
    if (ev.length) onEvents(ev, now);
  }
  // Outside play the gamepad drives the menus (and Start resumes from pause).
  if (!steering) readPad();
  const t1 = performance.now();
  document.body.classList.toggle("souris", mode === "jeu" && input.mouse && playing());
  const f = engine.frame();
  const t2 = performance.now();
  if (frozen) f.shake = 0;
  if (safe()) {
    // No flash ever arrives at once: it swells and fades over a third of a second, and stays faint.
    softFlash += (Math.min(f.flash, 0.3) - softFlash) * Math.min(1, dt * 3);
    f.flash = softFlash * 0.35;
    f.shake *= 0.3;
  } else if (calm.matches) {
    // Players who ask their system for less motion get a gentler camera and softer flashes.
    f.shake *= 0.3;
    f.flash *= 0.4;
  }
  renderer.draw(f);
  perf.prep += t2 - t1;
  perf.draw += performance.now() - t2;
  if (++perf.n === 60) showPerf(f);
  const h = f.hud;
  updateHud(h, dt);
  // The beam's voice, fed every frame while it fires; it falls silent the moment it stops.
  const beam = steering ? h[HUD.beam] : 0;
  audio.beam({ on: beam > 0, hit: beam > 1, pan: clamp((h[HUD.x] / 180 - 1) * 0.7, -1, 1) });
  if (mode === "jeu" && !paused) {
    if (ending > 0) {
      ending += dt;
      if (h[HUD.deadT] > 2.6 || ending > 4) endRun(false);
    }
    if (clearedAt >= 0 && !shown("bilan") && !choosing) {
      clearedAt += dt;
      // After the tenth boss there is no next sector: the game ends.
      if (clearedAt > 1.4) (h[HUD.sector] === SECTORS.length - 1 ? playEnding() : openCleared());
    }
    intensityT -= dt;
    if (intensityT <= 0) {
      intensityT = 0.5;
      const boss = h[HUD.boss] >= 0;
      const target = boss ? 0.7 + 0.15 * h[HUD.bossPhase] : clamp(h[HUD.enemies] / 22 + h[HUD.bullets] / 260 + h[HUD.progress] * 0.3, 0.1, 1);
      intensity += (target - intensity) * 0.5;
      audio.intensity(intensity);
      audio.danger(h[HUD.danger] > 0 && h[HUD.state] === 0);
    }
  }
  adapt(dt);
}

// A phone turned sideways shows the "turn it back" screen (CSS); the run waits under it.
const sideways = matchMedia("(orientation: landscape) and (max-height: 500px) and (pointer: coarse)");
sideways.addEventListener?.("change", () => sideways.matches && playing() && setPause(true));
document.addEventListener("visibilitychange", () => {
  if (document.hidden && playing()) setPause(true);
  input.pointers.clear();
  input.lead = -1;
  last = 0;
});
window.addEventListener("resize", () => {
  if (!renderer) return;
  // Moved to another screen, or zoomed: the sharpest picture is measured again.
  if ((window.devicePixelRatio || 1) !== quality.dpr) {
    quality.dpr = window.devicePixelRatio || 1;
    quality.scale = maxScale();
    quality.capped = false;
  }
  resize();
});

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
    if (!document.createElement("canvas").getContext("webgl2")) throw new Error(t("load.nowebgl"));
    await progress(0.08, t("load.engine"));
    const enginePromise = loadEngine(new URL("nebula.wasm", import.meta.url));
    const audioPromise = import("./audio/audio.js").then((m) => m.audio).catch(() => silence);
    engine = await enginePromise;
    await progress(0.3, t("load.ships"));
    const t0 = performance.now();
    atlas = buildAtlas({ scale: 2.5 });
    const t1 = performance.now();
    await progress(0.7, t("load.nebulae"));
    renderer = new Renderer($("#scene"), { atlas, names: engine.names });
    const t2 = performance.now();
    console.info(`Nébula : atlas ${atlas.width}×${atlas.height} en ${Math.round(t1 - t0)} ms, rendu ${Math.round(t2 - t1)} ms, HDR ${renderer.hdr}`);
    // iOS can take the GPU back while the page is in the background: rebuild everything on return.
    $("#scene").addEventListener("webglcontextlost", (e) => e.preventDefault());
    $("#scene").addEventListener("webglcontextrestored", () => {
      renderer = new Renderer($("#scene"), { atlas, names: engine.names });
      renderer.noGas = params.has("sansgaz");
      renderer.decor = DECOR[save.decor] ?? 0.72;
      applySafe();
      resize();
    });
    renderer.noGas = params.has("sansgaz");
    renderer.decor = DECOR[save.decor] ?? 0.72;
    applySafe();
    quality.scale = maxScale();
    resize();
    audio = await audioPromise;
    paint($("#bombe canvas"), "ic_bombe");
    paint($("#surcharge canvas"), "ic_overdrive");
    await progress(1, t("load.ready"));
    toTitle();
    // The first launch opens on the photosensitivity warning, which offers the mode.
    if (!save.avert) {
      for (const o of $$("[data-reglage=langue] button")) o.classList.toggle("actif", o.dataset.v === getLang());
      show("avertissement");
    }
    requestAnimationFrame(loop);
    // Hooks for the end-to-end tests.
    if (params.has("test")) window.nebula = { engine, renderer, startRun, openChoice, openCleared, endRun, setPause, get mode() { return mode; } };
    const c = $("#chargement");
    c.style.opacity = 0;
    c.style.pointerEvents = "none";
    setTimeout(() => c.classList.remove("ouvert"), 800);
  } catch (err) {
    console.error(err);
    const e = $("#chargement .erreur");
    e.hidden = false;
    e.textContent = t("load.error", err.message);
  }
}

boot();
