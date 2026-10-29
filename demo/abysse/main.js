// Abysse: the page around the engine. The support ship (the hub), the dives
// and their HUD, input (touch, mouse, keyboard, gamepad), the end-of-dive
// summary, the hangar, the workshop, the encyclopedia, the daily contracts,
// saving, and the bridge from the engine's events to the sound.

import { loadEngine, EV, HUD, STAT, BTN } from "./engine.js";
import { Renderer } from "./render.js";
import { buildAtlas, frameToCanvas } from "./atlas.js";
import { ZONES, SPECIES, VARIANTS, SUBS, UPGRADES, UPGRADE_COST, ITEMS, RELICS, CONTRACTS, MILESTONES, scanReward } from "./data.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const fmt = (n) => (Math.floor(n) || 0).toLocaleString("fr-FR");
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- saving

const SAVE_KEY = "abysse.v1";
const DEFAULTS = {
  credits: 0, sub: 0, owned: [true, false, false, false, false], up: [{}, {}, {}, {}, {}],
  codex: {}, relics: [], record: 0, dives: 0, bestHaul: 0, contracts: { date: "", list: [] }, jour: { date: "", best: 0 },
  musique: 70, effets: 85, qualite: "auto", vuConsigne: false,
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

const silence = { unlock: async () => {}, setVolumes() {}, music() {}, depth() {}, motor() {}, drill() {}, danger() {}, stress() {}, lowpower() {}, slowmo() {}, sfx() {}, stop() {}, suspend() {}, resume() {} };
let audio = silence;
function unlockAudio() {
  audio.unlock().then(() => audio.setVolumes({ music: save.musique / 100, sfx: save.effets / 100 })).catch(() => {});
}
for (const type of ["pointerup", "touchend", "click", "keydown"]) window.addEventListener(type, unlockAudio, { passive: true });

// ---------------------------------------------------------------- state

let engine, renderer, atlas;
const icons = new Map();
let mode = "boot"; // base, plongee, fin
let paused = false;
let dive = null;
const input = { ax: 0, ay: 0, aimX: 0, aimY: 0, pressed: 0, held: 0, stick: null, keys: new Set(), mouse: null, pad: false, padPrev: [], hold: 0 };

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
function canvasOf(name, size, tint) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  paint(c, name);
  if (tint) {
    // School fish are drawn pale so the game can colour each school: give the portrait a colour.
    const ctx = c.getContext("2d");
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(icon(name, size), 0, 0);
    ctx.globalCompositeOperation = "source-over";
  }
  return c;
}

function show(...ids) {
  for (const s of $$(".ecran")) if (s.id !== "chargement") s.classList.toggle("ouvert", ids.includes(s.id));
}
function shown(id) {
  return $(`#${id}`).classList.contains("ouvert");
}

function announce(l1, l2, l3 = "", cls = "") {
  const box = $("#annonces");
  for (const old of $$(".annonce", box)) old.remove();
  const d = document.createElement("div");
  d.className = `annonce ${cls}`;
  d.innerHTML = `<div class="l1"></div><div class="l2"></div><div class="l3"></div>`;
  $(".l1", d).textContent = l1;
  $(".l2", d).textContent = l2;
  $(".l3", d).textContent = l3;
  box.append(d);
  d.addEventListener("animationend", () => d.remove());
}

function floatGain(text, x, y) {
  const box = $("#annonces");
  if ($$(".gain", box).length > 5) return;
  const p = renderer.toScreen(x, y);
  const d = document.createElement("div");
  d.className = "gain";
  d.textContent = text;
  d.style.left = `${p.x}px`;
  d.style.top = `${p.y}px`;
  box.append(d);
  d.addEventListener("animationend", () => d.remove());
}

// ---------------------------------------------------------------- the subs and their upgrades

function level(sub, id) {
  return save.up[sub]?.[id] ?? 0;
}

// The engine's stat array for a sub with its upgrades (and the art's attachment points).
function statsFor(sub) {
  const def = SUBS[sub];
  const s = { ...def.base };
  for (const u of UPGRADES) u.apply(s, level(sub, u.id));
  const out = new Float32Array(24);
  for (const [k, i] of Object.entries(STAT)) if (k in s) out[i] = s[k];
  out[STAT.sprite] = sub + 0.0001;
  out[STAT.special] = s.special + 0.0001;
  const mount = def.mount ?? {};
  out[STAT.lampX] = mount.lamp?.[0] ?? s.w * 0.46;
  out[STAT.lampY] = mount.lamp?.[1] ?? s.h * 0.08;
  out[STAT.propX] = mount.prop?.[0] ?? -s.w * 0.52;
  out[STAT.propY] = mount.prop?.[1] ?? s.h * 0.05;
  return { array: out, s };
}

function codexCount() {
  return Object.keys(save.codex).length;
}

