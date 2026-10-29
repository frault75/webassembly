// The camera and the models that watch the player. Each animation frame,
// update() runs the models the game currently needs (and only those), at
// their own pace, and keeps the latest results in `frame` (see actions.js).

import * as vision from "../duel/core/vision.js";
import { start as startCamera, stop as stopCamera } from "../duel/core/camera.js";
import { emptyFrame, analyzeColors, fingerCount } from "./actions.js";

// Seconds between two runs of each model: the face every frame, for dodging.
const PACE = { expressions: 0, gestes: 0.05, couleurs: 0.1, objets: 0.12 };
const PATCH = 40; // the colour patch, in pixels a side

export class Senses {
  constructor(video) {
    this.video = video;
    this.tasks = {};
    this.want = new Set();
    this.frame = emptyFrame();
    this.faceAt = -1; // when the face was last seen (seconds)
    this.last = {};
    this.lastVideoTime = -1;
    this.patch = document.createElement("canvas");
    this.patch.width = this.patch.height = PATCH;
    this.patchCtx = this.patch.getContext("2d", { willReadFrequently: true });
    this.objectTurn = 0;
    this.ms = 0; // time the models took at the last update, for the debug line
  }

  get running() {
    return !!this.video.srcObject;
  }

  // keys: "expressions", "gestes", "objets" (the object detector and the image classifier).
  async load(keys, onProgress) {
    const models = keys.flatMap((k) => (k === "objets" ? ["objets", "images"] : [k]));
    Object.assign(this.tasks, await vision.load(models, { onProgress }));
  }

  has(key) {
    return key === "couleurs" || (key === "objets" ? !!this.tasks.objets : !!this.tasks[key]);
  }

  async start() {
    if (!this.running) await startCamera(this.video, "user");
  }

  stop() {
    stopCamera(this.video);
  }

  // senses: what the game needs now, e.g. ["expressions", "gestes"].
  need(senses) {
    this.want = new Set(senses);
    for (const k of ["gestes", "couleurs", "objets"]) {
      if (!this.want.has(k)) {
        if (k === "gestes") this.frame.hands = [];
        if (k === "couleurs") this.frame.colors = null;
        if (k === "objets") this.frame.objects = this.frame.categories = [];
      }
    }
  }

  faceLost(now) {
    return now - this.faceAt;
  }

  update(now) {
    const v = this.video;
    if (!v.srcObject || v.readyState < 2 || !v.videoWidth) return;
    // A new camera image only: the same picture twice tells nothing new.
    if (v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    const t0 = performance.now();
    const due = (k) => this.want.has(k) && this.has(k) && now - (this.last[k] ?? -1) >= PACE[k];
    try {
      if (due("expressions")) {
        this.last.expressions = now;
        const r = this.tasks.expressions.detectForVideo(v, vision.stamp());
        const lm = r.faceLandmarks?.[0];
        if (lm) {
          // As the player sees the mirror: the nose tip, and what drawing on the face needs.
          const p = (i) => ({ x: 1 - lm[i].x, y: lm[i].y });
          const aspect = v.videoWidth / v.videoHeight;
          const eyes = [p(33), p(263)];
          this.frame.face = {
            x: 1 - lm[1].x,
            y: lm[1].y,
            size: Math.abs(lm[454].x - lm[234].x),
            top: p(10),
            chin: p(152),
            mouth: { x: 1 - (lm[13].x + lm[14].x) / 2, y: (lm[13].y + lm[14].y) / 2 },
            cheeks: [p(234), p(454)],
            // Head tilt, in the mirror, in radians.
            roll: Math.atan2(eyes[0].y - eyes[1].y, (eyes[0].x - eyes[1].x) * aspect),
          };
          this.frame.blend = Object.fromEntries((r.faceBlendshapes?.[0]?.categories ?? []).map((c) => [c.categoryName, c.score]));
          this.faceAt = now;
        } else {
          this.frame.face = null;
          this.frame.blend = null;
        }
      }
      // One more model per camera image at most, to keep the phone fluid.
      if (due("gestes")) {
        this.last.gestes = now;
        const r = this.tasks.gestes.recognizeForVideo(v, vision.stamp());
        this.frame.hands = r.gestures.map((g, i) => ({
          gesture: g[0]?.categoryName ?? "None",
          score: g[0]?.score ?? 0,
          fingers: fingerCount(r.landmarks[i]),
          // The middle of the hand on the mirror, to draw it.
          x: 1 - r.landmarks[i][9].x,
          y: r.landmarks[i][9].y,
        }));
      } else if (due("objets")) {
        this.last.objets = now;
        // The detector and the classifier take turns, as in Duel IA's hunt.
        if (this.objectTurn++ % 2 === 0) this.frame.objects = this.tasks.objets.detectForVideo(v, vision.stamp()).detections;
        else this.frame.categories = this.tasks.images.classifyForVideo(v, vision.stamp(), { regionOfInterest: { left: 0.15, top: 0.15, right: 0.85, bottom: 0.85 } }).classifications[0]?.categories ?? [];
      } else if (due("couleurs")) {
        this.last.couleurs = now;
        // The middle 40 % of the image.
        const s = Math.min(v.videoWidth, v.videoHeight) * 0.4;
        this.patchCtx.drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, PATCH, PATCH);
        this.frame.colors = analyzeColors(this.patchCtx.getImageData(0, 0, PATCH, PATCH).data);
      }
    } catch (e) {
      // A model can fail on one image (e.g. while the camera starts): skip it.
      console.warn("senses:", e?.message ?? e);
    }
    this.ms = performance.now() - t0;
  }
}
