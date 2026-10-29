// Le Donjon: the screens, the run (map, rooms, rewards) and the main loop.
// The rules of a fight are in combat.js, the drawing in scene.js, the camera
// and the models in senses.js, the content in data.js.

import { audio } from "./audio.js";
import * as store from "./save.js";
import { Senses } from "./senses.js";
import { ACTIONS, handAnswer, emptyFrame } from "./actions.js";
import { Combat, inZone, ZONES } from "./combat.js";
import { Scene } from "./scene.js";
import { makeChallenge } from "./defis.js";
import { Rafale } from "./rafale.js";
import { Rng, hash, seedCode } from "./rng.js";
import * as gen from "./gen.js";
import { BIOMES, FLOORS, ROWS, SPELL, SPELLS, RELIC, RELICS, MONSTERS, EVENT, UPGRADES, ROOMS, ELEMENTS, STARTING_DECK, LINES, spellText, floorName, biomeOf } from "./data.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// French typography: a thin no-break space before : ! ? ; » and after «, so they never start a line.
const fr = (html) => String(html).replace(/ ([:!?;»])/g, "\u202f$1").replace(/« /g, "«\u202f");
const params = new URLSearchParams(location.search);
// ?test: no camera, the keyboard plays (and window.donjon drives the game in tests).
const TEST = params.has("test");

const meta = store.load();
meta.relicsSeen ??= {};
const saveMeta = () => store.save(meta);

const video = $("#video");
const senses = new Senses(video);
const game = new Scene($("#jeu"));
const back = new Scene($("#bg"), { full: true });

// What the game is doing now.
const S = {
  screen: "titre",
  mode: null, // on the game canvas: "combat", "tresor", "defi", "calibrage"
  run: meta.run,
  combat: null,
  challenge: null,
  figure: null,
  banner: null, // { text, sub, until }
  later: [], // delayed visuals: { at, fn }
  flash: { color: "#ff2a1a", k: 0 },
  modelsReady: false,
  calibrated: false,
  faceGoneSince: null,
  test: { head: { x: 0.5, y: 0.42 }, keys: new Set(), hold: {} },
};
window.donjon = { S, meta, senses, game, ACTIONS };

// ---------- small things ----------

function toast(text, ms = 2200) {
  const t = $("#toast");
  t.textContent = text;
  t.classList.add("on");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("on"), ms);
}

function sfx(name, opts) {
  try {
    audio.sfx(name, opts);
  } catch {
    // sound is a bonus
  }
}

function music(scene, biome = S.run ? biomeOf(S.run.floor) : 0) {
  try {
    audio.music(scene, { biome, seed: S.run?.seed ?? 1 });
  } catch {
    // idem
  }
}

const unlocked = () => new Set(Object.keys(meta.upgrades).filter((k) => meta.upgrades[k] > 0));
const upgradeLevel = (id) => meta.upgrades[id] ?? 0;
const hasRelic = (id) => S.run?.relics.includes(id);

function seeSpell(id) {
  if (!meta.spellsSeen[id]) {
    meta.spellsSeen[id] = true;
    saveMeta();
  }
}

function seeMonster(id, killed = false) {
  const b = (meta.bestiary[id] ??= { seen: 0, killed: 0 });
  if (killed) b.killed++;
  else b.seen++;
}

// ---------- screens ----------

const SCREENS = ["titre", "carte", "sanctuaire", "livre", "aide", "reglages"];

function show(screen) {
  S.screen = screen;
  for (const id of SCREENS) $(`#${id}`).hidden = id !== screen;
  const playing = screen === "jeu";
  if (!playing) $("#jeu").classList.remove("mort");
  $("#jeu").hidden = !playing;
  $("#hud").hidden = !playing;
  $("#cartes").hidden = !playing || S.mode !== "combat";
  $("#consigne").hidden = !playing;
  $("#voile").hidden = playing;
  $("#bg").hidden = playing;
  placeVideo();
  if (screen === "titre") renderTitle();
}

// The camera: the magic mirror in play, a small bubble elsewhere.
function placeVideo() {
  const on = senses.running && !TEST;
  video.hidden = !on;
  if (!on) $("#teinte").hidden = true;
  // Over the game, a panel still needs the bubble to show what the hand answers.
  $("#bulle-etat").hidden = !on || (S.screen === "jeu" && $("#panneau-fond").hidden);
  if (!on) return;
  const tint = $("#teinte");
  if (S.screen === "jeu") {
    video.classList.remove("bulle");
    video.classList.add("jeu");
    const m = game.mirror;
    const box = { left: `${m.x}px`, top: `${m.y}px`, width: `${m.w}px`, height: `${m.h}px`, right: "auto", bottom: "auto" };
    Object.assign(video.style, box);
    Object.assign(tint.style, box);
    tint.className = `b${game.biome % 3}`;
    tint.hidden = false;
  } else {
    video.classList.add("bulle");
    video.classList.remove("jeu");
    tint.hidden = true;
    Object.assign(video.style, { left: "", top: "", width: "", height: "", right: "", bottom: "" });
  }
}

function layout() {
  game.safeTop = $("#haut-sur").offsetHeight;
  game.resize();
  back.resize();
  const m = game.mirror;
  const cards = $("#cartes");
  Object.assign(cards.style, { left: `${m.x + 10}px`, width: `${m.w - 20}px`, bottom: `${window.innerHeight - (m.y + m.h) + 12}px` });
  // Orders sit at the foot of the room, near the monster, not over the player's face.
  const c = $("#consigne");
  const r = game.room;
  Object.assign(c.style, { left: `${r.x + r.w / 2}px`, top: "auto", bottom: `${window.innerHeight - (r.y + r.h) + (game.portrait ? 18 : 14)}px` });
  placeVideo();
  if (S.screen === "carte") renderMap();
}
window.addEventListener("resize", () => setTimeout(layout, 50));

// ---------- the panel ----------

// Opens a panel and resolves with the value of the button chosen.
// choices: [{ label, small, value, disabled }]; buttons: [{ label, value, main, geste }].
let panelResolve = null;
function panel({ icon = "", title = "", sub = "", html = "", choices = [], cards = null, buttons = [], numbered = true, closable = false } = {}) {
  closePanel(null);
  const p = $("#panneau");
  title = fr(title);
  html = fr(html);
  choices = choices.map((c) => ({ ...c, label: fr(c.label), small: c.small && fr(c.small) }));
  let n = 0;
  const num = () => (numbered && n < 4 ? ++n : null);
  p.innerHTML = `
    ${closable ? '<button class="fermer" data-v="__fermer" type="button" aria-label="Fermer">✕</button>' : ""}
    ${icon ? `<div class="icone">${icon}</div>` : ""}
    ${sub ? `<div class="sous">${sub}</div>` : ""}
    ${title ? `<h2>${title}</h2>` : ""}
    ${html}
    ${cards ? `<div class="cartes-choix">${cards.map((c, i) => cardHtml(c.id, c.lvl ?? 0, { value: c.value ?? i, num: num(), disabled: c.disabled, price: c.price })).join("")}</div>` : ""}
    ${choices.length ? `<div class="choix">${choices.map((c, i) => { const k = c.disabled ? null : num(); return `<button class="btn" type="button" data-v="${esc(c.value ?? i)}" ${k ? `data-geste="${k}"` : ""} ${c.disabled ? "disabled" : ""}>${k ? `<span class="num">${k}</span>` : ""}${c.label}${c.small ? `<small>${c.small}</small>` : ""}</button>`; }).join("")}</div>` : ""}
    ${buttons.length ? `<div class="bas">${buttons.map((b) => `<button class="btn ${b.main ? "or" : ""}" type="button" data-v="${esc(b.value)}" ${b.geste ? `data-geste="${b.geste}"` : ""} ${b.disabled ? "disabled" : ""}>${b.geste === "oui" ? '<span class="num">👍</span>' : b.geste === "non" ? '<span class="num">✋</span>' : ""}${b.label}</button>`).join("")}</div>` : ""}
    ${senses.running && !TEST && (n || buttons.some((b) => b.geste)) ? `<p class="aide-geste">${n ? "Montre 1, 2, 3… doigts pour choisir" : ""}${buttons.some((b) => b.geste === "oui") ? `${n ? " · " : ""}👍 pour continuer` : ""}${buttons.some((b) => b.geste === "non") ? " · ✋ pour passer" : ""}</p>` : ""}`;
  $("#panneau-fond").hidden = false;
  placeVideo();
  nav.reset();
  return new Promise((resolve) => {
    panelResolve = resolve;
    p.onclick = (e) => {
      const b = e.target.closest("[data-v]");
      if (!b || b.disabled || b.classList.contains("off")) return;
      sfx("clic");
      const v = b.dataset.v;
      if (v === "__fermer") return closePanel(null);
      closePanel(isNaN(Number(v)) || v === "" ? v : Number(v));
    };
  });
}

function closePanel(value) {
  $("#panneau-fond").hidden = true;
  placeVideo();
  $("#panneau").onclick = null;
  const r = panelResolve;
  panelResolve = null;
  r?.(value);
}

function cardHtml(id, lvl, { value = null, num = null, disabled = false, price = null, slot = null } = {}) {
  const s = SPELL[id];
  const a = ACTIONS[s.action];
  return `<div class="sort${disabled ? " off" : ""}" style="--c:${ELEMENTS[s.element].color}${disabled ? ";opacity:.45" : ""}" ${value !== null ? `data-v="${value}"` : ""} ${num ? `data-geste="${num}"` : ""} ${slot !== null ? `data-slot="${slot}"` : ""}>
    ${num ? `<span class="num">${num}</span>` : ""}${lvl > 0 ? '<span class="plus">+</span>' : ""}${s.rarity === "rare" ? '<span class="rare">rare</span>' : ""}
    <div class="geste">${a.icon}</div><div class="action">${a.label}</div>
    <div class="nom">${s.icon} ${s.name}</div><div class="effet">${spellText(s, lvl)}</div>${price !== null ? `<div class="action" style="margin-top:4px">💰 ${price}</div>` : ""}<div class="jauge"></div></div>`;
}

// ---------- answering with the hand ----------