// ---------------------------------------------------------------- daily contracts

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function hashStr(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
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
function contracts() {
  if (save.contracts.date !== today()) {
    const r = mulberry(hashStr(`abysse:${today()}`));
    const kinds = [...CONTRACTS.keys()].sort(() => r() - 0.5).slice(0, 3);
    // From easy to bold.
    save.contracts = {
      date: today(),
      list: kinds.map((k, i) => {
        const c = CONTRACTS[k];
        const top = Math.max(1, Math.round(c.values.length * [0.4, 0.65, 0.9][i]));
        const n = c.values[Math.floor(r() * top)];
        return { kind: c.kind, n, best: 0, done: false, reward: c.reward(n) };
      }),
    };
    store();
  }
  return save.contracts.list;
}
function contractText(c) {
  return CONTRACTS.find((t) => t.kind === c.kind).text(c.n);
}

// ---------------------------------------------------------------- the ship (hub)

function seedNow() {
  return (Math.random() * 4294967296) >>> 0 || 1;
}

function toBase() {
  mode = "base";
  paused = false;
  dive = null;
  renderer.fade = 1;
  engine.init(seedNow(), statsFor(save.sub).array, true);
  engine.step(0);
  const sub = SUBS[save.sub];
  const { s } = statsFor(save.sub);
  $$(".val-credits").forEach((e) => (e.textContent = fmt(save.credits)));
  $(".val-sub").textContent = sub.name;
  $(".val-sub-info").textContent = `${sub.role} · coque ${fmt(s.rating)} m`;
  paint($("#base .fiche-sub canvas"), sub.sprite);
  $(".val-record").textContent = save.record ? `record ${fmt(save.record)} m` : "";
  $(".val-jour").textContent = save.jour.date === today() && save.jour.best ? `record ${fmt(save.jour.best)} m` : new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  $(".val-codex").textContent = `${codexCount()}/${SPECIES.length}`;
  const open = contracts().filter((c) => !c.done).length;
  $(".val-contrats").innerHTML = open ? `<span class="badge">${open}</span>` : '<span class="fleche"></span>';
  show("base");
  audio.music("base", { seed: 3 });
  audio.depth(0);
  audio.motor(0);
  audio.danger(0);
  audio.stress(0);
  audio.lowpower(false);
}

// ---------------------------------------------------------------- a dive

function startDive(daily = false) {
  const seed = daily ? hashStr(`abysse-jour:${today()}`) : params.has("graine") ? Number(params.get("graine")) : seedNow();
  const { array, s } = statsFor(save.sub);
  engine.init(seed, array, false);
  engine.step(0);
  dive = { seed, daily, stats: s, scans: [], newSpecies: [], credits: 0, crystals: 0, chests: 0, relics: [], hurtAt: -1, zone: 0, pickups: 0, tipT: 6, bonus: [] };
  mode = "plongee";
  paused = false;
  input.stick = null;
  input.hold = 0;
  show("hud");
  renderer.fade = 1;
  // Special button: what this sub can do.
  const special = SUBS[save.sub].base.special;
  $("#b-special").hidden = !special;
  paint($("#b-special canvas"), ["", "ic_moteur", "ic_foret", "ic_drone"][special] || "ic_drone");
  announce(daily ? "Plongée du jour" : SUBS[save.sub].name, ZONES[0].name, `Coque ${fmt(s.rating)} m · ${ZONES[0].text}`);
  audio.music("plongee", { zone: 0, seed: seed & 0xffff });
  audio.sfx("plouf");
  if (!save.vuConsigne) $("#consigne").classList.add("vu");
  if (params.has("m")) engine.teleport(Number(params.get("m")));
}

// Tips shown once each, when they matter.
const TIPS = {
  scan: "Gardez la créature dans le faisceau : le scan la décrit dans l'encyclopédie et rapporte des crédits.",
  pickup: "Approchez-vous des cristaux, coquillages et coffres pour les ramasser : ils vont dans la soute. Rien à faire pour vendre : tout est vendu quand vous rentrez au navire.",
  pressure: "Votre coque supporte {r} m. Plus bas, elle se fissure : améliorez-la à l'atelier.",
  remonter: "Pour vendre votre butin, maintenez le bouton Remonter (en bas à gauche) une seconde : le sous-marin rentre au navire et tout est vendu.",
  vente: "Ramassé ! C'est dans la soute (en haut à droite). Pour le vendre, maintenez Remonter en bas à gauche : tout est vendu à l'arrivée au navire.",
  predator: "Un prédateur vous a repéré. Éteindre la lampe et couper le moteur vous rend discret ; une fusée le distrait.",
};
function tip(key, vars = {}) {
  save.tips = save.tips ?? {};
  if (save.tips[key]) return;
  save.tips[key] = true;
  store();
  let text = TIPS[key];
  for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, v);
  announce("Conseil", "", text, "court conseil");
}

function hintSeen() {
  if (!save.vuConsigne) {
    save.vuConsigne = true;
    store();
  }
  $("#consigne").classList.remove("vu");
}

