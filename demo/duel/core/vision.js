// The AI models of Duel IA and Le Donjon, all run by MediaPipe (Google,
// Apache 2.0) in WebAssembly: single-threaded, ordinary 32-bit memory, which
// iOS accepts. Each game loads only the models it needs, with a progress bar;
// a model loaded once stays ready for the other games.

import { FilesetResolver, ObjectDetector, ImageClassifier, FaceDetector, FaceLandmarker, PoseLandmarker, HandLandmarker, GestureRecognizer } from "../mediapipe/vision_bundle.mjs";

const here = (path) => new URL(`../${path}`, import.meta.url).href;

export const MODELS = {
  objets: {
    name: "détecteur d'objets",
    file: "modeles/efficientdet_lite0.tflite",
    bytes: 4602795,
    // 8-bit models: the graphics chip hands them float tensors they cannot take.
    delegates: ["CPU"],
    create: (fileset, baseOptions) => ObjectDetector.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", scoreThreshold: 0.3, maxResults: 8 }),
  },
  images: {
    name: "reconnaissance d'images",
    file: "modeles/efficientnet_lite0.tflite",
    bytes: 5434517,
    delegates: ["CPU"],
    create: (fileset, baseOptions) => ImageClassifier.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", maxResults: 5 }),
  },
  visage: {
    name: "détecteur de visage",
    file: "modeles/blaze_face_short_range.tflite",
    bytes: 229746,
    create: (fileset, baseOptions) => FaceDetector.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", minDetectionConfidence: 0.5 }),
  },
  corps: {
    name: "squelette du corps",
    file: "modeles/pose_landmarker_lite.task",
    bytes: 5777746,
    create: (fileset, baseOptions) => PoseLandmarker.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", numPoses: 1 }),
  },
  mains: {
    name: "points des mains",
    file: "modeles/hand_landmarker.task",
    bytes: 7819105,
    create: (fileset, baseOptions) => HandLandmarker.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", numHands: 2 }),
  },
  expressions: {
    name: "lecteur d'expressions",
    file: "modeles/face_landmarker.task",
    bytes: 3758596,
    create: (fileset, baseOptions) => FaceLandmarker.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", numFaces: 1, outputFaceBlendshapes: true }),
  },
  gestes: {
    name: "lecteur de gestes",
    file: "modeles/gesture_recognizer.task",
    bytes: 8373440,
    create: (fileset, baseOptions) => GestureRecognizer.createFromOptions(fileset, { baseOptions, runningMode: "VIDEO", numHands: 2 }),
  },
};

const sizeMo = (bytes) => (bytes / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 });
export const describe = (keys) => keys.map((k) => `${MODELS[k].name} (${sizeMo(MODELS[k].bytes)} Mo)`).join(" + ");

let fileset = null;
const ready = {};

async function download(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`téléchargement impossible (erreur ${res.status})`);
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    onBytes((n += value.length));
  }
  const bytes = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  return bytes;
}

// Loads the models `keys` (see MODELS); onProgress(fraction, message) in French.
// The graphics chip is tried first, then the processor. Resolves { key: task }.
export async function load(keys, { onProgress } = {}) {
  const todo = keys.filter((k) => !ready[k]);
  const total = todo.reduce((n, k) => n + MODELS[k].bytes, 0);
  let done = 0;
  if (!fileset) {
    onProgress?.(0, "Démarrage du moteur WebAssembly…");
    fileset = await FilesetResolver.forVisionTasks(here("mediapipe/wasm"));
  }
  for (const k of todo) {
    const m = MODELS[k];
    const bytes = await download(here(m.file), (n) => onProgress?.((done + n) / total, `Chargement du ${m.name} · ${sizeMo(done + n)} / ${sizeMo(total)} Mo`));
    done += m.bytes;
    onProgress?.(done / total, `Mise en route du ${m.name}…`);
    let task = null;
    let firstError = null;
    for (const delegate of new URLSearchParams(location.search).has("cpu") ? ["CPU"] : m.delegates ?? ["GPU", "CPU"]) {
      try {
        // The buffer is handed over: each attempt gets its own copy.
        task = await m.create(fileset, { modelAssetBuffer: bytes.slice(), delegate });
        task.delegate = delegate;
        // A blank image first: some failures only show at the first run.
        warmUp(task);
        break;
      } catch (e) {
        firstError ??= e;
        task?.close?.();
        task = null;
      }
    }
    if (!task) throw new Error(`le ${m.name} n'a pas pu démarrer (${firstError?.message ?? firstError})`);
    ready[k] = task;
  }
  onProgress?.(1, "Prêt");
  return Object.fromEntries(keys.map((k) => [k, ready[k]]));
}

function warmUp(task) {
  const blank = document.createElement("canvas");
  blank.width = blank.height = 64;
  blank.getContext("2d").fillRect(0, 0, 64, 64);
  if (task.detectForVideo) task.detectForVideo(blank, stamp());
  else if (task.recognizeForVideo) task.recognizeForVideo(blank, stamp());
  else task.classifyForVideo(blank, stamp());
}

// Where the models run, for the panel: "la puce graphique" or "le processeur".
export const where = (tasks) => (Object.values(tasks).every((t) => t.delegate === "GPU") ? "la puce graphique" : Object.values(tasks).some((t) => t.delegate === "GPU") ? "la puce graphique et le processeur" : "le processeur");

// MediaPipe wants strictly increasing timestamps for each task.
let last = 0;
export function stamp() {
  last = Math.max(last + 1, performance.now());
  return last;
}
