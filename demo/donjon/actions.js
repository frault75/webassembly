// What the player does in front of the camera, and how each action is read
// from what the models see. A frame of the senses (see senses.js) is:
//   face:   { x, y } of the nose, as the player sees the mirror (0..1), or null
//   blend:  the face's expression scores (MediaPipe blendshapes, 0..1)
//   hands:  [{ gesture, score, fingers }] for each hand seen
//   colors: { rouge, bleu, vert, jaune }: share of the middle of the image in that colour
// level(frame) is 1 or more when the action is done; the larger, the clearer.

const hand = (name) => (f) => Math.max(0, ...f.hands.map((h) => (h.gesture === name ? h.score / 0.5 : 0)));
const blend = (f, name) => f.blend?.[name] ?? 0;

export const ACTIONS = {
  poing: { icon: "✊", label: "Ferme le poing", sense: "gestes", hold: 0.3, level: hand("Closed_Fist") },
  paume: { icon: "✋", label: "Main ouverte", sense: "gestes", hold: 0.3, level: hand("Open_Palm") },
  index: { icon: "☝️", label: "Lève l'index", sense: "gestes", hold: 0.3, level: hand("Pointing_Up") },
  victoire: { icon: "✌️", label: "Fais le V", sense: "gestes", hold: 0.3, level: hand("Victory") },
  pouce: { icon: "👍", label: "Pouce levé", sense: "gestes", hold: 0.3, level: hand("Thumb_Up") },
  pouce_bas: { icon: "👎", label: "Pouce en bas", sense: "gestes", hold: 0.3, level: hand("Thumb_Down") },
  cornes: { icon: "🤟", label: "Pouce, index et petit doigt", sense: "gestes", hold: 0.3, level: hand("ILoveYou") },
  sourire: { icon: "😁", label: "Souris grand", sense: "expressions", hold: 0.3, level: (f) => (blend(f, "mouthSmileLeft") + blend(f, "mouthSmileRight")) / 2 / 0.55 },
  bouche: { icon: "😮", label: "Ouvre grand la bouche", sense: "expressions", hold: 0.3, level: (f) => blend(f, "jawOpen") / 0.45 },
  bisou: { icon: "😗", label: "Fais un bisou", sense: "expressions", hold: 0.3, level: (f) => blend(f, "mouthPucker") / 0.55 },
  // One eye shut, the other open: the difference counts, so a squint while smiling does not.
  clin: {
    icon: "😉",
    label: "Fais un clin d'œil",
    sense: "expressions",
    hold: 0.25,
    level: (f) => {
      const l = blend(f, "eyeBlinkLeft");
      const r = blend(f, "eyeBlinkRight");
      return Math.min(Math.max(l, r) / 0.45, Math.abs(l - r) / 0.3);
    },
  },
  sourcils: { icon: "🤨", label: "Lève les sourcils", sense: "expressions", hold: 0.3, level: (f) => blend(f, "browInnerUp") / 0.55 },
  yeux: { icon: "😌", label: "Ferme les yeux", sense: "expressions", hold: 0.8, level: (f) => Math.min(blend(f, "eyeBlinkLeft"), blend(f, "eyeBlinkRight")) / 0.45 },
  rouge: { icon: "🟥", label: "Montre du rouge", sense: "couleurs", hold: 0.4, level: (f) => (f.colors?.rouge ?? 0) / COLOR_MIN },
  bleu: { icon: "🟦", label: "Montre du bleu", sense: "couleurs", hold: 0.4, level: (f) => (f.colors?.bleu ?? 0) / COLOR_MIN },
  vert: { icon: "🟩", label: "Montre du vert", sense: "couleurs", hold: 0.4, level: (f) => (f.colors?.vert ?? 0) / COLOR_MIN },
  jaune: { icon: "🟨", label: "Montre du jaune", sense: "couleurs", hold: 0.4, level: (f) => (f.colors?.jaune ?? 0) / COLOR_MIN },
};

export const emptyFrame = () => ({ face: null, blend: null, hands: [], colors: null, objects: [], categories: [] });

// ---------- colours ----------

// The share of the middle of the image a colour must cover: an object held up
// to the camera, not a detail of the room.
export const COLOR_MIN = 0.22;

// rgba: pixels of the middle of the image (Uint8ClampedArray, 4 bytes each).
// Saturated colours only: skin, walls and grey light do not count.
export function analyzeColors(rgba) {
  const n = rgba.length / 4;
  const count = { rouge: 0, bleu: 0, vert: 0, jaune: 0 };
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] / 255;
    const g = rgba[i + 1] / 255;
    const b = rgba[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const v = max;
    const s = max === 0 ? 0 : (max - min) / max;
    if (s < 0.35 || v < 0.2) continue;
    let h;
    if (max === min) continue;
    if (max === r) h = (60 * ((g - b) / (max - min)) + 360) % 360;
    else if (max === g) h = 60 * ((b - r) / (max - min)) + 120;
    else h = 60 * ((r - g) / (max - min)) + 240;
    if ((h < 10 || h > 338) && s > 0.55 && v > 0.25) count.rouge++;
    else if (h >= 42 && h <= 68 && s > 0.5 && v > 0.45) count.jaune++;
    else if (h >= 80 && h <= 165 && v > 0.2) count.vert++;
    else if (h >= 190 && h <= 255 && s > 0.4 && v > 0.2) count.bleu++;
  }
  for (const k in count) count[k] /= n;
  return count;
}

// ---------- hands as answers ----------

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z - b.z) * 0.5);

// Fingers held out, thumb included (in France one counts from the thumb).
export function fingerCount(h) {
  if (!h || h.length < 21) return 0;
  const w = h[0];
  const palm = dist(h[0], h[9]);
  let n = dist(h[4], h[17]) > dist(h[3], h[17]) && dist(h[4], h[5]) > 0.35 * palm ? 1 : 0;
  for (const [tip, pip, mcp] of [[8, 6, 5], [12, 10, 9], [16, 14, 13], [20, 18, 17]]) {
    if (dist(h[tip], w) > dist(h[pip], w) * 1.12 && dist(h[tip], w) > dist(h[mcp], w) * 1.35) n++;
  }
  return n;
}

// The answer a hand gives to a menu: a number of fingers 1 to 4, "oui" (thumb up,
// when the menu has no numbers), "non" (open hand) or null.
export function handAnswer(frame, numbered) {
  let best = null;
  for (const h of frame.hands) {
    let a = null;
    if (h.gesture === "Open_Palm" && h.score > 0.5) a = "non";
    else if (h.gesture === "Thumb_Up" && h.score > 0.5) a = numbered ? 1 : "oui";
    else if (h.gesture === "Pointing_Up" && h.score > 0.5) a = 1;
    else if (h.gesture === "Victory" && h.score > 0.5) a = 2;
    else if (h.gesture !== "Closed_Fist" && h.fingers >= 1 && h.fingers <= 4) a = h.fingers;
    if (a !== null && !(typeof a === "number" && !numbered)) best ??= a;
  }
  return best;
}