function onEvents(ev) {
  for (let i = 0; i < ev.length; i += 5) {
    const k = ev[i];
    const x = ev[i + 1];
    const y = ev[i + 2];
    const a = ev[i + 3];
    const b = ev[i + 4];
    const h = engine.hud();
    const pan = clamp((x - h[HUD.camX]) / 200, -1, 1);
    switch (k) {
      case EV.SONAR:
        audio.sfx("sonar");
        break;
      case EV.SCAN_TICK:
        audio.sfx("scan", { pitch: 0.9 + b * 0.4, gain: 0.5, pan });
        tip("scan");
        break;
      case EV.SCAN: {
        const sp = SPECIES[a];
        const first = !save.codex[a];
        const entry = save.codex[a] ?? { n: 0, v: [false, false, false, false] };
        const rareNew = b > 0 && !entry.v[b];
        entry.n++;
        entry.v[b] = true;
        save.codex[a] = entry;
        store();
        const reward = scanReward(sp.zone, first, rareNew ? b : 0);
        dive.credits += reward;
        dive.scans.push(a);
        if (first) dive.newSpecies.push(a);
        floatGain(`+${fmt(reward)}`, x, y - 20);
        // Encyclopedia milestones.
        const ms = MILESTONES.find((q) => q.n === codexCount());
        if (first && ms) {
          dive.credits += ms.reward;
          dive.bonus.push([`Encyclopédie · ${ms.n} espèces`, ms.reward]);
          setTimeout(() => announce("Encyclopédie", `${ms.n} espèces`, `Prime de l'Institut : ${fmt(ms.reward)} crédits`, "or"), 3800);
        }
        if (first || rareNew) {
          announce(rareNew ? `Variante rare · ${VARIANTS[b]}` : "Nouvelle espèce", sp.name, sp.text.split(".")[0] + ".", rareNew ? "or" : "");
          audio.sfx(rareNew ? "rare" : "decouverte");
        } else audio.sfx("scan_fini", { pan });
        break;
      }
      case EV.PICKUP:
        audio.sfx(a >= 2 && a <= 5 ? "cristal" : "ramasse", { pan, pitch: 1 + Math.min(dive.crystals, 8) * 0.06 });
        if (a >= 2 && a <= 5) dive.crystals++;
        floatGain(`+${fmt(b)}`, x, y - 10);
        if (dive.pickups++ === 0) tip("vente");
        if (dive.pickups === 3) tip("remonter");
        break;
      case EV.TREASURE:
        if (a === 9) {
          const relic = RELICS[b] ?? RELICS[0];
          dive.relics.push(b);
          announce("Relique des Veilleurs", relic.name, relic.text, "or");
        } else {
          dive.chests++;
          announce("Coffre", `+${fmt(b)} crédits`, "", "or court");
        }
        audio.sfx("tresor", { pan });
        break;
      case EV.IMPACT:
        audio.sfx("impact", { pan, gain: clamp(a / 120, 0.3, 1) });
        break;
      case EV.DAMAGE:
        if (dive.hurtAt < 0) dive.hurtAt = h[HUD.depth];
        audio.sfx("degats", { pan, gain: clamp(a / 20, 0.4, 1) });
        vibrate(a > 15 ? 120 : 40);
        break;
      case EV.BREACH:
        audio.sfx("breche");
        audio.music("naufrage", { seed: 5 });
        announce("Coque percée", "Naufrage", "Le butin est perdu, vos scans sont transmis.", "danger");
        break;
      case EV.FLARE:
        audio.sfx("fusee", { pan });
        break;
      case EV.SPECIAL:
        audio.sfx(a === 3 ? "choc" : "bulles", { pan });
        break;
      case EV.BITE:
        audio.sfx("morsure", { pan });
        vibrate(160);
        break;
      case EV.STING:
        audio.sfx("electrique", { pan });
        break;
      case EV.ROAR:
        audio.sfx("rugissement", { pan });
        announce("", "Le Léviathan", "Il vous a entendu. Éteignez la lampe, cachez-vous.", "danger");
        break;
      case EV.SONG:
        audio.sfx("chant", { pan: x });
        break;
      case EV.ZONE: {
        const z = ZONES[a];
        dive.zone = a;
        save.zones = save.zones ?? [true];
        if (!save.zones[a]) {
          // The first time down here: the Institute pays for the record.
          save.zones[a] = true;
          store();
          dive.credits += z.first;
          dive.bonus.push([`Première descente · ${z.name}`, z.first]);
          announce(`Première descente · ${fmt(z.from)} m`, z.name, `${z.text} Prime : ${fmt(z.first)} crédits.`, "or");
        } else announce(`${fmt(z.from)} m`, z.name, z.text);
        audio.sfx("zone");
        audio.music("plongee", { zone: a, seed: dive.seed & 0xffff });
        break;
      }
      case EV.LOWPOWER:
        announce("", "Batterie faible", "Pensez à remonter.", "danger court");
        audio.sfx("alarme");
        break;
      case EV.EMPTY:
        audio.sfx("alarme");
        announce("Batterie vide", "Remontée d'urgence", "La bouée remonte la moitié du butin.", "danger");
        audio.music("remontee", { seed: 9 });
        break;
      case EV.ASCENT:
        audio.sfx("remontee");
        audio.music("remontee", { seed: 9 });
        announce("", "Remontée", "", "court");
        break;
      case EV.CARGO_FULL:
        announce("", "Soute pleine", "Remontez pour vendre.", "court");
        break;
      case EV.VENT:
        audio.sfx("vent_chaud", { pan });
        break;
      case EV.HUNT:
        tip("predator");
        break;
      case EV.MINED:
        audio.sfx("ramasse", { pan, pitch: 0.8 });
        floatGain(`+${fmt(b)}`, x, y);
        break;
    }
  }
}

function vibrate(ms) {
  try {
    navigator.vibrate?.(ms);
  } catch {}
}

// How the dive ended, once the engine has played its ending.
function checkEnd(h) {
  const state = h[HUD.state];
  const t = h[HUD.endT];
  if ((state === 1 && t >= 99) || (state === 2 && t > 4) || (state === 3 && t > 4.5)) endDive(state);
}

