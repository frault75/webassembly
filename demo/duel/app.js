// Duel IA: the menu, and the life of a game. A game module (in jeux/) says
// which camera and which models it needs; this file loads them, opens the
// camera, counts down, runs the game's frame() every animation frame, keeps
// the score and shows who won.

import * as vision from "./core/vision.js";
import * as camera from "./core/camera.js";
import { Avatar } from "./core/world.js";

const GAMES = ["chasse", "pong", "pose", "etoiles"];
const LEVELS = ["Débutant", "Malin", "Champion"];

const $ = (id) => document.getElementById(id);
const canvas = $("fx");
const ctx = canvas.getContext("2d");
const video = $("video");

let level = 1;
try {
  level = Math.min(2, Math.max(0, Number(localStorage.getItem("duel-niveau") ?? 1)));
} catch {}

// ---------- the menu ----------

// A game that fails to load is left out; the others still play.
const modules = (await Promise.allSettled(GAMES.map((id) => import(`./jeux/${id}.js`)))).filter((r) => r.status === "fulfilled").map((r) => r.value.default);
for (const [i, name] of LEVELS.entries()) {
  const b = document.createElement("button");
  b.textContent = name;
  b.classList.toggle("on", i === level);
  b.addEventListener("click", () => {
    level = i;
    for (const other of $("levels").querySelectorAll("button")) other.classList.toggle("on", other === b);
    try {
      localStorage.setItem("duel-niveau", String(i));
    } catch {}
  });
  $("levels").append(b);
}
for (const game of modules) {
  const b = document.createElement("button");
  b.className = "game";
  b.innerHTML = `<div class="icon">${game.icon}</div><b>${game.title}</b><span>${game.pitch}</span><small>Caméra ${game.camera === "user" ? "avant" : "arrière"} · IA : ${vision.describe(game.models)}</small>`;
  b.addEventListener("click", () => play(game));
  $("games").append(b);
}

// ---------- a game ----------

let running = null; // { game, instance, raf }
let wake = null;

function halves() {
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  return { ai: rect($("ai")), you: rect($("you")) };
}

function fit() {
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener("resize", fit);

function panel(html) {
  $("panel").innerHTML = html;
  $("panel").hidden = !html;
}

function flash(text, color = "#fff") {
  const f = $("flash");
  f.textContent = text;
  f.style.color = color;
  f.classList.remove("show");
  void f.offsetWidth;
  f.classList.add("show");
}

async function play(game) {
  $("menu").hidden = true;
  $("play").hidden = false;
  $("prompt").textContent = "";
  $("skip").hidden = true;
  $("score-you").textContent = $("score-ai").textContent = "0";
  fit();
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  panel(`<h2>${game.icon} ${game.title}</h2><p>${game.howto}</p><div class="bar"><div id="load-bar"></div></div><div class="status" id="load-status">Chargement de l'IA…</div>`);
  let tasks;
  try {
    tasks = await vision.load(game.models, {
      onProgress: (fraction, message) => {
        $("load-bar") && ($("load-bar").style.width = `${100 * fraction}%`);
        $("load-status") && ($("load-status").textContent = message);
      },
    });
    $("load-status").textContent = "Ouverture de la caméra…";
    await camera.start(video, game.camera);
  } catch (e) {
    panel(`<h2>Impossible de lancer le jeu</h2><p>${e.message ?? e}.</p><div class="buttons"><button class="main" id="back">Retour au menu</button></div>`);
    $("back").onclick = quit;
    return;
  }
  panel(`<h2>${game.icon} ${game.title}</h2><p>${game.howto}</p><p style="font-size:13px">IA prête, elle calcule sur ${vision.where(tasks)}.</p><div class="buttons"><button class="main" id="go">C'est parti</button><button id="back">Menu</button></div>`);
  $("back").onclick = quit;
  $("go").onclick = () => start(game, tasks);
}

let shown = "";
async function start(game, tasks) {
  panel("");
  shown = "";
  $("prompt").textContent = "";
  try {
    wake ??= await navigator.wakeLock?.request("screen");
  } catch {}
  const score = { you: 0, ai: 0 };
  $("score-you").textContent = $("score-ai").textContent = "0";
  const env = {
    ctx,
    video,
    tasks,
    level,
    avatar: new Avatar(),
    halves,
    mirror: game.camera === "user",
    map: () => camera.mapper(video, halves().you, game.camera === "user"),
    stamp: vision.stamp,
    // Games may set the prompt every frame: the page only changes when the text does.
    prompt: (html) => {
      if (html !== shown) $("prompt").innerHTML = shown = html;
    },
    flash,
    skip: (label, onClick) => {
      $("skip").hidden = !label;
      $("skip").textContent = label ?? "";
      $("skip").onclick = onClick ?? null;
    },
    // A point; quiet ones (frequent, as in the stars game) are not announced.
    point(who, text, { quiet = false, points = 1 } = {}) {
      score[who] += points;
      $(`score-${who}`).textContent = String(score[who]);
      if (!quiet) flash(text ?? (who === "you" ? "+1 pour toi !" : "+1 pour l'IA"), who === "you" ? "#3fd18b" : "#ff7a59");
    },
    score,
    finish: () => finish(game, tasks, score),
  };
  const instance = game.create(env);
  running = { game, instance, raf: 0 };
  // 3, 2, 1: the game draws itself but does not start yet.
  let countdown = 3;
  flash("3");
  const timer = setInterval(() => {
    countdown -= 1;
    if (countdown > 0) flash(String(countdown));
    else {
      clearInterval(timer);
      flash("Go !", "#7c5cff");
      if (running?.instance === instance) instance.go?.();
    }
  }, 900);
  running.timer = timer;
  let last = performance.now();
  const loop = (now) => {
    if (!running || running.instance !== instance) return;
    // Real time, even when the device struggles; only a pause (tab in the background) is cut short.
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    try {
      instance.frame(dt, now / 1000);
    } catch (e) {
      console.error(e);
    }
    running.raf = requestAnimationFrame(loop);
  };
  running.raf = requestAnimationFrame(loop);
}

function stopRunning() {
  if (!running) return;
  cancelAnimationFrame(running.raf);
  clearInterval(running.timer);
  running.instance.stop?.();
  running = null;
}

function finish(game, tasks, score) {
  const { instance } = running ?? {};
  setTimeout(() => {
    if (running?.instance !== instance) return;
    stopRunning();
    $("skip").hidden = true;
    $("prompt").textContent = "";
    const won = score.you > score.ai;
    const tie = score.you === score.ai;
    panel(`<h2>${tie ? "Égalité !" : won ? "Tu as gagné ! 🎉" : "L'IA a gagné…"}</h2><p>${score.you} à ${score.ai}. ${won && level < 2 ? "Essaie un avatar plus fort dans le menu." : !won && !tie && level > 0 ? "Essaie un avatar plus facile dans le menu." : ""}</p><div class="buttons"><button class="main" id="again">Rejouer</button><button id="back">Menu</button></div>`);
    $("again").onclick = () => start(game, tasks);
    $("back").onclick = quit;
  }, 1200);
}

function quit() {
  stopRunning();
  camera.stop(video);
  wake?.release().catch(() => {});
  wake = null;
  panel("");
  $("play").hidden = true;
  $("menu").hidden = false;
}
$("quit").addEventListener("click", quit);