// The buttons a gesture can press: data-geste = "1".."4", "oui", "non".
const nav = {
  answer: null,
  t: 0,
  armed: false,
  quiet: 0,
  el: null,
  reset() {
    this.answer = null;
    this.t = 0;
    this.armed = false;
    this.quiet = 0;
    this.mark(null, 0);
  },
  mark(el, p) {
    if (this.el && this.el !== el) {
      this.el.classList.remove("vise");
      this.el.style.removeProperty("--p");
      this.el.closest?.(".salle")?.classList.remove("vise");
    }
    this.el = el;
    if (el) {
      el.classList.add("vise");
      el.style.setProperty("--p", p.toFixed(3));
    }
  },
  targets() {
    const root = !$("#panneau-fond").hidden ? $("#panneau") : S.screen === "carte" ? $("#carte") : null;
    if (!root) return null;
    const map = new Map();
    for (const el of $$("[data-geste]", root)) if (!el.disabled) map.set(el.dataset.geste, el);
    return map.size ? map : null;
  },
  update(dt) {
    const targets = this.targets();
    const bubble = $("#bulle-etat");
    if (!targets || !senses.running) {
      this.mark(null, 0);
      bubble.textContent = "";
      return;
    }
    const numbered = [...targets.keys()].some((k) => /^\d$/.test(k));
    const a = handAnswer(senses.frame, numbered);
    const key = a === null ? null : String(a);
    bubble.textContent = key === null ? (senses.frame.hands.length ? "✋ ?" : "") : key === "oui" ? "👍" : key === "non" ? "✋ passer" : `${key} doigt${key > 1 ? "s" : ""}`;
    if (!this.armed) {
      // The hand must first leave: an answer still held from before does not count.
      this.quiet = key === null ? this.quiet + dt : 0;
      if (this.quiet > 0.35) this.armed = true;
      return;
    }
    const el = key !== null ? targets.get(key) : null;
    if (!el) {
      this.answer = null;
      this.t = 0;
      this.mark(null, 0);
      return;
    }
    if (key === this.answer) this.t += dt;
    else {
      this.answer = key;
      this.t = 0;
      sfx("survol");
    }
    this.mark(el, Math.min(1, this.t / 1));
    if (this.t >= 1) {
      this.reset();
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  },
};

// ---------- the camera and the models ----------

async function ensureSenses(extra = []) {
  if (TEST) return true;
  const wanted = ["expressions", "gestes", ...extra].filter((k) => !senses.has(k));
  if (!wanted.length && senses.running) {
    keepAwake();
    return true;
  }
  const p = panel({
    icon: "🕯️",
    sub: "Préparation",
    title: wanted.includes("objets") ? "Le parchemin s'éveille…" : "Les yeux du donjon s'ouvrent…",
    html: `<p>${wanted.includes("objets") ? "Pour ce défi, une IA qui reconnaît les objets se télécharge (une seule fois, puis ton navigateur la garde)." : "Deux petites IA se téléchargent une seule fois : l'une lit ton visage, l'autre tes mains. Elles tournent sur ton téléphone : la caméra ne quitte jamais l'appareil."}</p><div class="barre"><div id="prep-barre"></div></div><div class="etat" id="prep-etat">…</div>`,
    numbered: false,
  });
  void p;
  try {
    if (wanted.length) {
      await senses.load(wanted, (f, msg) => {
        const b = $("#prep-barre");
        if (b) b.style.width = `${Math.round(f * 100)}%`;
        const e = $("#prep-etat");
        if (e) e.textContent = msg;
      });
    }
    if (!senses.running) {
      $("#prep-etat") && ($("#prep-etat").textContent = "Autorise la caméra pour jouer…");
      await senses.start();
    }
    closePanel(null);
    placeVideo();
    keepAwake();
    return true;
  } catch (e) {
    const again = await panel({
      icon: "🚫",
      title: "Le donjon ne te voit pas",
      html: `<p>${esc(e?.message ?? e)}</p><p>Il faut un navigateur récent avec la caméra (Safari sur iPhone, Chrome…).</p>`,
      buttons: [{ label: "Réessayer", value: "oui", main: true }, { label: "Menu", value: "non" }],
      numbered: false,
    });
    if (again === "oui") return ensureSenses(extra);
    show("titre");
    return false;
  }
}

// What the camera sees, on the mirror's own scale (0..1 of the visible area).
function onMirror(p) {
  if (!p) return null;
  if (TEST) return p;
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const m = game.mirror;
  const scale = Math.max(m.w / vw, m.h / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  return { x: Math.min(1, Math.max(0, ((m.w - dw) / 2 + p.x * dw) / m.w)), y: Math.min(1, Math.max(0, ((m.h - dh) / 2 + p.y * dh) / m.h)) };
}

// The gesture model's name for each hand action.
const GESTURE_OF = { poing: "Closed_Fist", paume: "Open_Palm", index: "Pointing_Up", victoire: "Victory", pouce: "Thumb_Up", pouce_bas: "Thumb_Down", cornes: "ILoveYou" };

// The face as points on the mirror, in pixels, to draw on it. Test mode has only a nose.
function facePx(f) {
  const fc = f.face;
  if (!fc) return null;
  const pt = (p) => game.at(onMirror(p));
  const top = fc.top ?? { x: fc.x, y: fc.y - 0.17 };
  const chin = fc.chin ?? { x: fc.x, y: fc.y + 0.14 };
  const out = {
    nose: pt(fc),
    top: pt(top),
    chin: pt(chin),
    mouth: pt(fc.mouth ?? { x: fc.x, y: fc.y + 0.07 }),
    cheeks: (fc.cheeks ?? [{ x: fc.x - 0.12, y: fc.y }, { x: fc.x + 0.12, y: fc.y }]).map(pt),
    roll: fc.roll ?? 0,
  };
  out.h = Math.max(30, Math.hypot(out.top[0] - out.chin[0], out.top[1] - out.chin[1]));
  return out;
}

// Where a spell leaves the player: the hand that made the gesture, the mouth, or the colour shown.
function castOrigin(action) {
  const a = ACTIONS[action];
  const f = frameNow();
  if (a.sense === "gestes") {
    const h = f.hands.find((x) => x.gesture === GESTURE_OF[action]) ?? f.hands[0];
    if (h) return game.at(onMirror({ x: h.x, y: h.y }));
  } else if (a.sense === "expressions") {
    const fp = facePx(f);
    if (fp) return action === "yeux" || action === "clin" || action === "sourcils" ? fp.nose : fp.mouth;
  } else if (a.sense === "couleurs") return [game.mirror.x + game.mirror.w / 2, game.mirror.y + game.mirror.h / 2];
  return null;
}

// The look of a blow: flames for fire, a web for webs, claws otherwise.
const strikeStyle = (move) => (/feu|flamme|souffle|jet|fournaise|éruption|magma|enfer/i.test(move?.name ?? "") ? "feu" : /toile/i.test(move?.name ?? "") ? "toile" : "griffe");

// The monster speaks, now and then.
function speak(lines, force = false) {
  const now = performance.now() / 1000;
  if (!force && (now - (S.lastLine ?? -9) < 5 || Math.random() > 0.35)) return;
  S.lastLine = now;
  game.say(Array.isArray(lines) ? lines[Math.floor(Math.random() * lines.length)] : lines, 2.2);
}

// The senses' frame, or in test mode one made from the keyboard.
function frameNow() {
  if (!TEST) return senses.frame;
  const f = emptyFrame();
  f.face = S.test.head ? { ...S.test.head } : null;
  f.blend = {};
  const hold = S.test.hold;
  for (const [a, until] of Object.entries(hold)) {
    if (until < performance.now()) continue;
    if (a.startsWith("doigts")) {
      f.hands.push({ gesture: "None", score: 0.9, fingers: Number(a.slice(6)), x: 0.7, y: 0.6 });
      continue;
    }
    const act = ACTIONS[a];
    if (act.sense === "gestes") f.hands.push({ gesture: GESTURE_OF[a], score: 0.9, fingers: 0, x: 0.7, y: 0.6 });
    if (a === "sourire") f.blend.mouthSmileLeft = f.blend.mouthSmileRight = 0.9;
    if (a === "bouche") f.blend.jawOpen = 0.9;
    if (a === "bisou") f.blend.mouthPucker = 0.9;
    if (a === "clin") f.blend.eyeBlinkLeft = 0.9;
    if (a === "sourcils") f.blend.browInnerUp = 0.9;
    if (a === "yeux") f.blend.eyeBlinkLeft = f.blend.eyeBlinkRight = 0.9;
    if (["rouge", "bleu", "vert", "jaune"].includes(a)) f.colors = { rouge: 0, bleu: 0, vert: 0, jaune: 0, [a]: 0.6 };
  }
  return f;
}

// ---------- title ----------

function renderTitle() {
  music("titre", 0);
  back.setBiome(0);
  const run = S.run;
  const b = $("#b-continuer");
  b.hidden = !run;
  if (run) b.innerHTML = `▶️ Continuer · ${esc(floorName(run.floor))}`;
  $("#b-jouer").textContent = run ? "⚔️ Nouvelle descente" : "⚔️ Descendre";
  $("#b-jouer").classList.toggle("or", !run);
  $("#ames-titre").textContent = `${meta.souls} âme${meta.souls > 1 ? "s" : ""}`;
  const st = meta.stats;
  const daily = meta.daily?.date === store.today();
  $("#b-jour").innerHTML = daily ? `📅 Donjon du jour <small style="font:600 12px var(--corps);opacity:.8">· fait</small>` : "📅 Donjon du jour";
  $("#b-eclair").innerHTML = `⚡ Épreuves éclair${st.bestRafale ? ` <small style="font:600 12px var(--corps);opacity:.8">· record ${st.bestRafale}</small>` : ""}`;
  $("#stats").textContent = st.runs ? `${st.runs} descente${st.runs > 1 ? "s" : ""} · record : ${st.best ? floorName(st.best - 1) : "—"} · ${st.kills} monstres vaincus${st.wins ? ` · ${st.wins} victoire${st.wins > 1 ? "s" : ""}` : ""}` : "Personne n'en est encore revenu.";
}

$("#b-jouer").onclick = async () => {
  await unlockAudio();
  if (S.run) {
    const ok = await panel({ icon: "⚠️", title: "Abandonner ta partie ?", html: `<p>Ta descente en cours (${esc(floorName(S.run.floor))}) sera perdue. Tu gardes les âmes déjà gagnées.</p>`, buttons: [{ label: "Nouvelle descente", value: "oui", main: true }, { label: "Annuler", value: "non" }], numbered: false });
    if (ok !== "oui") return;
    endRun("abandon", { silent: true });
  }
  startRun({ daily: false });
};
$("#b-continuer").onclick = async () => {
  await unlockAudio();
  if (!(await ensureSenses())) return;
  if (!(await calibrate())) return;
  openMap();
};
$("#b-jour").onclick = async () => {
  await unlockAudio();
  const done = meta.daily?.date === store.today();
  const ok = await panel({
    icon: "📅",
    sub: new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }),
    title: "Le Donjon du jour",
    html: `<p>Aujourd'hui, tout le monde descend dans <b>le même donjon</b> : mêmes salles, mêmes monstres, mêmes trésors. Les âmes comptent une fois et demie.</p>${done ? `<p>Ta descente du jour : <b>${esc(meta.daily.result.text)}</b>. Tu peux rejouer pour t'entraîner, mais seule la première compte.</p>` : ""}${S.run ? "<p>⚠️ Ta partie en cours sera abandonnée.</p>" : ""}`,
    buttons: [{ label: "Descendre", value: "oui", main: true, geste: "oui" }, { label: "Retour", value: "non", geste: "non" }],
    numbered: false,
  });
  if (ok !== "oui") return;
  if (S.run) endRun("abandon", { silent: true });
  startRun({ daily: true });
};
$("#b-sanctuaire").onclick = () => {
  unlockAudio();
  renderSanctuary();
  show("sanctuaire");
};
$("#b-livre").onclick = () => {
  unlockAudio();
  renderBook("sorts");
  show("livre");
};
$("#b-aide").onclick = () => {
  unlockAudio();
  show("aide");
};
$("#b-reglages").onclick = () => {
  unlockAudio();
  $("#r-musique").value = meta.settings.music;
  $("#r-sons").value = meta.settings.sfx;
  show("reglages");
};
for (const b of $$(".retour")) b.onclick = () => {
  sfx("clic");
  show(S.backTo ?? "titre");
  S.backTo = null;
};

async function unlockAudio() {
  try {
    await audio.unlock();
    audio.setVolumes({ music: meta.settings.music, sfx: meta.settings.sfx });
  } catch {
    // no sound
  }
}

// ---------- calibration: see the face, then a smile to enter ----------

function calibrate() {
  if (S.calibrated || TEST) {
    S.calibrated = true;
    return Promise.resolve(true);
  }
  S.mode = "calibrage";
  game.setBiome(0);
  S.calib = { seen: 0, smile: 0, step: "visage" };
  show("jeu");
  hud();
  return new Promise((resolve) => {
    S.calib.done = () => {
      S.calibrated = true;
      S.mode = null;
      resolve(true);
    };
  });
}

function stepCalibration(dt, now) {
  const c = S.calib;
  senses.need(["expressions"]);
  const f = frameNow();
  const head = onMirror(f.face);
  if (c.step === "visage") {
    c.seen = head ? c.seen + dt : 0;
    consigne(head ? "Parfait, reste comme ça…" : "Place ton visage dans le miroir, à 40–60 cm<br><small>bien éclairé, le téléphone posé ou tenu à bout de bras</small>");
    if (c.seen > 1) {
      c.step = "sourire";
      sfx("succes");
    }
  } else if (c.step === "sourire") {
    const on = ACTIONS.sourire.level(f) >= 1;
    c.smile = on ? c.smile + dt : Math.max(0, c.smile - dt);
    consigne(`Souris pour entrer dans le donjon 😁<br><small>${on ? "garde ce sourire…" : "un grand sourire"}</small>`);
    if (c.smile > 0.6) {
      c.step = "fini";
      sfx("porte");
      game.burst(game.spots.door[0], game.spots.door[1], "#ffd27a", 40, 220, { glow: true });
      setTimeout(() => c.done(), 700);
    }
  }
  game.setHead(head, dt);
  game.begin(dt);
  game.drawRoom(now, dt, { door: c.step === "fini" ? 1 : c.smile });
  game.drawFigure("🚪", now);
  game.drawMirrorFrame();
  game.drawGear(facePx(f), { relics: S.run?.relics ?? [] }, now);
  game.drawPlayer(head, false, handsOnMirror(f), { face: faceChip(f) });
  game.drawEffects(dt);
}

// ---------- a run ----------

function newRunState({ daily }) {
  const seed = daily ? store.dailySeed() : (Math.random() * 2 ** 31) >>> 0;
  const hp = 6 + upgradeLevel("vie");
  const run = {
    seed,
    daily,
    date: daily ? store.today() : null,
    floor: 0,
    map: gen.makeMap(seed, 0),
    at: null,
    pending: null,
    path: [],
    hp,
    maxHp: hp,
    gold: 20 + 20 * upgradeLevel("bourse"),
    deck: STARTING_DECK.map((id) => ({ id, lvl: 0 })),
    relics: [],
    kills: 0,
    elites: 0,
    bosses: 0,
    rooms: 0,
    eventsSeen: [],
    reroll: upgradeLevel("relance") > 0 ? 1 : 0,
    phoenixUsed: false,
    log: [],
  };
  if (upgradeLevel("heritage")) {
    const r = gen.relicChoice(new Rng(hash(seed, "heritage")), unlocked(), []);
    if (r) gainRelic(run, r);
  }
  return run;
}

async function startRun({ daily }) {
  if (!(await ensureSenses())) return;
  S.run = newRunState({ daily });
  meta.stats.runs++;
  meta.run = S.run;
  saveMeta();
  if (!(await calibrate())) return;
  await floorIntro();
  openMap();
}

function saveRun() {
  meta.run = S.run;
  saveMeta();
}

function gainRelic(run, id) {
  if (!id || run.relics.includes(id)) return;
  run.relics.push(id);
  meta.relicsSeen[id] = true;
  if (id === "coeur") {
    run.maxHp += 2;
    run.hp += 2;
  }
  if (id === "phylactere") {
    run.maxHp += 1;
    run.hp += 1;
  }
  if (id === "masque") {
    run.maxHp = Math.max(1, run.maxHp - 2);
    run.hp = Math.min(run.hp, run.maxHp);
  }
}