function endDive(state) {
  if (mode !== "plongee") return;
  mode = "fin";
  const h = engine.hud();
  const cargo = engine.cargo();
  const keep = state === 1 ? 1 : state === 3 ? 0.5 : 0;
  // Group what was brought up.
  const groups = new Map();
  let haul = 0;
  const relicsFound = [];
  for (let i = 0; i < cargo.length; i += 3) {
    const item = cargo[i];
    let value = cargo[i + 1];
    const relic = cargo[i + 2];
    if (item === 9) value = RELICS[relic]?.value ?? 1000;
    if (relic >= 0 && keep > 0) relicsFound.push(relic);
    const g = groups.get(item) ?? { n: 0, v: 0 };
    g.n++;
    g.v += value;
    groups.set(item, g);
    haul += value;
    if (item === 8 && relic >= 0) {
      const r = groups.get(9) ?? { n: 0, v: 0 };
      r.n++;
      r.v += RELICS[relic]?.value ?? 1000;
      groups.set(9, r);
      haul += RELICS[relic]?.value ?? 1000;
    }
  }
  const sold = Math.round(haul * keep);
  const depth = Math.floor(h[HUD.maxDepth]);
  const depthBonus = state === 2 ? 0 : Math.round(depth * 0.5);
  const newRelics = [...new Set(relicsFound)].filter((r) => !save.relics.includes(r));
  save.relics.push(...newRelics);
  // Contracts.
  const stats = { depth, scans: dive.scans.length, crystals: Math.round(dive.crystals * (keep > 0 ? 1 : 0)), treasure: keep > 0 ? dive.chests : 0, haul: sold, new: dive.newSpecies.length, dark: dive.hurtAt < 0 ? depth : Math.floor(dive.hurtAt) };
  let contractReward = 0;
  const finished = [];
  for (const c of contracts()) {
    if (c.done) continue;
    c.best = Math.max(c.best, stats[c.kind] ?? 0);
    if (c.best >= c.n) {
      c.done = true;
      contractReward += c.reward;
      finished.push(c);
    }
  }
  const total = sold + depthBonus + dive.credits + contractReward;
  save.credits += total;
  save.dives++;
  save.record = Math.max(save.record, depth);
  save.bestHaul = Math.max(save.bestHaul, sold);
  if (dive.daily) {
    if (save.jour.date !== today()) save.jour = { date: today(), best: 0 };
    save.jour.best = Math.max(save.jour.best, depth);
  }
  store();
  // The summary.
  $(".val-bilan-sur").textContent = `${SUBS[save.sub].name} · ${fmt(depth)} m${depth >= save.record && depth > 0 ? " · record" : ""}`;
  $(".val-bilan-titre").textContent = ["Remontée", "Remontée réussie", "Naufrage", "Remontée d'urgence"][state] ?? "Retour";
  const rows = [];
  for (const [item, g] of [...groups.entries()].sort((a, b) => b[1].v - a[1].v)) {
    rows.push(`<div class="l ${keep ? "" : "perdu"}" data-icone="${ITEMS[item].icon}"><canvas width="56" height="56"></canvas><span><b>${ITEMS[item].name}</b>${g.n > 1 ? ` × ${g.n}` : ""}</span><span class="v">${fmt(g.v * keep)}</span></div>`);
  }
  if (keep === 0.5 && groups.size) rows.push(`<div class="l"><span></span><span>La bouée n'a sauvé que la moitié du butin</span><span></span></div>`);
  const bonusTotal = dive.bonus.reduce((t, b) => t + b[1], 0);
  if (dive.credits - bonusTotal) rows.push(`<div class="l" data-icone="ic_scan"><canvas width="56" height="56"></canvas><span><b>Données de scan</b> · ${dive.scans.length}</span><span class="v">${fmt(dive.credits - bonusTotal)}</span></div>`);
  for (const [label, v] of dive.bonus) rows.push(`<div class="l" data-icone="ic_tresor"><canvas width="56" height="56"></canvas><span><b>${label}</b></span><span class="v">${fmt(v)}</span></div>`);
  if (depthBonus) rows.push(`<div class="l" data-icone="ic_profondeur"><canvas width="56" height="56"></canvas><span><b>Prime de profondeur</b> · ${fmt(depth)} m</span><span class="v">${fmt(depthBonus)}</span></div>`);
  for (const c of finished) rows.push(`<div class="l" data-icone="ic_contrat"><canvas width="56" height="56"></canvas><span><b>Contrat</b> · ${contractText(c)}</span><span class="v">${fmt(c.reward)}</span></div>`);
  if (!rows.length) rows.push(`<div class="l"><span></span><span>Rien rapporté cette fois.</span><span></span></div>`);
  $(".val-bilan-lignes").innerHTML = rows.join("");
  for (const l of $$(".val-bilan-lignes .l[data-icone]")) paint($("canvas", l), l.dataset.icone);
  $(".val-bilan-total").textContent = `+${fmt(total)}`;
  const box = $(".val-bilan-decouvertes");
  box.innerHTML = "";
  if (dive.newSpecies.length || newRelics.length) {
    box.innerHTML = `<div class="petit" style="margin-top: 18px">Découvertes</div><div class="decouvertes"></div>`;
    const list = $(".decouvertes", box);
    for (const s of dive.newSpecies) {
      const d = document.createElement("div");
      d.className = "d";
      d.append(canvasOf(speciesSprite(s), 140, SPECIES_TINT[s]));
      d.append(SPECIES[s].name);
      list.append(d);
    }
    for (const r of newRelics) {
      const d = document.createElement("div");
      d.className = "d";
      d.append(canvasOf("artefact", 140));
      d.append(RELICS[r].name);
      list.append(d);
    }
  }
  show("bilan");
  audio.motor(0);
  audio.drill(false);
  audio.danger(0);
  audio.stress(0);
  audio.lowpower(false);
  if (state !== 2) audio.music("base", { seed: 3 });
}

// The sprite that shows a species in the codex.
const SPECIES_TINT = { 0: "#ffc96a", 6: "#cfe6f2" };
const SPECIES_SPRITE = ["poisson_corail", "poisson_ange", "hippocampe", "tortue", "raie", "barracuda", "sardine", "meduse_lune", "nautile", "calmar", "requin", "merou", "lanterne", "poisson_hache", "calmar_vampire", "meduse_couronne", "siphono_tete", "requin_lutin", "crevette", "baudroie", "dragon_tete", "isopode", "poulpe_dumbo", "ver_tube", "poisson_fantome", "holothurie", "meduse_geante", "leviathan_tete"];
function speciesSprite(i) {
  return SPECIES_SPRITE[i];
}

// ---------------------------------------------------------------- hangar, workshop, encyclopedia, contracts

let hangarSel = 0;
function openHangar() {
  hangarSel = save.sub;
  const box = $(".flotte");
  box.innerHTML = "";
  SUBS.forEach((s, i) => {
    const b = document.createElement("button");
    b.style.setProperty("--c", s.color);
    const c = document.createElement("canvas");
    c.width = 184;
    c.height = 128;
    const img = icon(s.sprite, 184);
    c.getContext("2d").drawImage(img, 0, -28);
    b.append(c);
    b.insertAdjacentHTML("beforeend", `<div><div class="nom">${s.name}</div><div class="role">${s.role}${s.special ? ` · ${s.special}` : ""}</div></div><div class="etat">${save.owned[i] ? (i === save.sub ? "À bord" : "") : `${fmt(s.price)} ₵`}</div>`);
    b.addEventListener("click", () => {
      hangarSel = i;
      audio.sfx("clic");
      renderHangar();
    });
    box.append(b);
  });
  renderHangar();
  show("hangar");
}

function renderHangar() {
  $$(".flotte button").forEach((b, i) => {
    b.classList.toggle("actif", i === hangarSel);
    b.classList.toggle("verrou", !save.owned[i]);
  });
  const def = SUBS[hangarSel];
  const { s } = statsFor(hangarSel);
  const f = $(".val-hangar-fiche");
  f.style.setProperty("--c", def.color);
  const rows = [
    ["Profondeur", s.rating / 4600, `${fmt(s.rating)} m`],
    ["Coque", s.hull / 330, fmt(s.hull)],
    ["Autonomie", s.battery / 1600, `${Math.round(s.battery / 84)} min`],
    ["Vitesse", s.speed / 190, fmt(s.speed)],
    ["Lampe", s.lampRange / 520, `${Math.round(s.lampRange / 8)} m`],
    ["Soute", s.cargo / 38, fmt(s.cargo)],
  ];
  f.innerHTML = `<div class="petit" style="color: ${def.color}">${def.role}</div><div class="titre" style="margin: 4px 0 6px">${def.name}</div><p class="texte">${def.text}</p><div class="stats">${rows.map(([n, k, v]) => `<div><span>${n}</span><span class="seg"><i style="width:${Math.min(100, k * 100)}%"></i></span><span>${v}</span></div>`).join("")}</div>`;
  const a = $(".val-hangar-action");
  a.style.setProperty("--c", def.color);
  if (save.owned[hangarSel]) {
    a.disabled = false;
    a.innerHTML = `<span>${hangarSel === save.sub ? "Déjà à bord" : `Embarquer le ${def.name}`}</span><span class="fleche"></span>`;
  } else {
    a.disabled = save.credits < def.price;
    a.innerHTML = `<span>Acheter</span><small>${fmt(def.price)} crédits · vous avez ${fmt(save.credits)}</small>`;
  }
}

function openWorkshop() {
  const sub = save.sub;
  $(".val-atelier-sub").textContent = `${SUBS[sub].name} · ${SUBS[sub].role}`;
  $$(".val-credits").forEach((e) => (e.textContent = fmt(save.credits)));
  const box = $(".ameliorations");
  box.innerHTML = "";
  for (const u of UPGRADES) {
    const lv = level(sub, u.id);
    const cost = lv < 5 ? Math.round(SUBS[sub].tier * UPGRADE_COST[lv]) : 0;
    const d = document.createElement("div");
    d.className = "amelio";
    d.innerHTML = `<canvas width="80" height="80"></canvas><div><div class="nom">${u.name}</div><div class="desc">${u.text(lv + 1)}</div><div class="pips">${[0, 1, 2, 3, 4].map((i) => `<i class="${i < lv ? "pris" : ""}"></i>`).join("")}</div></div>${lv < 5 ? `<button>${fmt(cost)} ₵</button>` : `<span class="max">Max</span>`}`;
    paint($("canvas", d), u.icon);
    const b = $("button", d);
    if (b) {
      b.disabled = save.credits < cost;
      b.addEventListener("click", () => {
        if (save.credits < cost) return;
        save.credits -= cost;
        save.up[sub] = { ...save.up[sub], [u.id]: lv + 1 };
        store();
        audio.sfx("amelioration");
        openWorkshop();
      });
    }
    box.append(d);
  }
  show("atelier");
}

function openCodex() {
  const n = codexCount();
  $(".val-codex-compte").textContent = `${n} espèce${n > 1 ? "s" : ""} sur ${SPECIES.length} · ${save.relics.length} relique${save.relics.length > 1 ? "s" : ""} sur ${RELICS.length}`;
  $("#codex .progression i").style.width = `${((n + save.relics.length) / (SPECIES.length + RELICS.length)) * 100}%`;
  const zones = $(".val-codex-zones");
  zones.innerHTML = "";
  ZONES.forEach((z, zi) => {
    zones.insertAdjacentHTML("beforeend", `<div class="petit" style="margin: 6px 0 10px">${z.name} · ${fmt(z.from)} m</div><div class="grille" data-zone="${zi}"></div>`);
    const g = $(`.grille[data-zone="${zi}"]`, zones);
    SPECIES.forEach((s, i) => {
      if (s.zone !== zi) return;
      const known = save.codex[i];
      const b = document.createElement("button");
      b.className = known ? "" : "inconnu";
      b.append(canvasOf(speciesSprite(i), 140, SPECIES_TINT[i]));
      if (known && known.v.slice(1).some(Boolean)) b.insertAdjacentHTML("beforeend", `<span class="etoile">✦</span>`);
      b.addEventListener("click", () => openSpecies(i));
      g.append(b);
    });
  });
  const rel = $(".val-codex-reliques");
  rel.innerHTML = "";
  RELICS.forEach((r, i) => {
    const b = document.createElement("button");
    const known = save.relics.includes(i);
    b.className = `relique ${known ? "" : "inconnu"}`;
    b.append(canvasOf("artefact", 140));
    b.title = known ? r.name : "?";
    b.addEventListener("click", () => {
      if (!known) return;
      announce("Relique", r.name, r.text, "or");
    });
    rel.append(b);
  });
  show("codex");
  audio.music("codex", { seed: 4 });
}

function openSpecies(i) {
  const s = SPECIES[i];
  const known = save.codex[i];
  $(".val-fiche-zone").textContent = `${ZONES[s.zone].name} · ${known ? `scanné ${known.n} fois` : "jamais scanné"}`;
  $(".val-fiche-nom").textContent = known ? s.name : "Espèce inconnue";
  const p = $("#fiche-espece .portrait");
  p.innerHTML = "";
  const c = canvasOf(speciesSprite(i), 320, SPECIES_TINT[i]);
  if (!known) c.style.filter = "brightness(0) opacity(0.5)";
  p.append(c);
  $(".val-fiche-texte").textContent = known ? s.text : `On la trouve dans ${ZONES[s.zone].name.toLowerCase()}. Gardez-la dans le faisceau de votre lampe pour la scanner.`;
  $("#fiche-espece .variantes").innerHTML = known ? VARIANTS.slice(1).map((v, k) => `<span class="${known.v[k + 1] ? "ok" : ""}">${known.v[k + 1] ? v : "variante ?"}</span>`).join("") : "";
  show("fiche-espece");
}

function openContracts() {
  $(".val-contrats-date").textContent = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  $(".val-contrats-liste").innerHTML = contracts()
    .map((c) => `<div class="contrat ${c.done ? "fait" : ""}"><div class="haut2"><span>${contractText(c)}</span><span class="credits">${c.done ? "✓" : `${fmt(c.reward)} ₵`}</span></div><div class="barre"><i style="width:${Math.min(100, (c.best / c.n) * 100)}%"></i></div></div>`)
    .join("");
  show("contrats");
}