const handSize = () => Math.min(4, 3 + (upgradeLevel("main") ? 1 : 0) + (hasRelic("couronne") ? 1 : 0));

async function floorIntro() {
  const run = S.run;
  const b = biomeOf(run.floor);
  back.setBiome(b);
  music("carte", b);
  sfx("escalier");
  if (hasRelic("fiole") && run.floor > 0) run.hp = Math.min(run.maxHp, run.hp + 3);
  const deep = run.floor >= FLOORS;
  await panel({
    icon: ["🕯️", "⚰️", "🌋"][b],
    sub: deep ? `Profondeur ${run.floor - FLOORS + 1}` : `Étage ${run.floor + 1} sur ${FLOORS}`,
    title: floorName(run.floor),
    html: `<p>${deep ? "Les monstres d'en haut sont revenus, plus forts. Jusqu'où iras-tu ?" : BIOMES[b].intro}</p>${run.daily ? `<p class="aide-geste">Donjon du jour · graine ${seedCode(run.seed)}</p>` : ""}`,
    buttons: [{ label: "Descendre", value: "oui", main: true, geste: "oui" }],
    numbered: false,
  });
}

// ---------- the map ----------

function openMap() {
  S.mode = null;
  S.combat = null;
  show("carte");
  back.setBiome(biomeOf(S.run.floor));
  music("carte");
  renderMap();
  // A room left half-way (reload) starts again.
  if (S.run.pending) {
    const room = gen.findRoom(S.run.map, S.run.pending);
    if (room) setTimeout(() => enterRoom(room), 300);
  }
}

function renderMap() {
  const run = S.run;
  if (!run) return;
  $("#carte-titre").textContent = floorName(run.floor);
  $("#carte-infos").innerHTML = `<span>❤️ ${run.hp}/${run.maxHp}</span><span>💰 ${run.gold}</span><span>🃏 ${run.deck.length}</span>${run.daily ? "<span>📅</span>" : ""}`;
  $("#reliques").innerHTML = run.relics.map((id) => `<button type="button" data-relique="${id}" aria-label="${esc(RELIC[id].name)}">${RELIC[id].icon}</button>`).join("");
  const W = Math.min($("#carte-scroll").clientWidth || window.innerWidth, 560);
  const gap = 96;
  const margin = 50;
  const H = margin * 2 + gap * ROWS + 30;
  const svg = $("#carte-svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.style.height = `${H}px`;
  svg.style.maxWidth = "560px";
  svg.style.margin = "0 auto";
  const pos = (room) => {
    const jit = new Rng(hash(run.seed, run.floor, room.id));
    const x = room.type === "boss" ? W / 2 : margin + (room.col * (W - margin * 2)) / 4 + jit.range(-12, 12);
    const y = H - margin - room.row * gap - (room.type === "boss" ? 20 : jit.range(-10, 10));
    return [x, y];
  };
  const next = new Set(gen.nextRooms(run.map, run.at).map((r) => r.id));
  const done = new Set(run.path);
  let out = "";
  // Paths first, under the rooms.
  for (const row of run.map.rows) {
    for (const room of row) {
      const [x1, y1] = pos(room);
      for (const n of room.next) {
        const to = gen.findRoom(run.map, n);
        const [x2, y2] = pos(to);
        const walked = done.has(room.id) && (done.has(n) || run.pending === n);
        out += `<path class="chemin${walked ? " fait" : ""}" d="M${x1},${y1} Q${(x1 + x2) / 2 + (x2 - x1) * 0.1},${(y1 + y2) / 2} ${x2},${y2}"/>`;
      }
    }
  }
  const order = [...next].map((id) => gen.findRoom(run.map, id)).sort((a, b) => a.col - b.col);
  const lantern = hasRelic("lanterne");
  for (const row of run.map.rows) {
    for (const room of row) {
      const [x, y] = pos(room);
      const r = room.type === "boss" ? 34 : 24;
      const avail = next.has(room.id);
      const k = avail ? order.indexOf(room) + 1 : 0;
      const cls = ["salle", avail ? "dispo" : "", done.has(room.id) ? "passee" : "", room.id === run.at ? "ici" : "", !avail && !done.has(room.id) ? "loin" : ""].join(" ");
      let peek = "";
      if (lantern && !done.has(room.id) && (room.type === "combat" || room.type === "elite")) peek = gen.encounter(run.seed, run.floor, room.id, room.type).map((m) => m.def.icon).join("");
      if (lantern && !done.has(room.id) && room.type === "mystere") peek = EVENT[gen.eventFor(run.seed, run.floor, room.id, run.eventsSeen)].icon;
      out += `<g class="${cls}" data-salle="${room.id}" ${avail && k <= 4 ? `data-geste="${k}"` : ""}>
        <circle class="fond" cx="${x}" cy="${y}" r="${r}"/>
        <text class="ic" x="${x}" y="${y + 1}" font-size="${room.type === "boss" ? 30 : 22}">${room.type === "boss" ? bossIcon() : ROOMS[room.type].icon}</text>
        ${avail && k <= 4 && senses.running ? `<circle class="n" cx="${x - r + 2}" cy="${y - r + 2}" r="11"/><text class="n" x="${x - r + 2}" y="${y - r + 3}">${k}</text>` : ""}
        ${peek ? `<text class="ap" x="${x}" y="${y + r + 14}" font-size="13">${peek}</text>` : ""}
      </g>`;
    }
  }
  svg.innerHTML = out;
  $("#legende").innerHTML = Object.entries(ROOMS).map(([, r]) => `<span>${r.icon} <b>${r.name}</b></span>`).join("");
  // Scroll to where the player is.
  const scroller = $("#carte-scroll");
  const at = run.at ? gen.findRoom(run.map, run.at) : null;
  const targetY = at ? pos(at)[1] : H;
  scroller.scrollTop = Math.max(0, targetY - scroller.clientHeight * 0.65);
}

function bossIcon() {
  const b = MONSTERS.find((m) => m.biome === biomeOf(S.run.floor) && m.tier === "boss");
  return b?.icon ?? "👑";
}

$("#carte-svg").addEventListener("click", (e) => {
  const g = e.target.closest(".salle.dispo");
  if (!g) return;
  const room = gen.findRoom(S.run.map, g.dataset.salle);
  if (room) {
    sfx("clic");
    enterRoom(room);
  }
});
$("#reliques").addEventListener("click", (e) => {
  const b = e.target.closest("[data-relique]");
  if (!b) return;
  const r = RELIC[b.dataset.relique];
  panel({ icon: r.icon, title: r.name, html: `<p style="text-align:center">${r.text}</p>`, buttons: [{ label: "OK", value: "ok", main: true, geste: "oui" }], numbered: false });
});
$("#b-deck").onclick = () => showDeck();
$("#b-pause-carte").onclick = () => pause();

async function showDeck() {
  sfx("page");
  const run = S.run;
  await panel({
    icon: "📖",
    title: "Ton grimoire",
    sub: `${run.deck.length} sorts`,
    cards: run.deck.map((c) => ({ id: c.id, lvl: c.lvl, value: "x", disabled: false })),
    buttons: [{ label: "Fermer", value: "ok", main: true, geste: "oui" }],
    numbered: false,
  });
}

// ---------- rooms ----------

// A short fade to black, to go from one place to another.
async function fade(fn) {
  const f = $("#fondu");
  f.classList.add("on");
  await sleep(350);
  await fn();
  await sleep(60);
  f.classList.remove("on");
}

async function enterRoom(room) {
  const run = S.run;
  run.pending = room.id;
  saveRun();
  sfx("pas");
  if (!TEST) {
    const f = $("#fondu");
    f.classList.add("on");
    await sleep(380);
    setTimeout(() => f.classList.remove("on"), 80);
  }
  switch (room.type) {
    case "combat":
    case "elite":
    case "boss":
      return startCombat(room);
    case "mystere":
      return startEvent(room);
    case "epreuve":
      return startTrial(room);
    case "tresor":
      return startTreasure(room);
    case "marchand":
      return openShop(room);
    case "camp":
      return openCamp(room);
  }
}

// The room is done: back to the map, or down to the next floor after a boss.
async function leaveRoom(room) {
  const run = S.run;
  if (!run) return;
  run.at = room.id;
  run.pending = null;
  run.path.push(room.id);
  run.rooms++;
  run.log.push(ROOMS[room.type].icon);
  S.mode = null;
  S.challenge = null;
  S.figure = null;
  if (room.type === "boss") {
    run.floor++;
    meta.stats.best = Math.max(meta.stats.best, run.floor + 1);
    if (run.floor === FLOORS && !run.won) {
      run.won = true;
      meta.stats.wins++;
      saveMeta();
      music("victoire");
      sfx("victoire");
      const v = await panel({
        icon: "🏆",
        sub: "Le Dragon est tombé",
        title: "Victoire !",
        html: `<p>Le donjon sous ta maison est purifié… pour l'instant. Mais l'escalier continue de descendre, dans le noir.</p><p>Tu peux remonter avec tes âmes, ou continuer dans <b>les Profondeurs</b> : plus de monstres, plus forts, et des âmes en plus.</p>`,
        buttons: [{ label: "Continuer à descendre", value: "oui", main: true, geste: "oui" }, { label: "Remonter", value: "non", geste: "non" }],
        numbered: false,
      });
      if (v !== "oui") return endRun("victoire");
    }
    run.map = gen.makeMap(run.seed, run.floor);
    run.at = null;
    run.path = [];
    run.reroll = upgradeLevel("relance") > 0 ? 1 : 0;
    saveRun();
    await floorIntro();
  }
  saveRun();
  if (TEST) openMap();
  else fade(openMap);
}

// ---------- combat ----------

function startCombat(room) {
  const run = S.run;
  const tutorial = !meta.tutorial && run.floor === 0 && run.rooms === 0;
  const monsters = tutorial ? gen.tutorialMonster() : gen.encounter(run.seed, run.floor, room.id, room.type);
  beginFight(room, monsters, { tutorial, kind: room.type });
}

function beginFight(room, monsters, { tutorial = false, kind = "combat" } = {}) {
  const run = S.run;
  $("#jeu").classList.remove("mort");
  S.room = room;
  S.fightKind = kind;
  S.tuto = tutorial ? { step: 0 } : null;
  S.combat = new Combat({ monsters, player: run, rng: new Rng(hash(run.seed, "combat", run.floor, room.id, run.rooms)), handSize: handSize(), tutorial });
  for (const m of monsters) seeMonster(m.id);
  saveMeta();
  S.mode = "combat";
  S.faceGoneSince = null;
  S.later = [];
  game.setBiome(biomeOf(run.floor));
  game.anim = { hit: 0, lunge: 0, dying: 0, enter: 0, hpTrail: 1, hpShown: 1, roar: 0 };
  $("#cartes").innerHTML = "";
  show("jeu");
  layout();
  hud();
  const m = S.combat.m;
  music(kind === "boss" ? "boss" : kind === "elite" ? "elite" : "combat");
  try {
    audio.intensity(0);
    audio.danger(run.hp <= 2);
  } catch {
    // no sound
  }
  if (kind === "boss" || kind === "elite") {
    sfx("rugissement");
    game.shake(kind === "boss" ? 12 : 6);
  }
  later(1.4, () => {
    if (S.combat?.m === m && (kind === "boss" || Math.random() < 0.6)) speak(LINES[m.id] ?? LINES.entree, true);
  });
  banner(m.name, kind === "boss" ? "Le maître de l'étage" : kind === "elite" ? `Élite${S.combat.affixes.length ? " · " + S.combat.affixes.map((a) => a.name).join(", ") : ""}` : S.combat.affixes.map((a) => `${a.icon} ${a.name}`).join(" ") || null, 2.2);
}

function banner(text, sub = null, seconds = 2) {
  S.banner = { text, sub, until: performance.now() / 1000 + seconds, seconds };
}

let consigneText = "";
function consigne(html, alert = false) {
  html = fr(html);
  const c = $("#consigne");
  if (html !== consigneText) {
    c.innerHTML = html;
    consigneText = html;
  }
  c.classList.toggle("alerte", alert);
}

function hud() {
  const run = S.mode === "rafale" && S.rafaleFor === "arcade" ? null : S.run;
  if (!run) {
    $("#hud-vie").textContent = "";
    $("#hud-lieu").textContent = "";
    $("#hud-or").textContent = "";
    return;
  }
  const shield = S.mode === "combat" && S.combat ? S.combat.shield : 0;
  const hearts = run.maxHp <= 10 ? "❤️".repeat(Math.max(0, run.hp)) + "🖤".repeat(Math.max(0, run.maxHp - run.hp)) : `❤️ ${run.hp}/${run.maxHp}`;
  $("#hud-vie").textContent = hearts + (shield ? " " + "🛡️".repeat(shield) : "");
  $("#hud-lieu").textContent = S.mode === "calibrage" ? "" : `${floorName(run.floor)} · salle ${Math.min(ROWS + 1, (S.room?.row ?? 0) + 1)}`;
  $("#hud-or").textContent = `💰 ${run.gold}`;
}

// The cards in hand, kept in step with the combat.
function renderCards() {
  const c = S.combat;
  if (!c) return;
  const box = $("#cartes");
  if (box.children.length !== c.hand.length) box.innerHTML = c.hand.map(() => '<div class="vide"></div>').join("");
  c.hand.forEach((card, i) => {
    const el = box.children[i];
    const uid = card ? String(card.uid) : "";
    if (el.dataset.uid === "lance" && !card && performance.now() < Number(el.dataset.until)) return;
    if (el.dataset.uid !== uid) {
      const html = card ? cardHtml(card.id, card.lvl, { slot: i }) : '<div class="vide"></div>';
      const tmp = document.createElement("div");
      tmp.innerHTML = html;
      const fresh = tmp.firstElementChild;
      fresh.dataset.uid = uid;
      box.replaceChild(fresh, el);
    }
    const now = box.children[i];
    if (card) {
      now.classList.toggle("attend", !card.armed);
      now.classList.toggle("charge", card.progress > 0.05);
      now.style.setProperty("--p", (card.progress ?? 0).toFixed(3));
    }
  });
}

function cardCenter(slot) {
  const el = $("#cartes").children[slot];
  if (!el) return [game.mirror.x + game.mirror.w / 2, game.mirror.y + game.mirror.h - 60];
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 3];
}