let settingsBack = "base";
function openSettings(back) {
  settingsBack = back;
  for (const r of $$("[data-reglage]")) {
    const k = r.dataset.reglage;
    if (r.tagName === "INPUT") {
      r.value = save[k];
      $(`.val-${k}`).textContent = `${save[k]} %`;
    } else for (const b of $$("button", r)) b.classList.toggle("actif", b.dataset.v === save[k]);
  }
  show(...(back === "pause" ? ["hud", "reglages"] : ["reglages"]));
}
for (const r of $$("input[data-reglage]")) {
  r.addEventListener("input", () => {
    const k = r.dataset.reglage;
    save[k] = Number(r.value);
    $(`.val-${k}`).textContent = `${save[k]} %`;
    audio.setVolumes({ music: save.musique / 100, sfx: save.effets / 100 });
    store();
  });
}
for (const b of $$("[data-reglage=qualite] button")) {
  b.addEventListener("click", () => {
    save.qualite = b.dataset.v;
    store();
    for (const o of $$("[data-reglage=qualite] button")) o.classList.toggle("actif", o === b);
    quality.scale = maxScale();
    resize();
  });
}

function setPause(on) {
  if (mode !== "plongee" || engine.hud()[HUD.state] !== 0) return;
  paused = on;
  if (on) {
    const h = engine.hud();
    $(".val-pause-info").textContent = `${fmt(h[HUD.depth])} m · ${ZONES[h[HUD.zone]].name}`;
    show("hud", "menu-pause");
    audio.suspend();
  } else {
    show("hud");
    audio.resume();
  }
}

// ---------------------------------------------------------------- buttons

document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-action]");
  if (!b) return;
  const a = b.dataset.action;
  audio.sfx(a === "bord" || a === "fermer-reglages" ? "retour" : "valider");
  if (a === "plonger") startDive(false);
  else if (a === "jour") startDive(true);
  else if (a === "hangar") openHangar();
  else if (a === "atelier") openWorkshop();
  else if (a === "codex") openCodex();
  else if (a === "contrats") openContracts();
  else if (a === "reglages") openSettings(mode === "plongee" ? "pause" : "base");
  else if (a === "fermer-reglages") {
    if (settingsBack === "pause") show("hud", "menu-pause");
    else toBase();
  } else if (a === "bord") toBase();
  else if (a === "reprendre") setPause(false);
  else if (a === "urgence") {
    paused = false;
    show("hud");
    audio.resume();
    // The emergency buoy: the battery is cut, half the cargo comes up.
    engine.emergency();
  } else if (a === "hangar-ok") {
    if (save.owned[hangarSel]) {
      save.sub = hangarSel;
      store();
      toBase();
    } else if (save.credits >= SUBS[hangarSel].price) {
      save.credits -= SUBS[hangarSel].price;
      save.owned[hangarSel] = true;
      save.sub = hangarSel;
      store();
      audio.sfx("achat");
      openHangar();
    }
  }
});
$("#pause").addEventListener("click", () => setPause(true));

// ---------------------------------------------------------------- input

function diving() {
  return mode === "plongee" && !paused && engine.hud()[HUD.state] === 0;
}
const tools = [["#b-sonar", BTN.SONAR], ["#b-fusee", BTN.FLARE], ["#b-special", BTN.SPECIAL], ["#b-lampe", BTN.LAMP]];
for (const [id, bit] of tools) {
  $(id).addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (!diving()) return;
    input.pressed |= bit;
    if (bit === BTN.SPECIAL) input.special = true;
  });
}
window.addEventListener("pointerup", () => (input.special = false));
const holdUp = (on) => (e) => {
  e.stopPropagation();
  input.holdUp = on && diving();
};
$("#remonter").addEventListener("pointerdown", holdUp(true));
$("#remonter").addEventListener("pointerup", holdUp(false));
$("#remonter").addEventListener("pointerleave", holdUp(false));
$("#remonter").addEventListener("pointercancel", holdUp(false));

// Touch: a floating stick wherever the finger lands.
window.addEventListener("pointerdown", (e) => {
  if (!diving() || e.target.closest?.("button")) return;
  if (e.pointerType === "mouse") {
    input.mouse = { x: e.clientX, y: e.clientY };
    if (e.button === 0) input.pressed |= BTN.SONAR;
    if (e.button === 2) input.pressed |= BTN.FLARE;
    hintSeen();
    return;
  }
  if (input.stick) return;
  input.stick = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
  const st = $("#stick");
  st.style.left = `${e.clientX}px`;
  st.style.top = `${e.clientY}px`;
  st.classList.add("vu");
  $("#stick i").style.transform = "";
  input.pad = false;
  hintSeen();
});
window.addEventListener("pointermove", (e) => {
  if (e.pointerType === "mouse") {
    if (Math.hypot(e.movementX || 0, e.movementY || 0) > 1 || input.mouse) input.mouse = { x: e.clientX, y: e.clientY };
    return;
  }
  const s = input.stick;
  if (!s || s.id !== e.pointerId) return;
  let dx = e.clientX - s.x;
  let dy = e.clientY - s.y;
  const l = Math.hypot(dx, dy);
  const R = 56;
  if (l > R) {
    // The stick follows the finger, so reversing is immediate.
    s.x += (dx / l) * (l - R);
    s.y += (dy / l) * (l - R);
    dx = e.clientX - s.x;
    dy = e.clientY - s.y;
    const st = $("#stick");
    st.style.left = `${s.x}px`;
    st.style.top = `${s.y}px`;
  }
  s.dx = dx / R;
  s.dy = dy / R;
  $("#stick i").style.transform = `translate(${dx}px, ${dy}px)`;
});
const lift = (e) => {
  if (input.stick && input.stick.id === e.pointerId) {
    input.stick = null;
    $("#stick").classList.remove("vu");
  }
};
window.addEventListener("pointerup", lift);
window.addEventListener("pointercancel", lift);
document.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("gesturestart", (e) => e.preventDefault());

const KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], KeyA: [-1, 0], KeyD: [1, 0], KeyW: [0, -1], KeyS: [0, 1] };
window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  input.keys.add(e.code);
  if (mode === "plongee") {
    if (e.code in KEYS) {
      hintSeen();
      input.mouse = null;
    }
    if (e.code === "Escape" || e.code === "KeyP") setPause(!paused);
    if (diving()) {
      if (e.code === "Space") input.pressed |= BTN.SONAR;
      if (e.code === "KeyF") input.pressed |= BTN.FLARE;
      if (e.code === "KeyE") {
        input.pressed |= BTN.SPECIAL;
        input.special = true;
      }
      if (e.code === "KeyL") input.pressed |= BTN.LAMP;
      if (e.code === "KeyR") input.holdUp = true;
    }
  }
  if (e.code === "Enter") $$(".ecran.ouvert").pop()?.querySelector(".bouton.principal")?.click();
  if (e.code in KEYS || e.code === "Space") e.preventDefault();
});
window.addEventListener("keyup", (e) => {
  input.keys.delete(e.code);
  if (e.code === "KeyE") input.special = false;
  if (e.code === "KeyR") input.holdUp = false;
});
window.addEventListener("blur", () => input.keys.clear());

function readPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const p = [...pads].find(Boolean);
  if (!p) return null;
  const down = (i) => !!p.buttons[i]?.pressed;
  const edge = (i) => down(i) && !input.padPrev[i];
  if (mode === "plongee") {
    if (edge(9)) setPause(!paused);
    if (diving()) {
      if (edge(0)) input.pressed |= BTN.SONAR;
      if (edge(1)) input.pressed |= BTN.FLARE;
      if (edge(2)) input.pressed |= BTN.SPECIAL;
      if (edge(3)) input.pressed |= BTN.LAMP;
      input.special = input.special || down(2);
      input.padHold = down(4);
    }
  } else if (edge(0)) $$(".ecran.ouvert").pop()?.querySelector(".bouton.principal")?.click();
  input.padPrev = p.buttons.map((b) => b.pressed);
  const dz = (v) => (Math.abs(v) < 0.18 ? 0 : v);
  return { ax: dz(p.axes[0] || 0), ay: dz(p.axes[1] || 0), lx: dz(p.axes[2] || 0), ly: dz(p.axes[3] || 0) };
}

function sendInput(dt) {
  let ax = 0;
  let ay = 0;
  let aimX = 0;
  let aimY = 0;
  for (const k of input.keys) if (KEYS[k]) [ax, ay] = [ax + KEYS[k][0], ay + KEYS[k][1]];
  const pad = readPad();
  if (pad && (pad.ax || pad.ay)) [ax, ay] = [pad.ax, pad.ay];
  if (pad && (pad.lx || pad.ly)) [aimX, aimY] = [pad.lx, pad.ly];
  if (input.stick) [ax, ay] = [input.stick.dx, input.stick.dy];
  else if (input.mouse && !ax && !ay) {
    // The mouse: thrust toward the pointer, the lamp follows it.
    const h = engine.hud();
    const p = renderer.toScreen(h[HUD.x], h[HUD.y]);
    const dx = input.mouse.x - p.x;
    const dy = input.mouse.y - p.y;
    const l = Math.hypot(dx, dy);
    const k = clamp((l - 24) / 170, 0, 1);
    if (l > 1) [ax, ay] = [(dx / l) * k, (dy / l) * k];
    [aimX, aimY] = [dx, dy];
  }
  // Holding "Remonter" for a second starts the ascent.
  const holding = input.holdUp || input.padHold;
  input.hold = holding ? input.hold + dt : 0;
  $("#remonter .anneau").style.setProperty("--p", clamp(input.hold / 1, 0, 1));
  if (input.hold >= 1) {
    input.pressed |= BTN.ASCEND;
    input.hold = 0;
    input.holdUp = false;
  }
  engine.input(ax, ay, aimX, aimY, input.pressed, input.special ? BTN.SPECIAL_HELD : 0);
  input.pressed = 0;
}

// ---------------------------------------------------------------- HUD

const last = {};
function setText(sel, v) {
  if (last[sel] !== v) {
    last[sel] = v;
    $(sel).textContent = v;
  }
}
function updateHud(h, dt) {
  if (mode !== "plongee") return;
  // Contextual tips.
  dive.tipT -= dt;
  if (dive.tipT <= 0) {
    dive.tipT = 1;
    if (h[HUD.depth] > h[HUD.rating] * 0.8 && h[HUD.state] === 0) tip("pressure", { r: fmt(h[HUD.rating]) });
    else if (h[HUD.depth] > 25 && h[HUD.state] === 0) tip("pickup");
  }
  const depth = h[HUD.depth];
  setText(".val-prof", fmt(depth));
  setText(".val-zone", ZONES[h[HUD.zone]].name);
  const hull = h[HUD.hull] / h[HUD.hullMax];
  const energy = h[HUD.energy] / h[HUD.energyMax];
  $("#hud .coque .barre i").style.transform = `scaleX(${clamp(hull, 0, 1)})`;
  $("#hud .batterie .barre i").style.transform = `scaleX(${clamp(energy, 0, 1)})`;
  $("#hud .coque").classList.toggle("faible", hull < 0.3);
  $("#hud .batterie").classList.toggle("faible", energy < 0.2);
  setText(".val-soute", `${h[HUD.cargo]}/${h[HUD.cargoCap]}`);
  setText(".val-soute-valeur", `${fmt(h[HUD.cargoValue])} ₵`);
  // Something to sell: the ascent button glows.
  $("#remonter").classList.toggle("charge", h[HUD.cargoValue] > 0);
  $("#hud .soute").classList.toggle("pleine", h[HUD.cargo] >= h[HUD.cargoCap]);
  setText("#b-fusee .compte", String(h[HUD.flares]));
  $("#b-fusee").classList.toggle("eteint", h[HUD.flares] <= 0);
  $("#b-sonar .recharge").style.setProperty("--p", h[HUD.sonarCd]);
  $("#b-special .recharge").style.setProperty("--p", h[HUD.specialCd]);
  $("#b-special").classList.toggle("actif", h[HUD.drilling] > 0 || h[HUD.boost] > 0);
  $("#b-lampe").classList.toggle("actif", h[HUD.lampOn] > 0);
  // Warnings.
  let alert = "";
  if (h[HUD.stress] > 0) alert = `Pression · coque ${fmt(h[HUD.rating])} m`;
  else if (h[HUD.danger] > 0.5) alert = "Prédateur";
  setText("#hud .alerte", alert);
  $("#hud .alerte").classList.toggle("vu", !!alert);
  // The scan in progress, next to the creature.
  const scan = $("#scan");
  if (h[HUD.scanP] > 0.02 && h[HUD.scanSpecies] >= 0) {
    const sp = h[HUD.scanSpecies];
    const p = renderer.toScreen(h[HUD.scanX], h[HUD.scanY]);
    scan.style.left = `${clamp(p.x, 60, window.innerWidth - 60)}px`;
    scan.style.top = `${clamp(p.y - 26 * p.k, 120, window.innerHeight - 160)}px`;
    setText("#scan .nom", save.codex[sp] ? SPECIES[sp].name : "Espèce inconnue");
    $("#scan .barre i").style.transform = `scaleX(${clamp(h[HUD.scanP], 0, 1)})`;
    scan.classList.add("vu");
  } else scan.classList.remove("vu");
}