// The actions the fight needs to read: the cards in hand, and the monster's tricks.
function watched(c) {
  const set = new Set(c.hand.filter(Boolean).map((card) => SPELL[card.id].action));
  set.add("sourire");
  set.add("yeux");
  if (c.m.mimic) set.add(c.m.mimic);
  return set;
}

function hintOnce(id, html) {
  if (meta.hints[id]) return;
  meta.hints[id] = true;
  saveMeta();
  S.hint = { html, until: performance.now() / 1000 + 5 };
}

function stepCombat(dt, now) {
  const c = S.combat;
  const f = frameNow();
  const actions = watched(c);
  const sensesNeeded = new Set(["expressions"]);
  for (const a of actions) sensesNeeded.add(ACTIONS[a].sense);
  senses.need(sensesNeeded);
  const head = onMirror(f.face);
  // No face: the fight waits (a blow cannot be dodged by someone the game cannot see).
  let paused = false;
  if (!head && !TEST) {
    S.faceGoneSince ??= now;
    paused = now - S.faceGoneSince > 0.7;
  } else S.faceGoneSince = null;
  const levels = {};
  for (const a of actions) levels[a] = ACTIONS[a].level(f);
  const ev = paused || c.over ? [] : c.update(dt, { head, levels });
  for (const e of ev) onCombatEvent(e, now);
  // Hints for cards seen for the first time.
  for (const card of c.hand) {
    if (!card) continue;
    const a = ACTIONS[SPELL[card.id].action];
    if (a.sense === "couleurs") hintOnce("couleurs", `Carte de couleur ${a.icon} : montre un objet de cette couleur <b>tout près</b> de la caméra.`);
    if (SPELL[card.id].action === "yeux") hintOnce("yeux", "😌 Ferme les yeux une seconde pour lancer ce sort.");
  }
  // Instruction line.
  const intent = c.intent();
  if (paused) consigne("Je ne te vois plus 👀<br><small>remets ton visage dans le miroir</small>", true);
  else if (S.tuto) tutorial(intent);
  else if (intent) consigne(intentText(intent, levels), !!intent.zone || intent.move.kind === "regard");
  else if (S.hint && S.hint.until > now) consigne(S.hint.html);
  else consigne("");
  // Draw.
  game.setHead(head, dt);
  game.begin(dt);
  game.drawRoom(now, dt);
  game.drawMonster(c.m, intent, now, dt);
  game.drawMonsterHud(c.m, intent, c.affixes, dt);
  game.drawSpeech(now);
  game.drawMirrorFrame(intent?.zone ? "#ff6b5b" : "#e8c170", { danger: S.run.hp <= 2, now });
  game.drawZones(intent, now);
  game.drawGear(facePx(f), { relics: S.run.relics, shield: c.shield, crit: c.crit, parry: c.parry }, now);
  const colorWanted = c.hand.filter(Boolean).map((card) => SPELL[card.id].action).filter((a) => ACTIONS[a].sense === "couleurs");
  if (colorWanted.length) game.drawColorPatch(f.colors, colorWanted);
  game.drawPlayer(head, intent?.zone ? inZone(head, intent.zone) : false, handsOnMirror(f), { face: faceChip(f) });
  if (intent && intent.move.kind === "soleil" && intent.state === "maintien" && head) {
    const [x, y] = game.at(head);
    const ctx = game.ctx;
    ctx.strokeStyle = intent.failed ? "#ff5a4f" : "#ffe066";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.arc(x, y, 0.07 * game.mirror.w, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  runLater(now);
  game.drawEffects(dt);
  drawBanner(now);
  S.flash.k = Math.max(0, S.flash.k - dt * 2.5);
  game.drawFlash(S.flash.color, S.flash.k);
  renderCards();
}

function drawBanner(now) {
  const b = S.banner;
  if (!b) return;
  const left = b.until - now;
  if (left <= 0) {
    S.banner = null;
    return;
  }
  game.drawBanner(b.text, b.sub, Math.min(1, left * 2, (b.seconds - left) * 4));
}

function runLater(now) {
  if (!S.later.length) return;
  const due = S.later.filter((l) => l.at <= now);
  S.later = S.later.filter((l) => l.at > now);
  for (const l of due) l.fn();
}
const later = (seconds, fn) => S.later.push({ at: performance.now() / 1000 + seconds, fn });

// The hand gestures the AI sees, as chips on the mirror.
const GESTURE_ICON = { Closed_Fist: "✊", Open_Palm: "✋", Pointing_Up: "☝️", Victory: "✌️", Thumb_Up: "👍", Thumb_Down: "👎", ILoveYou: "🤟" };
function handsOnMirror(f) {
  return f.hands.map((h) => ({ ...onMirror({ x: h.x, y: h.y }), label: GESTURE_ICON[h.gesture] ?? "🖐️", on: h.gesture !== "None" && h.score > 0.5 }));
}

// The strongest expression, to show the player the AI reads their face.
function faceChip(f) {
  let best = null;
  let level = 0.75;
  for (const a of ["sourire", "bouche", "bisou", "clin", "sourcils", "yeux"]) {
    const l = ACTIONS[a].level(f);
    if (l > level) {
      level = l;
      best = a;
    }
  }
  return best ? ACTIONS[best].icon : null;
}

function intentText(intent, levels) {
  const mv = intent.move;
  switch (mv.kind) {
    case "regard":
      return `👁️ ${mv.name}<br><small>ferme les yeux avant qu'il frappe !</small>`;
    case "soleil":
      return intent.state === "maintien" ? `🗿 SOLEIL ! Ne bouge plus la tête !` : `🗿 ${mv.name}<br><small>prépare-toi à ne plus bouger</small>`;
    case "rire":
      return intent.state === "maintien" ? "😐 Ne souris surtout pas !" : `😐 ${mv.name}<br><small>il va te maudire : ne souris pas</small>`;
    case "imite": {
      const a = ACTIONS[intent.mimic];
      const ok = (levels[intent.mimic] ?? 0) >= 1;
      return `Imite-le vite : ${a.icon} <b>${a.label}</b>${ok ? " ✅" : ""}`;
    }
    case "soin":
      return `💚 ${mv.name}<br><small>étourdis-le ou gèle-le pour l'arrêter</small>`;
    case "garde":
      return `🛡️ ${mv.name}`;
    default:
      if (!intent.zone) return `⚠️ ${mv.name}…`;
      return `⚠️ ${mv.name} ${ZONES[intent.zone].label} : <b>${ZONES[intent.zone].safe} !</b>`;
  }
}

function tutorial(intent) {
  const t = S.tuto;
  const c = S.combat;
  if (t.step === 0) {
    consigne("Fais le geste d'une carte pour lancer son sort<br><small>essaie ✊ : ferme le poing devant la caméra</small>");
    if (c.casts > 0) t.step = 1;
  } else if (t.step === 1) {
    if (intent?.zone) consigne(`Le rat attaque ${ZONES[intent.zone].label} ! <b>${ZONES[intent.zone].safe}</b><br><small>sors ta tête de la zone rouge avant la fin du cercle</small>`, true);
    else consigne("Bravo ! Attention, il va attaquer…<br><small>quand une zone rouge apparaît, bouge la tête</small>");
    if (c.dodges > 0) t.step = 2;
    else if (c.hitsTaken > 0) t.step = 3;
  } else if (t.step === 2) {
    consigne(intent?.zone ? `<b>${ZONES[intent.zone].safe} !</b>` : "Esquivé ! Lance tes sorts et esquive ses coups.");
  } else {
    consigne(intent?.zone ? `<b>${ZONES[intent.zone].safe} !</b>` : "Aïe ! La prochaine fois, sors vite ta tête de la zone rouge.");
    if (c.dodges > 0) t.step = 2;
  }
}

const FX_SOUND = { epee: "sort_epee", eclair: "sort_eclair", bouclier: "sort_bouclier", soin: "sort_soin", rugissement: "sort_vent", feu: "sort_feu", glace: "sort_glace", ronces: "sort_poison", lumiere: "sort_lumiere", ombre: "sort_ombre", charme: "sort_charme", visee: "succes" };
const STATUS_TEXT = { gel: ["Gelé !", "#9fe3ff"], etourdi: ["Étourdi !", "#ffe066"], brulure: ["Brûle !", "#ff9a4d"], poison: ["Empoisonné !", "#7ee05a"] };

function onCombatEvent(e, now) {
  const c = S.combat;
  const run = S.run;
  const box = game.monsterBox ?? { x: game.room.x + game.room.w / 2, y: game.room.y + game.room.h * 0.6, top: game.room.y + game.room.h * 0.3 };
  switch (e.type) {
    case "pioche":
      sfx("carte", { gain: 0.5 });
      seeSpell(e.card.id);
      break;
    case "sort": {
      const el = $("#cartes").children[e.slot];
      if (el) {
        // The card flies off before its slot empties.
        el.classList.add("lance");
        el.dataset.uid = "lance";
        el.dataset.until = performance.now() + 350;
      }
      sfx(FX_SOUND[e.spell.fx] ?? "clic");
      // The spell leaves from the hand that made the gesture, or the mouth.
      const color = ELEMENTS[e.spell.element].color;
      const from = castOrigin(e.spell.action) ?? cardCenter(e.slot);
      game.castFlash(from[0], from[1], color);
      if (e.effect.dmg || e.effect.stun || e.effect.curse || e.effect.charm) game.spell(e.spell.fx, from, [box.x, box.y], color);
      if (e.effect.shield || e.effect.parry) game.shieldPulse();
      if (e.effect.crit) game.text(box.x, box.top, "🎯", { font: "emoji", size: 40, life: 1 });
      if (e.effect.bless) game.text(game.mirror.x + game.mirror.w / 2, game.mirror.y + 90, `+${e.effect.bless} dégâts`, { color: "#ffe9a8", size: 22 });
      if (e.effect.heal) {
        const fp = facePx(frameNow());
        const [hx, hy] = fp ? fp.nose : game.at({ x: 0.5, y: 0.5 });
        for (let i = 0; i < 26; i++) game.particle({ x: hx + (Math.random() - 0.5) * 120, y: hy + 40 + Math.random() * 60, vx: 0, vy: -60 - Math.random() * 60, life: 1.1, size: 4, color: Math.random() < 0.5 ? "#5fe0a0" : "#c8ffd8", glow: true });
      }
      if (S.tuto && c.casts === 1) toast("Bien joué ! ✨");
      break;
    }
    case "degats": {
      // Bolts take a moment to fly; slashes and lightning are instant.
      const flying = ["feu", "glace", "ombre", "ronces", "charme", "rugissement", "visee", "soin"].includes(SPELL[e.source]?.fx);
      later(flying ? 0.42 : 0.05 + (e.hit ?? 0) * 0.12, () => {
        game.anim.hit = 1;
        const x = box.x + (Math.random() - 0.5) * 60;
        const y = box.top + 20;
        if (e.blocked) {
          game.text(x, y, "Bloqué", { color: "#b8c4d8", size: 20 });
          sfx("bloque", { gain: 0.6 });
          return;
        }
        const color = e.crit ? "#ffe066" : ELEMENTS[e.element]?.color ?? "#fff";
        game.text(x, y, `${e.amount}`, { color, size: e.crit ? 44 : e.source === "brulure" || e.source === "poison" ? 18 : 32 });
        if (e.crit) {
          game.text(box.x, y - 36, "CRITIQUE !", { color: "#ffe066", size: 20 });
          game.shake(8);
          sfx("critique");
        } else if (e.source !== "brulure" && e.source !== "poison") sfx("coup", { gain: 0.8 });
        if (e.weak && e.hit === 0) game.text(box.x, y - 58, "Faiblesse !", { color: "#ffb36b", size: 16, font: '"Alegreya Sans", sans-serif' });
        if (e.resist && e.hit === 0) game.text(box.x, y - 58, "Il résiste…", { color: "#b8c4d8", size: 16, font: '"Alegreya Sans", sans-serif' });
        if (e.source !== "poison" && e.source !== "brulure") game.burst(box.x, box.y, color, 14, 220, { glow: true });
        const m = c.m;
        if (m.hp > 0 && m.hp / m.maxHp < 0.3 && !m.saidLow) {
          m.saidLow = true;
          speak(LINES.faible, true);
        }
      });
      break;
    }
    case "annonce":
      sfx("telegraphe", { pan: e.zones?.[0] === "gauche" ? -0.6 : e.zones?.[0] === "droite" ? 0.6 : 0 });
      break;
    case "coup": {
      game.anim.lunge = 1;
      const style = strikeStyle(e.move);
      if (style === "feu") game.fireZone(e.zone, e.result === "touche" ? 1.2 : 0.7);
      else game.slash(e.zone, e.result === "touche");
      if (e.result === "touche") {
        game.hurt(style, facePx(frameNow()), e.zone);
        speak(LINES.touche);
      } else if (e.result === "esquive") speak(LINES.esquive);
      const head = onMirror(frameNow().face) ?? { x: 0.5, y: 0.5 };
      const [hx, hy] = game.at(head);
      const say = { esquive: ["Esquivé !", "#5fe0a0", "esquive"], bloque: ["Bloqué !", "#9cc4ff", "bloque"], charme: ["Raté ! 💗", "#ff9ccf", "sort_charme"], pare: ["Paré !", "#9cc4ff", "bloque"], chat: ["Le chat t'a sauvé ! 🐈‍⬛", "#e8c170", "esquive"], renvoye: ["Renvoyé ! 🔮", "#cdb8ff", "bloque"] }[e.result];
      if (say) {
        game.text(hx, hy - 30, say[0], { color: say[1], size: 24 });
        sfx(say[2]);
        if (e.result === "bloque" || e.result === "pare") game.shieldPulse();
      }
      break;
    }
    case "blesse":
      sfx("touche");
      game.shake(12);
      S.flash = { color: "#ff1a1a", k: 1 };
      $("#hud-vie").classList.remove("choc");
      void $("#hud-vie").offsetWidth;
      $("#hud-vie").classList.add("choc");
      navigator.vibrate?.(90);
      {
        const [hx, hy] = game.at(onMirror(frameNow().face) ?? { x: 0.5, y: 0.5 });
        game.text(hx, hy - 30, `−${e.amount} ❤️`, { color: "#ff6b6b", size: 26 });
      }
      try {
        audio.danger(run.hp <= 2);
      } catch {
        // no sound
      }
      break;
    case "vol":
      run.gold = Math.max(0, run.gold - e.gold);
      game.text(game.mirror.x + game.mirror.w / 2, game.mirror.y + 90, `Il t'a volé ${e.gold} or !`, { color: "#e8c170", size: 20 });
      break;
    case "soin":
      if (e.amount > 0) {
        const [hx, hy] = game.at({ x: 0.5, y: 0.35 });
        game.text(hx, hy, `+${e.amount} ❤️`, { color: "#5fe0a0", size: 26 });
        S.flash = { color: "#3fd18b", k: 0.5 };
      }
      try {
        audio.danger(run.hp <= 2);
      } catch {
        // no sound
      }
      break;
    case "bouclier":
      sfx("sort_bouclier");
      break;
    case "soin_monstre":
      game.text(box.x + 40, box.top + 10, `+${e.amount}`, { color: "#7ee05a", size: 22 });
      break;
    case "garde":
      game.text(box.x, box.top, `+${e.amount} 🛡️`, { color: "#b8c4d8", size: 22 });
      sfx("bloque");
      break;
    case "special": {
      const [hx, hy] = game.at(onMirror(frameNow().face) ?? { x: 0.5, y: 0.5 });
      const msg = {
        "imite:reussi": ["Bien imité !", "#5fe0a0", "succes"],
        "imite:rate": ["Pas assez vite…", "#ff8c8c", "echec"],
        "regard:reussi": ["Tu n'as pas regardé !", "#5fe0a0", "succes"],
        "regard:rate": ["Pétrifié !", "#ff8c8c", "echec"],
        "soleil:debut": ["SOLEIL !", "#ffe066", "telegraphe"],
        "soleil:reussi": ["Pas bougé !", "#5fe0a0", "succes"],
        "soleil:rate": ["Tu as bougé !", "#ff8c8c", "echec"],
        "rire:debut": ["Ne souris pas…", "#ffe066", "soupir"],
        "rire:reussi": ["Impassible !", "#5fe0a0", "succes"],
        "rire:rate": ["Tu as souri !", "#ff8c8c", "echec"],
      }[`${e.kind}:${e.result}`];
      if (msg) {
        game.text(hx, hy - 30, msg[0], { color: msg[1], size: 24 });
        sfx(msg[2]);
      }
      break;
    }
    case "interrompu":
      game.text(box.x, box.top - 10, "Interrompu !", { color: "#ffe066", size: 22 });
      sfx("succes");
      break;
    case "statut": {
      const [text, color] = STATUS_TEXT[e.status] ?? [];
      if (text) game.text(box.x + 50, box.top + 30, text, { color, size: 17, font: '"Alegreya Sans", sans-serif' });
      break;
    }
    case "phase":
      banner(e.text, null, 2.2);
      sfx("rugissement");
      game.shake(14);
      game.anim.roar = 1;
      // The boss casts a curse: a short burst of micro-défis to resist it.
      later(1.8, () => bossInterlude());
      try {
        audio.intensity(Math.min(1, 0.5 + 0.25 * c.m.phase));
      } catch {
        // no sound
      }
      break;
    case "mort":
      sfx("mort_monstre");
      game.burst(box.x, box.y, "#ffffff", 30, 260, { glow: true, life: 0.9 });
      game.burst(box.x, box.y, "#b48cff", 20, 120, { glow: true, life: 1.4 });
      game.text(box.x, box.top, "✨ 🔮", { font: "emoji", size: 30, life: 1.4, vy: -60 });
      seeMonster(e.monster.id, true);
      run.kills++;
      meta.stats.kills++;
      if (e.monster.def.tier === "elite") run.elites++;
      if (e.monster.def.tier === "boss") {
        run.bosses++;
        meta.stats.bossKills++;
      }
      saveMeta();
      break;
    case "suivant":
      game.anim = { ...game.anim, enter: 0, dying: 0, hpTrail: 1 };
      banner(e.monster.name, "En voilà un autre !", 1.6);
      seeMonster(e.monster.id);
      later(1.3, () => speak(LINES[e.monster.id] ?? LINES.entree, true));
      break;
    case "renaissance":
      banner("La plume de phénix brûle…", "Tu reviens à la vie !", 2.4);
      S.flash = { color: "#ffb347", k: 1 };
      sfx("relique");
      break;
    case "victoire":
      later(1.1, () => winFight());
      break;
    case "defaite":
      sfx("defaite");
      S.flash = { color: "#000000", k: 1 };
      $("#jeu").classList.add("mort");
      later(1.6, () => endRun("mort"));
      break;
  }
  hud();
}

async function winFight() {
  const run = S.run;
  const room = S.room;
  const kind = S.fightKind;
  S.mode = "apres";
  meta.tutorial = true;
  if (hasRelic("gigot")) run.hp = Math.min(run.maxHp, run.hp + 1);
  try {
    audio.danger(false);
    audio.intensity(0);
  } catch {
    // no sound
  }
  sfx("victoire");
  const rng = new Rng(hash(run.seed, "butin", run.floor, room.id, run.rooms));
  const gold = Math.round(gen.goldFor(kind === "mimique" ? "elite" : kind, run.floor, rng) * (hasRelic("aimant") ? 1.3 : 1));
  run.gold += gold;
  const lines = [`<span class="gain or">+${gold} or</span>`];
  if (hasRelic("gigot")) lines.push('<span class="gain vie">+1 PV (gigot)</span>');
  // Elites and mimics give a relic; bosses their trophy, and some rest.
  let relic = null;
  if (kind === "elite" || kind === "mimique") relic = gen.relicChoice(rng, unlocked(), run.relics);
  if (kind === "boss") {
    relic = gen.bossTrophy(S.combat.m.id);
    const heal = Math.ceil((run.maxHp - run.hp) / 2);
    run.hp += heal;
    if (heal) lines.push(`<span class="gain vie">+${heal} PV</span>`);
  }
  if (relic) {
    gainRelic(run, relic);
    sfx("relique");
  }
  saveRun();
  if (relic) {
    await panel({
      icon: RELIC[relic].icon,
      sub: kind === "boss" ? "Trophée" : "Relique",
      title: RELIC[relic].name,
      html: `<p style="text-align:center">${RELIC[relic].text}</p><div class="gains">${lines.join("")}</div>`,
      buttons: [{ label: "Prendre", value: "ok", main: true, geste: "oui" }],
      numbered: false,
    });
    lines.length = 0;
  }
  await chooseSpell({ rareChance: kind === "boss" ? 0.6 : kind === "elite" ? 0.35 : 0.12, head: lines.length ? `<div class="gains">${lines.join("")}</div>` : "", title: "Victoire !" });
  leaveRoom(room);
}

// Pick one spell among a few (or skip). Returns the spell id or null.
async function chooseSpell({ rareChance = 0.12, head = "", title = "Un nouveau sort", onlyRare = false } = {}) {
  const run = S.run;
  const count = hasRelic("de") ? 4 : 3;
  let salt = 0;
  for (;;) {
    const rng = new Rng(hash(run.seed, "sorts", run.floor, run.rooms, salt));
    const ids = gen.spellChoices(rng, unlocked(), count, { rareChance: onlyRare ? 1 : rareChance });
    ids.forEach(seeSpell);
    const buttons = [{ label: "Passer", value: "passer", geste: "non" }];
    if (run.reroll > 0) buttons.unshift({ label: "🔄 Relancer", value: "relancer" });
    const v = await panel({ icon: "📜", title, sub: "Choisis un sort pour ton grimoire", html: head, cards: ids.map((id, i) => ({ id, value: i })), buttons, numbered: true });
    if (v === "relancer") {
      run.reroll--;
      salt++;
      continue;
    }
    if (typeof v === "number" && ids[v]) {
      run.deck.push({ id: ids[v], lvl: 0 });
      sfx("page");
      saveRun();
      return ids[v];
    }
    return null;
  }
}

// ---------- events ----------

async function startEvent(room) {
  const run = S.run;
  const id = gen.eventFor(run.seed, run.floor, room.id, run.eventsSeen);
  const ev = EVENT[id];
  run.eventsSeen.push(id);
  S.room = room;
  music("evenement");
  const rng = new Rng(hash(run.seed, "evt", run.floor, room.id));
  const choices = ev.choices.map((c, i) => ({ label: c.label, value: i, disabled: (c.needGold ?? 0) > run.gold }));
  const v = await panel({ icon: ev.icon, sub: "Mystère", title: ev.name, html: `<p>${ev.text}</p>`, choices });
  const choice = ev.choices[v ?? ev.choices.length - 1];
  let result;
  if (choice.test) {
    if (choice.test === "objet" && !(await ensureSenses(["objets"]))) result = "lose";
    else result = await runChallenge(ev, choice, rng);
    const effect = result === "win" ? choice.win : choice.lose;
    sfx(result === "win" ? "succes" : "echec");
    await applyEffect(effect, rng, { title: result === "win" ? "Réussi !" : "Raté…", icon: result === "win" ? "✨" : "💨" });
  } else await applyEffect(choice.effect ?? {}, rng, { title: ev.name, icon: ev.icon, quiet: !Object.keys(choice.effect ?? {}).length });
  leaveRoom(room);
}

function runChallenge(ev, choice, rng) {
  S.challenge = makeChallenge(choice, rng);
  S.figure = ev.figure ?? ev.icon;
  S.mode = "defi";
  S.room = S.room ?? null;
  game.setBiome(biomeOf(S.run.floor));
  show("jeu");
  layout();
  hud();
  return new Promise((resolve) => {
    S.challenge.resolve = resolve;
  });
}

function stepChallenge(dt, now) {
  const ch = S.challenge;
  const f = frameNow();
  senses.need(ch.senses);
  const head = onMirror(f.face);
  const result = ch.result ?? ch.update(dt, f, head);
  if (ch.passed) {
    ch.passed = false;
    sfx("succes");
  }
  const left = ch.left > 0 && ch.left < 999 ? ` · ⏳ ${Math.ceil(ch.left)} s` : "";
  const bar = `<div style="height:5px;border-radius:3px;margin-top:6px;background:linear-gradient(90deg,#ffe39a ${Math.round(ch.progress * 100)}%,rgba(255,255,255,.15) 0)"></div>`;
  const seen = ch.seen ? `<br><small>L'IA voit : ${esc(ch.seen)}</small>` : "";
  consigne(`${ch.title}${left ? `<small>${left}</small>` : ""}${seen}${bar}`);
  game.setHead(head, dt);
  game.begin(dt);
  game.drawRoom(now, dt);
  game.drawFigure(ch.icon ?? S.figure, now);
  game.drawMirrorFrame();
  game.drawGear(facePx(f), { relics: S.run?.relics ?? [] }, now);
  if (ch.band) {
    const { c, half } = ch.band();
    const m = game.mirror;
    const ctx = game.ctx;
    ctx.fillStyle = ch.inside ? "rgba(95, 224, 160, 0.22)" : "rgba(255, 90, 80, 0.25)";
    ctx.fillRect(m.x + (c - half) * m.w, m.y, half * 2 * m.w, m.h);
    ctx.strokeStyle = ch.inside ? "#5fe0a0" : "#ff6b5b";
    ctx.lineWidth = 3;
    ctx.strokeRect(m.x + (c - half) * m.w, m.y + 2, half * 2 * m.w, m.h - 4);
  }
  if (ch.color) game.drawColorPatch(f.colors, [ch.color]);
  game.drawPlayer(head, false, handsOnMirror(f), { face: faceChip(f) });
  game.drawEffects(dt);
  if (result && !ch.done) {
    ch.done = true;
    const [x, y] = [game.room.x + game.room.w / 2, game.room.y + game.room.h * 0.45];
    if (result === "win") game.burst(x, y, "#ffe39a", 40, 260, { glow: true });
    setTimeout(() => {
      S.mode = null;
      ch.resolve(result);
    }, 900);
  }
}

// Apply an effect (from an event, a trap...) and say what happened.
async function applyEffect(effect, rng, { title, icon, quiet = false } = {}) {
  const run = S.run;
  const lines = [];
  let e = effect ?? {};
  if (e.gamble) {
    const pick = rng.pick(e.gamble);
    e = { ...e, ...pick, gamble: undefined };
  }
  if (e.gold) {
    run.gold = Math.max(0, run.gold + e.gold);
    lines.push(`<span class="gain ${e.gold > 0 ? "or" : "perte"}">${e.gold > 0 ? "+" : ""}${e.gold} or</span>`);
  }
  if (e.maxHp) {
    run.maxHp = Math.max(1, run.maxHp + e.maxHp);
    run.hp = Math.min(run.hp, run.maxHp);
    lines.push(`<span class="gain ${e.maxHp > 0 ? "vie" : "perte"}">${e.maxHp > 0 ? "+" : ""}${e.maxHp} PV max</span>`);
  }
  if (e.hp) {
    // Events wound, but never kill.
    run.hp = Math.max(1, Math.min(run.maxHp, run.hp + e.hp));
    lines.push(`<span class="gain ${e.hp > 0 ? "vie" : "perte"}">${e.hp > 0 ? "+" : ""}${e.hp} PV</span>`);
    if (e.hp < 0) sfx("touche");
  }
  if (e.heal) {
    const before = run.hp;
    run.hp = Math.min(run.maxHp, run.hp + e.heal);
    lines.push(`<span class="gain vie">+${run.hp - before} PV</span>`);
  }
  if (e.healAll) {
    lines.push(`<span class="gain vie">+${run.maxHp - run.hp} PV</span>`);
    run.hp = run.maxHp;
  }
  let relic = null;
  if (e.relic) relic = gen.relicChoice(rng, unlocked(), run.relics);
  if (e.relicId && !run.relics.includes(e.relicId)) relic = e.relicId;
  if (relic) {
    gainRelic(run, relic);
    lines.push(`<span class="gain">${RELIC[relic].icon} ${RELIC[relic].name}</span>`);
    sfx("relique");
  }
  saveRun();
  // A spell or an improvement to choose comes next: that choice says enough.
  const follows = e.spell || e.upgrade;
  if ((!quiet || lines.length) && !(follows && !lines.length)) {
    await panel({
      icon: relic ? RELIC[relic].icon : icon,
      title,
      html: `${lines.length ? `<div class="gains">${lines.join("")}</div>` : "<p style='text-align:center'>Rien ne se passe. Tu reprends ta route.</p>"}${relic ? `<p style="text-align:center">${RELIC[relic].text}</p>` : ""}`,
      buttons: [{ label: "Continuer", value: "ok", main: true, geste: "oui" }],
      numbered: false,
    });
  }
  if (e.upgrade) await upgradeSpell();
  if (e.spell) await chooseSpell({ onlyRare: e.spell === "rare", title: e.spell === "rare" ? "Un sort rare" : "Un nouveau sort" });
}

async function upgradeSpell({ title = "Améliorer un sort" } = {}) {
  const run = S.run;
  const options = run.deck.map((c, i) => ({ ...c, i })).filter((c) => c.lvl === 0);
  const seen = new Set();
  const unique = options.filter((c) => !seen.has(c.id) && seen.add(c.id));
  if (!unique.length) {
    toast("Tous tes sorts sont déjà améliorés !");
    return;
  }
  const v = await panel({ icon: "⚒️", title, sub: "Le sort devient plus fort", cards: unique.map((c) => ({ id: c.id, lvl: 1, value: c.i })), buttons: [{ label: "Plus tard", value: "non", geste: "non" }], numbered: unique.length <= 4 });
  if (typeof v === "number") {
    run.deck[v].lvl = 1;
    sfx("niveau");
    toast(`${SPELL[run.deck[v].id].name} amélioré !`);
    saveRun();
  }
}

// ---------- micro-défis ----------

// A ⚡ room: ten orders, faster and faster; the reward follows the score.
async function startTrial(room) {
  S.room = room;
  music("evenement");
  await panel({
    icon: "⚡",
    sub: "Épreuve",
    title: "Les défis éclair",
    html: "<p>Des ordres tombent, de plus en plus vite : fais ce qu'on te dit avant que la mèche ait brûlé. Tu as trois bougies ; chaque défi raté en souffle une.</p><p>Plus tu en réussis, plus le trésor est beau.</p>",
    buttons: [{ label: "C'est parti !", value: "oui", main: true, geste: "oui" }],
    numbered: false,
  });
  beginRafale("salle", { count: 10, start: 4.2 - 0.25 * Math.min(S.run.floor, 4) });
}

// Starts a burst of défis on the game screen. kind: "salle", "boss" or "arcade".
function beginRafale(kind, opts = {}, intro = null) {
  const run = S.run;
  const seed = kind === "arcade" ? (Math.random() * 2 ** 31) >>> 0 : hash(run.seed, "rafale", run.floor, run.rooms, kind);
  S.rafale = new Rafale({ rng: new Rng(seed), colors: unlocked().has("couleurs"), ...opts });
  S.rafaleFor = kind;
  S.rafaleIntro = intro;
  S.figureAnim = null;
  S.mode = "rafale";
  if (kind !== "boss") {
    S.later = [];
    music(kind === "arcade" ? "combat" : "evenement", game.biome);
  }
  show("jeu");
  layout();
  hud();
}

function stepRafale(dt, now) {
  const rf = S.rafale;
  const f = frameNow();
  const cur = rf.current;
  senses.need(["expressions", "gestes", ...(cur?.def.color ? ["couleurs"] : [])]);
  const head = onMirror(f.face);
  for (const e of rf.update(dt, f, head)) onRafaleEvent(e, now);
  const anim = S.figureAnim;
  if (anim) anim.t += dt;
  game.setHead(head, dt);
  game.begin(dt);
  game.drawRoom(now, dt);
  const figure = rf.state === "intro" ? (S.rafaleFor === "boss" ? S.combat.m.def.icon : "⚡") : (cur?.def.figure ?? "⚡");
  game.drawFigure(figure, now, { hop: anim?.kind === "hop" ? Math.min(1, anim.t / 0.6) : 0, shake: anim?.kind === "shake" && anim.t < 0.6 ? 1 : 0 });
  game.drawCandles(rf.lives, rf.maxLives, now);
  if (rf.state === "intro") {
    const intro = S.rafaleIntro ?? { text: "PRÊT ?", sub: rf.count === Infinity ? "jusqu'où iras-tu ?" : `${rf.count} défis, de plus en plus vite` };
    game.drawOrder(intro.text, intro.sub, Math.min(1, rf.t * 3));
  } else if (cur && rf.state === "defi") game.drawOrder(cur.def.text, cur.def.joke ? null : cur.def.sub, Math.min(1, cur.t * 4));
  else if (cur) game.drawOrder(cur.ok ? "BRAVO !" : "RATÉ !", null, Math.min(1, (0.9 - rf.stateT) * 5), cur.ok ? "#7dffb0" : "#ff7a6b");
  game.drawMirrorFrame(rf.state === "defi" && rf.fuse < 0.3 ? "#ff6b5b" : "#e8c170", { danger: !!S.run && S.run.hp <= 2 && S.rafaleFor !== "arcade", now });
  drawTargets(rf, head, now);
  game.drawGear(facePx(f), { relics: S.rafaleFor === "arcade" ? [] : S.run?.relics ?? [] }, now);
  game.drawPlayer(head, false, handsOnMirror(f), { face: faceChip(f) });
  game.drawFuse(rf.fuse, now);
  runLater(now);
  game.drawEffects(dt);
  drawBanner(now);
  S.flash.k = Math.max(0, S.flash.k - dt * 2.5);
  game.drawFlash(S.flash.color, S.flash.k);
  const count = rf.count === Infinity ? `record ${meta.stats.bestRafale ?? 0}` : `défi ${Math.max(1, rf.round)} / ${rf.count}`;
  if (cur?.def.joke && rf.state === "defi") consigne(`« ${cur.data.joke} »`);
  else consigne(rf.state === "intro" ? "" : `<small>⚡ ${rf.score} réussi${rf.score > 1 ? "s" : ""} · ${count}</small>`);
}

// What a défi shows on the mirror: where to go, the coin, the aim of the fireball.
function drawTargets(rf, head, now) {
  const cur = rf.current;
  if (!cur || rf.state !== "defi") return;
  const ctx = game.ctx;
  const m = game.mirror;
  const d = cur.def;
  ctx.save();
  ctx.beginPath();
  ctx.rect(m.x, m.y, m.w, m.h);
  ctx.clip();
  const band = (x0, y0, x1, y1, arrow) => {
    const pulse = 0.18 + 0.1 * Math.sin(now * 8);
    ctx.fillStyle = `rgba(95, 224, 160, ${pulse})`;
    ctx.fillRect(m.x + x0 * m.w, m.y + y0 * m.h, (x1 - x0) * m.w, (y1 - y0) * m.h);
    ctx.font = `${Math.min(m.w, m.h) * 0.16}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(arrow, m.x + ((x0 + x1) / 2) * m.w, m.y + ((y0 + y1) / 2) * m.h);
  };
  if (d.target === "gauche") band(0, 0, 0.32, 1, "⬅️");
  if (d.target === "droite") band(0.68, 0, 1, 1, "➡️");
  if (d.target === "bas") band(0, 0.62, 1, 1, "⬇️");
  if (d.setup === "piece") {
    const [x, y] = game.at(cur.data.coin);
    const R = Math.min(m.w, m.h) * 0.07;
    const g = ctx.createRadialGradient(x, y, 2, x, y, R * 2.2);
    g.addColorStop(0, "rgba(255, 220, 90, 0.7)");
    g.addColorStop(1, "rgba(255, 220, 90, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - R * 2.2, y - R * 2.2, R * 4.4, R * 4.4);
    ctx.font = `${R * 1.8}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("🪙", x, y + Math.sin(now * 5) * 4);
  }
  if (d.setup === "viseur") {
    const p = cur.data.aim ?? head;
    if (p) {
      const [x, y] = game.at(p);
      const R = 30 + 50 * rf.fuse;
      ctx.strokeStyle = cur.data.aim ? "#ff5a3a" : "rgba(255, 120, 90, 0.7)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.moveTo(x - R - 10, y);
      ctx.lineTo(x + R + 10, y);
      ctx.moveTo(x, y - R - 10);
      ctx.lineTo(x, y + R + 10);
      ctx.stroke();
    }
  }
  if (d.setup === "ancre" && cur.data.anchor) {
    const [x, y] = game.at(cur.data.anchor);
    ctx.strokeStyle = "#ffe066";
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 0.08 * m.w, 0, Math.PI * 2);
    ctx.stroke();
  }
  if ((d.id === "oui" || d.id === "non") && head) {
    const [x, y] = game.at(head);
    ctx.font = `34px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(d.id === "oui" ? "↕️" : "↔️", x + 70, y);
  }
  ctx.restore();
}

function onRafaleEvent(e, now) {
  const rf = S.rafale;
  const { monster: [fx, fy] } = game.spots;
  switch (e.type) {
    case "defi":
      S.figureAnim = null;
      sfx("carte");
      if (e.faster) {
        banner("PLUS VITE !", null, 1);
        sfx("niveau");
        try {
          audio.intensity(Math.min(1, e.round / 16));
        } catch {
          // no sound
        }
      }
      // The arcade walks down the floors as the score climbs.
      if (S.rafaleFor === "arcade" && e.round > 1 && e.round % 6 === 1) {
        game.setBiome((game.biome + 1) % 3);
        placeVideo();
        music("combat", game.biome);
      }
      break;
    case "reussi":
      sfx("succes");
      S.figureAnim = { kind: "hop", t: 0 };
      game.burst(fx, fy - 80, "#ffe39a", 30, 260, { glow: true });
      break;
    case "rate": {
      sfx("echec");
      S.figureAnim = { kind: "shake", t: 0 };
      game.shake(6);
      S.flash = { color: "#ff2a1a", k: 0.6 };
      if (e.def.setup === "viseur") game.hurt("feu", facePx(frameNow()), null);
      break;
    }
    case "fin":
      setTimeout(() => finishRafale(), 900);
      break;
  }
  void rf;
  void now;
}

async function finishRafale() {
  const rf = S.rafale;
  const kind = S.rafaleFor;
  S.rafale = null;
  try {
    audio.intensity(0);
  } catch {
    // no sound
  }
  if (kind === "boss") {
    const c = S.combat;
    S.mode = "combat";
    show("jeu");
    if (!c || c.over) return;
    if (rf.score >= 2) {
      // Resisted: the boss reels.
      c.m.stun = Math.max(c.m.stun, 3);
      banner("Tu résistes !", `${rf.score} sur ${rf.count} : le boss est sonné`, 1.8);
      sfx("succes");
    } else {
      const ev = [];
      c.hurt(2, ev);
      banner("Le sort te frappe…", `${rf.score} sur ${rf.count}`, 1.8);
      for (const e of ev) onCombatEvent(e, performance.now() / 1000);
    }
    return;
  }
  S.mode = null;
  if (kind === "arcade") return arcadeEnd(rf);
  // A trial room: the reward follows the score.
  const run = S.run;
  const s = rf.score;
  const rng = new Rng(hash(run.seed, "epreuve", run.floor, S.room.id));
  const gold = Math.round(7 * s * (1 + 0.25 * run.floor) * (hasRelic("aimant") ? 1.3 : 1));
  run.gold += gold;
  const lines = [`<span class="gain or">+${gold} or</span>`];
  let relic = null;
  if (s >= 7) relic = gen.relicChoice(rng, unlocked(), run.relics);
  if (relic) {
    gainRelic(run, relic);
    lines.push(`<span class="gain">${RELIC[relic].icon} ${RELIC[relic].name}</span>`);
    sfx("relique");
  }
  if (rf.lives <= 0) {
    run.hp = Math.max(1, run.hp - 1);
    lines.push('<span class="gain perte">−1 PV</span>');
  }
  saveRun();
  await panel({
    icon: s === rf.count ? "🏆" : s >= 7 ? "🌟" : s >= 4 ? "⚡" : "💨",
    sub: "Épreuve",
    title: `${s} défi${s > 1 ? "s" : ""} sur ${rf.count}`,
    html: `<div class="gains">${lines.join("")}</div>${relic ? `<p style="text-align:center">${RELIC[relic].text}</p>` : s < 7 ? "<p style='text-align:center'>À 7 défis réussis, l'épreuve donne une relique.</p>" : ""}`,
    buttons: [{ label: "Continuer", value: "ok", main: true, geste: "oui" }],
    numbered: false,
  });
  if (s === rf.count) await chooseSpell({ onlyRare: true, title: "Sans faute ! Un sort rare" });
  leaveRoom(S.room);
}

// When a boss changes phase: three défis to resist its curse.
function bossInterlude() {
  const c = S.combat;
  if (!c || c.over || S.mode !== "combat") return;
  beginRafale("boss", { count: 3, lives: 3, start: 3.4 }, { text: "MALÉDICTION !", sub: `${c.m.name} te lance un sort : réussis 2 défis sur 3` });
}

// ---------- the arcade: défis without end ----------

$("#b-eclair").onclick = async () => {
  await unlockAudio();
  if (!(await ensureSenses())) return;
  if (!(await calibrate())) return;
  game.setBiome(0);
  beginRafale("arcade", { count: Infinity, lives: 3, start: 4.2 });
};

async function arcadeEnd(rf) {
  const s = rf.score;
  const best = meta.stats.bestRafale ?? 0;
  const record = s > best;
  if (record) meta.stats.bestRafale = s;
  const souls = Math.floor(s / 4);
  meta.souls += souls;
  meta.soulsTotal += souls;
  saveMeta();
  music(record ? "victoire" : "defaite", game.biome);
  if (record) sfx("victoire");
  const v = await panel({
    icon: record ? "🏆" : "⚡",
    sub: "Épreuves éclair",
    title: `${s} défi${s > 1 ? "s" : ""} réussi${s > 1 ? "s" : ""}`,
    html: `<p style="text-align:center">${record ? "<b>Nouveau record !</b>" : `Ton record : ${best}`}</p>${souls ? `<div class="gains"><span class="gain ame">+${souls} âme${souls > 1 ? "s" : ""} 🔮</span></div>` : ""}`,
    buttons: [{ label: "Rejouer", value: "oui", main: true, geste: "oui" }, { label: "Menu", value: "non", geste: "non" }],
    numbered: false,
  });
  if (v === "oui") {
    game.setBiome(0);
    beginRafale("arcade", { count: Infinity, lives: 3, start: 4.2 });
  } else show("titre");
}

// ---------- treasure ----------

function startTreasure(room) {
  const run = S.run;
  S.room = room;
  S.mode = "tresor";
  const rng = new Rng(hash(run.seed, "coffre", run.floor, room.id));
  S.chest = { open: 0, hold: 0, mimic: run.floor + run.rooms > 1 && rng.chance(0.14), opening: false };
  game.setBiome(biomeOf(run.floor));
  music("evenement");
  show("jeu");
  layout();
  hud();
}

$("#jeu").addEventListener("click", () => {
  if (S.mode === "tresor" && S.chest && !S.chest.opening) S.chest.hold = 1;
});

function stepTreasure(dt, now) {
  const ch = S.chest;
  const f = frameNow();
  senses.need(["expressions", "gestes"]);
  const head = onMirror(f.face);
  if (!ch.opening) {
    const on = ACTIONS.poing.level(f) >= 1;
    ch.hold = on ? ch.hold + dt : Math.max(0, ch.hold - dt);
    consigne(`Un coffre ! Ferme le poing ✊ pour l'ouvrir<br><small>ou touche-le</small><div style="height:5px;border-radius:3px;margin-top:6px;background:linear-gradient(90deg,#ffe39a ${Math.round(Math.min(1, ch.hold / 0.6) * 100)}%,rgba(255,255,255,.15) 0)"></div>`);
    if (ch.hold >= 0.6) {
      ch.opening = true;
      ch.t = 0;
      sfx("coffre");
    }
  } else {
    ch.t += dt;
    if (ch.mimic) {
      consigne("Le coffre… bouge ?!", true);
      game.shake(4);
      if (ch.t > 1.2 && !ch.fought) {
        ch.fought = true;
        sfx("rugissement");
        beginFight(S.room, gen.mimicMonster(S.run.floor), { kind: "mimique" });
        banner("Une mimique !", "Le coffre avait des dents", 2);
        return;
      }
    } else {
      ch.open = Math.min(1, ch.open + dt * 1.5);
      consigne("");
      if (ch.t > 1.4 && !ch.done) {
        ch.done = true;
        treasureReward();
      }
    }
  }
  game.setHead(head, dt);
  game.begin(dt);
  game.drawRoom(now, dt);
  if (ch.mimic && ch.opening) game.drawMonster({ def: { icon: "🧰", draw: "mimique", tier: "normal" }, affixes: [], state: "repos" }, null, now, dt);
  else game.drawChest(now, ch.open);
  if (ch.open > 0 && Math.random() < dt * 30) {
    const { monster: [x, y] } = game.spots;
    game.particle({ x: x + (Math.random() - 0.5) * 60, y: y - 60, vx: (Math.random() - 0.5) * 60, vy: -80 - Math.random() * 60, life: 1.2, size: 3, color: "#ffe39a", glow: true });
  }
  game.drawMirrorFrame();
  game.drawGear(facePx(f), { relics: S.run?.relics ?? [] }, now);
  game.drawPlayer(head, false, handsOnMirror(f), { face: faceChip(f) });
  game.drawEffects(dt);
  drawBanner(now);
}

async function treasureReward() {
  const run = S.run;
  const rng = new Rng(hash(run.seed, "tresor", run.floor, S.room.id));
  const gold = Math.round(rng.int(25, 45) * (1 + 0.25 * run.floor) * (hasRelic("aimant") ? 1.3 : 1));
  run.gold += gold;
  const relic = gen.relicChoice(rng, unlocked(), run.relics);
  if (relic) gainRelic(run, relic);
  sfx("or");
  if (relic) setTimeout(() => sfx("relique"), 300);
  saveRun();
  await panel({
    icon: relic ? RELIC[relic].icon : "💰",
    sub: "Trésor",
    title: relic ? RELIC[relic].name : "Des pièces d'or",
    html: `${relic ? `<p style="text-align:center">${RELIC[relic].text}</p>` : ""}<div class="gains"><span class="gain or">+${gold} or</span></div>`,
    buttons: [{ label: "Prendre", value: "ok", main: true, geste: "oui" }],
    numbered: false,
  });
  leaveRoom(S.room);
}

// ---------- shop and camp ----------

async function openShop(room) {
  const run = S.run;
  S.room = room;
  music("marchand");
  const shop = gen.shopFor(run.seed, run.floor, room.id, unlocked(), run.relics);
  const discount = hasRelic("bourse") ? 0.75 : 1;
  for (const it of shop.items) {
    it.price = Math.round(it.price * discount);
    if (it.kind === "sort") seeSpell(it.id);
  }
  const bought = new Set();
  for (;;) {
    const items = shop.items.map((it, i) => ({ ...it, i })).filter((it) => !bought.has(it.i));
    const spells = items.filter((it) => it.kind === "sort");
    const others = items.filter((it) => it.kind !== "sort");
    const v = await panel({
      icon: "🧙‍♂️",
      sub: `Marchand · tu as ${run.gold} or`,
      title: "« Tout se vend, même ici ! »",
      cards: spells.map((it) => ({ id: it.id, value: it.i, price: it.price, disabled: it.price > run.gold })),
      choices: others.map((it) => {
        if (it.kind === "relique") return { label: `${RELIC[it.id].icon} ${RELIC[it.id].name} · 💰 ${it.price}`, small: RELIC[it.id].text, value: it.i, disabled: it.price > run.gold };
        if (it.kind === "soin") return { label: `🧪 Potion de soin · 💰 ${it.price}`, small: "Rend 4 PV", value: it.i, disabled: it.price > run.gold || run.hp >= run.maxHp };
        return { label: `🔥 Oublier un sort · 💰 ${it.price}`, small: "Retire une carte de ton grimoire", value: it.i, disabled: it.price > run.gold || run.deck.length <= 4 };
      }),
      buttons: [{ label: "Partir", value: "partir", main: true, geste: "non" }],
      numbered: false,
    });
    if (typeof v !== "number") break;
    const it = shop.items[v];
    if (it.price > run.gold) continue;
    if (it.kind === "oubli") {
      const k = await panel({ icon: "🔥", title: "Quel sort oublier ?", cards: run.deck.map((c, i) => ({ id: c.id, lvl: c.lvl, value: i })), buttons: [{ label: "Annuler", value: "non", geste: "non" }], numbered: false });
      if (typeof k !== "number") continue;
      run.deck.splice(k, 1);
    } else if (it.kind === "sort") run.deck.push({ id: it.id, lvl: 0 });
    else if (it.kind === "relique") gainRelic(run, it.id);
    else if (it.kind === "soin") run.hp = Math.min(run.maxHp, run.hp + 4);
    run.gold -= it.price;
    bought.add(v);
    sfx("or");
    saveRun();
  }
  leaveRoom(room);
}

async function openCamp(room) {
  const run = S.run;
  S.room = room;
  music("camp");
  const heal = Math.max(1, Math.ceil(run.maxHp * 0.3));
  const canUpgrade = run.deck.some((c) => c.lvl === 0);
  const v = await panel({
    icon: "🔥",
    sub: "Feu de camp",
    title: "Un peu de chaleur",
    html: `<p>Le feu crépite. Pour une fois, rien ne bouge dans le noir. Tu as ${run.hp} PV sur ${run.maxHp}.</p>`,
    choices: [
      { label: `😴 Te reposer`, small: run.hp >= run.maxHp ? "tu es déjà en pleine forme" : `+${Math.min(heal, run.maxHp - run.hp)} PV`, value: "repos" },
      { label: "📖 Étudier un sort", small: "Améliore une carte de ton grimoire", value: "etude", disabled: !canUpgrade },
    ],
  });
  if (v === "etude") await upgradeSpell({ title: "Étudier un sort" });
  else {
    run.hp = Math.min(run.maxHp, run.hp + heal);
    sfx("sort_soin");
  }
  saveRun();
  leaveRoom(room);
}

// ---------- end of a run ----------

function soulsFor(run) {
  const base = run.kills + run.elites * 3 + run.bosses * 10 + Math.floor(run.rooms / 2) + (run.won ? 15 : 0);
  return Math.round(base * (run.daily && meta.daily?.date !== run.date ? 1.5 : 1));
}

async function endRun(how, { silent = false } = {}) {
  const run = S.run;
  if (!run) return;
  S.mode = null;
  S.combat = null;
  const souls = soulsFor(run);
  meta.souls += souls;
  meta.soulsTotal += souls;
  meta.stats.best = Math.max(meta.stats.best, run.floor + 1);
  const where = `${floorName(run.floor)}, salle ${(gen.findRoom(run.map, run.pending ?? run.at)?.row ?? 0) + 1}`;
  let share = "";
  if (run.daily && meta.daily?.date !== run.date) {
    const text = `${how === "victoire" ? "Victoire" : where} · ${run.kills} monstres`;
    meta.daily = { date: run.date, result: { text } };
    share = `Le Donjon du jour (${new Date().toLocaleDateString("fr-FR")}) : ${how === "victoire" ? "🏆 victoire" : `💀 ${where}`} · ${run.kills} monstres\n${run.log.join("")}`;
  }
  meta.run = null;
  S.run = null;
  saveMeta();
  try {
    audio.danger(false);
  } catch {
    // no sound
  }
  if (silent) return;
  music(how === "victoire" ? "victoire" : "defaite");
  const v = await panel({
    icon: how === "victoire" ? "🏆" : how === "abandon" ? "🏳️" : "💀",
    sub: how === "victoire" ? "Victoire" : how === "abandon" ? "Abandon" : "Tombé au combat",
    title: how === "victoire" ? "Tu es remonté vivant !" : where,
    html: `<div class="gains"><span class="gain">⚔️ ${run.kills} monstres</span><span class="gain">🚪 ${run.rooms} salles</span><span class="gain">🃏 ${run.deck.length} sorts</span><span class="gain">🏺 ${run.relics.length} reliques</span></div>
      <p style="text-align:center">Les âmes de tes victimes remontent au sanctuaire :</p>
      <div class="gains"><span class="gain ame">+${souls} âme${souls > 1 ? "s" : ""} 🔮</span></div>
      ${run.log.length ? `<p style="text-align:center;font-family:var(--emoji);letter-spacing:2px">${run.log.join("")}</p>` : ""}`,
    buttons: [
      ...(share ? [{ label: "📤 Partager", value: "partager" }] : []),
      { label: "🔮 Sanctuaire", value: "sanctuaire", main: true },
      { label: "⚔️ Redescendre", value: "rejouer", geste: "oui" },
    ],
    numbered: false,
  });
  if (v === "partager") {
    try {
      if (navigator.share) await navigator.share({ text: share, url: location.href.split("?")[0] });
      else {
        await navigator.clipboard.writeText(share);
        toast("Copié !");
      }
    } catch {
      // cancelled
    }
    renderSanctuary();
    show("sanctuaire");
  } else if (v === "rejouer") startRun({ daily: false });
  else if (v === "sanctuaire") {
    renderSanctuary();
    show("sanctuaire");
  } else show("titre");
}

// ---------- pause ----------

async function pause() {
  if (!S.run) return;
  const wasMode = S.mode;
  S.paused = true;
  const v = await panel({
    icon: "⏸",
    title: "Pause",
    html: `<p style="text-align:center">${esc(floorName(S.run.floor))} · ❤️ ${S.run.hp}/${S.run.maxHp} · 💰 ${S.run.gold}${S.run.daily ? ` · graine ${seedCode(S.run.seed)}` : ""}</p>`,
    buttons: [
      { label: "Reprendre", value: "reprendre", main: true, geste: "oui" },
      { label: meta.settings.music > 0 ? "🔇 Couper la musique" : "🎵 Musique", value: "musique" },
      { label: "Menu", value: "menu" },
      { label: "Abandonner", value: "abandon" },
    ],
    numbered: false,
  });
  S.paused = false;
  if (v === "musique") {
    meta.settings.music = meta.settings.music > 0 ? 0 : 0.7;
    audio.setVolumes({ music: meta.settings.music });
    saveMeta();
    return pause();
  }
  if (v === "menu") {
    // The run stays saved; a fight under way will start again.
    S.mode = null;
    S.combat = null;
    show("titre");
    return;
  }
  if (v === "abandon") {
    const ok = await panel({ icon: "🏳️", title: "Abandonner ?", html: "<p>Tu gardes les âmes déjà gagnées.</p>", buttons: [{ label: "Abandonner", value: "oui" }, { label: "Continuer", value: "non", main: true }], numbered: false });
    if (ok === "oui") return endRun("abandon");
  }
  void wasMode;
}
$("#b-pause").onclick = () => pause();

// ---------- sanctuary, book, settings ----------

function renderSanctuary() {
  $("#ames-sanct").textContent = `${meta.souls} 🔮`;
  $("#ameliorations").innerHTML = UPGRADES.map((u) => {
    const lvl = upgradeLevel(u.id);
    const max = u.costs.length;
    const cost = u.costs[lvl];
    return `<div class="bloc amelioration"><div class="ic">${u.icon}</div><div><b>${u.name}</b> ${max > 1 ? `<span class="niv">${lvl}/${max}</span>` : ""}<small>${u.text}</small></div>${lvl >= max ? '<span class="niv">✅ acquis</span>' : `<button class="btn" type="button" data-achat="${u.id}" ${meta.souls < cost ? "disabled" : ""}>${cost} 🔮</button>`}</div>`;
  }).join("");
}
$("#ameliorations").addEventListener("click", (e) => {
  const b = e.target.closest("[data-achat]");
  if (!b) return;
  const u = UPGRADES.find((x) => x.id === b.dataset.achat);
  const lvl = upgradeLevel(u.id);
  const cost = u.costs[lvl];
  if (cost === undefined || meta.souls < cost) return;
  meta.souls -= cost;
  meta.upgrades[u.id] = lvl + 1;
  saveMeta();
  sfx("niveau");
  toast(`${u.icon} ${u.name} !`);
  renderSanctuary();
});

function renderBook(tab) {
  for (const b of $$("[data-onglet]")) b.classList.toggle("on", b.dataset.onglet === tab);
  let html = "";
  if (tab === "sorts") {
    html = SPELLS.map((s) => {
      const known = meta.spellsSeen[s.id] || STARTING_DECK.includes(s.id);
      const a = ACTIONS[s.action];
      return known ? `<div class="fiche"><div class="ic">${s.icon}</div><b>${s.name}</b><small>${a.icon} ${a.label}</small><small>${spellText(s, 0)}</small></div>` : `<div class="fiche inconnu"><div class="ic">${s.icon}</div><b>???</b><small>${s.pack !== "base" && !unlocked().has(s.pack) ? "à débloquer au sanctuaire" : "pas encore trouvé"}</small></div>`;
    }).join("");
  } else if (tab === "monstres") {
    html = MONSTERS.filter((m) => m.id !== "rat_tuto").map((m) => {
      const b = meta.bestiary[m.id];
      const icon = m.draw === "gelee" ? "🟢" : m.icon;
      return b ? `<div class="fiche"><div class="ic">${icon}</div><b>${m.name}</b><small>${m.lore}</small><small>vaincu ${b.killed} fois</small></div>` : `<div class="fiche inconnu"><div class="ic">${icon}</div><b>???</b><small>${m.tier === "boss" ? "un maître d'étage" : "jamais vu"}</small></div>`;
    }).join("");
  } else {
    html = RELICS.map((r) => (meta.relicsSeen[r.id] ? `<div class="fiche"><div class="ic">${r.icon}</div><b>${r.name}</b><small>${r.text}</small></div>` : `<div class="fiche inconnu"><div class="ic">${r.icon}</div><b>???</b><small>${r.pack === "anciennes" && !unlocked().has("anciennes") ? "à débloquer au sanctuaire" : r.pack === "boss" ? "trophée de boss" : "pas encore trouvée"}</small></div>`)).join("");
  }
  $("#livre-contenu").innerHTML = html;
}
for (const b of $$("[data-onglet]")) b.onclick = () => {
  sfx("page");
  renderBook(b.dataset.onglet);
};

$("#r-musique").oninput = (e) => {
  meta.settings.music = Number(e.target.value);
  audio.setVolumes({ music: meta.settings.music });
  saveMeta();
};
$("#r-sons").oninput = (e) => {
  meta.settings.sfx = Number(e.target.value);
  audio.setVolumes({ sfx: meta.settings.sfx });
  sfx("clic");
  saveMeta();
};
$("#b-tuto").onclick = () => {
  meta.tutorial = false;
  meta.hints = {};
  saveMeta();
  toast("Le tutoriel reviendra à ta prochaine descente.");
};
$("#b-effacer").onclick = async () => {
  const ok = await panel({ icon: "⚠️", title: "Tout effacer ?", html: "<p>Âmes, sanctuaire, bestiaire et partie en cours : tout disparaît.</p>", buttons: [{ label: "Effacer", value: "oui" }, { label: "Annuler", value: "non", main: true }], numbered: false });
  if (ok !== "oui") return;
  store.wipe();
  location.reload();
};

// ---------- the loop ----------

let last = performance.now() / 1000;
function loop(ms) {
  const now = ms / 1000;
  const dt = Math.min(0.1, Math.max(0, now - last));
  last = now;
  try {
    if (senses.running && !TEST) senses.update(now);
    const panelOpen = !$("#panneau-fond").hidden;
    video.classList.toggle("haut", panelOpen);
    $("#bulle-etat").classList.toggle("haut", panelOpen);
    if (S.screen === "jeu") {
      if (S.paused || panelOpen) {
        // A panel over the game: the fight waits, the hand can answer.
        senses.need(["gestes"]);
      } else if (S.mode === "combat") stepCombat(dt, now);
      else if (S.mode === "defi") stepChallenge(dt, now);
      else if (S.mode === "tresor") stepTreasure(dt, now);
      else if (S.mode === "rafale") stepRafale(dt, now);
      else if (S.mode === "calibrage") stepCalibration(dt, now);
    } else {
      senses.need(panelOpen || S.screen === "carte" ? ["gestes"] : []);
      back.begin(dt);
      back.drawRoom(now, dt, { door: S.screen === "titre" ? 0.6 + 0.4 * Math.sin(now * 0.8) : 0.2 });
      back.drawEffects(dt);
    }
    nav.update(dt);
    if (DEBUG) DEBUG.textContent = `${S.mode ?? S.screen} · ${senses.ms.toFixed(0)} ms · ${(1 / Math.max(dt, 0.001)).toFixed(0)} i/s`;
  } catch (e) {
    console.error(e);
  }
  requestAnimationFrame(loop);
}
const DEBUG = params.has("debug") ? Object.assign(document.body.appendChild(document.createElement("div")), { className: "debug" }) : null;

// ---------- test mode: the keyboard plays ----------

if (TEST) {
  const holdKeys = { a: "poing", z: "paume", e: "index", r: "victoire", t: "pouce", y: "pouce_bas", u: "cornes", s: "sourire", d: "bouche", f: "bisou", g: "clin", h: "sourcils", j: "yeux", w: "rouge", x: "bleu", c: "vert", v: "jaune" };
  window.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") S.test.head = { x: 0.15, y: 0.42 };
    if (e.key === "ArrowRight") S.test.head = { x: 0.85, y: 0.42 };
    if (e.key === "ArrowDown") S.test.head = { x: 0.5, y: 0.8 };
    if (e.key === "ArrowUp") S.test.head = { x: 0.5, y: 0.42 };
    if (holdKeys[e.key]) S.test.hold[holdKeys[e.key]] = performance.now() + 700;
    const t = nav.targets();
    const key = /^[1-4]$/.test(e.key) ? e.key : e.key === "Enter" ? "oui" : e.key === "Escape" ? "non" : null;
    if (t && key && t.get(key)) t.get(key).click();
  });
  window.donjon.act = (action, seconds = 0.7) => (S.test.hold[action] = performance.now() + seconds * 1000);
  window.donjon.head = (x, y = 0.42) => (S.test.head = x === null ? null : { x, y });
  // Jump to a room of a given type, on a given floor.
  window.donjon.room = (type, floor = S.run.floor) => {
    S.run.floor = floor;
    S.run.map = gen.makeMap(S.run.seed, floor);
    const room = S.run.map.rows.flat().find((r) => r.type === type) ?? { id: `2-2`, row: 2, col: 2, type, next: [] };
    return enterRoom({ ...room, type });
  };
  window.donjon.arcade = () => $("#b-eclair").click();
  window.donjon.event = (id) => {
    S.run.eventsSeen = Object.keys(EVENT).filter((k) => k !== id);
    return enterRoom({ id: "1-1", row: 1, col: 1, type: "mystere", next: [] });
  };
}

// ---------- the screen stays on ----------

// Nobody touches the screen while playing: without a wake lock the phone would go to sleep.
let wakeLock = null;
async function keepAwake() {
  try {
    if (!wakeLock && navigator.wakeLock && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    }
  } catch {
    // refused or unsupported: the phone may dim
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (senses.running) {
    keepAwake();
    // iOS pauses the camera in the background.
    if (video.paused) video.play().catch(() => {});
  }
});

// ---------- start ----------

// The page's own texts get the same French spacing.
for (const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); walker.nextNode(); ) {
  const t = walker.currentNode;
  if (/ [:!?;»]|« /.test(t.nodeValue)) t.nodeValue = fr(t.nodeValue);
}
document.fonts?.ready.then(() => layout());
layout();
show(S.run ? "titre" : "titre");
// iOS lets sound start only from a finished tap (not a touchstart); a later tap also wakes
// the sound after an interruption (a call, Siri).
document.addEventListener("pointerup", () => unlockAudio());
requestAnimationFrame(loop);