// ---------------------------------------------------------------- quality

const quality = { scale: 1, acc: 0, n: 0, good: 0 };
function maxScale() {
  const dpr = window.devicePixelRatio || 1;
  return save.qualite === "eco" ? Math.min(dpr, 1) : save.qualite === "haute" ? Math.min(dpr, 2) : Math.min(dpr, 1.6);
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
  if (avg > 0.0195 && quality.scale > 0.7) {
    quality.scale = Math.max(0.7, quality.scale - 0.2);
    quality.good = 0;
    resize();
  } else if (avg < 0.0175 && quality.scale < maxScale()) {
    if (++quality.good >= 10) {
      quality.scale = Math.min(maxScale(), quality.scale + 0.2);
      quality.good = 0;
      resize();
    }
  } else quality.good = 0;
}

// ---------------------------------------------------------------- the loop

let lastT = 0;
let audioT = 0;
let music = "";
function loop(now) {
  requestAnimationFrame(loop);
  const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 1 / 60;
  lastT = now;
  if (!paused) {
    if (diving()) sendInput(dt);
    else if (mode === "plongee") engine.input(0, 0, 0, 0, 0, 0);
    const ev = engine.step(dt);
    if (ev.length && mode === "plongee") onEvents(ev);
  }
  const f = engine.frame();
  if (paused) f.shake = 0;
  renderer.uploadCave(f.ring, f.spans);
  renderer.draw(f);
  const h = f.hud;
  updateHud(h, dt);
  if (mode === "plongee") {
    checkEnd(h);
    audioT -= dt;
    if (audioT <= 0) {
      audioT = 0.1;
      audio.depth(h[HUD.camDepth]);
      audio.motor(h[HUD.motor]);
      audio.drill(h[HUD.drilling] > 0);
      audio.danger(Math.max(h[HUD.danger], h[HUD.leviathan] * 0.6));
      audio.stress(Math.min(1, h[HUD.stress]));
      audio.lowpower(h[HUD.lowPower] > 0 && h[HUD.state] === 0);
      const want = h[HUD.state] !== 0 ? music : h[HUD.leviathan] > 0.45 ? "leviathan" : "plongee";
      if (want !== music) {
        music = want;
        if (want === "leviathan") audio.music("leviathan", { seed: 6 });
        else if (want === "plongee") audio.music("plongee", { zone: h[HUD.zone], seed: dive.seed & 0xffff });
      }
    }
  } else music = "";
  adapt(dt);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && diving()) setPause(true);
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
    await progress(0.08, "Mise à l'eau du moteur");
    const enginePromise = loadEngine(new URL("abysse.wasm", import.meta.url));
    const audioPromise = import("./audio/audio.js").then((m) => m.audio).catch(() => silence);
    engine = await enginePromise;
    await progress(0.3, "Peinture de la faune");
    atlas = buildAtlas({ scale: 2.5 });
    await progress(0.75, "Allumage des projecteurs");
    renderer = new Renderer($("#scene"), { atlas, names: engine.names, caveW: engine.cave.w, caveRing: engine.cave.ring, caveCell: engine.cave.cell, siltW: engine.silt.w, siltH: engine.silt.h, siltCell: engine.silt.cell });
    $("#scene").addEventListener("webglcontextlost", (e) => e.preventDefault());
    $("#scene").addEventListener("webglcontextrestored", () => location.reload());
    quality.scale = maxScale();
    resize();
    audio = await audioPromise;
    paint($("#hud .coque canvas"), "ic_coque");
    paint($("#hud .batterie canvas"), "ic_batterie");
    paint($("#b-sonar canvas"), "ic_sonar");
    paint($("#b-fusee canvas"), "ic_fusee");
    paint($("#b-lampe canvas"), "ic_lampe");
    paint($("#remonter canvas"), "ic_remonter");
    for (const c of $$(".credits canvas")) paint(c, "ic_credits");
    await progress(1, "Prêt");
    toBase();
    requestAnimationFrame(loop);
    if (params.has("test")) window.abysse = { engine, renderer, startDive, endDive, toBase, setPause, save, get mode() { return mode; } };
    const c = $("#chargement");
    c.style.opacity = 0;
    c.style.pointerEvents = "none";
    setTimeout(() => c.classList.remove("ouvert"), 900);
  } catch (err) {
    console.error(err);
    const e = $("#chargement .erreur");
    e.hidden = false;
    e.textContent = `Impossible de lancer le jeu : ${err.message}`;
  }
}

boot();
