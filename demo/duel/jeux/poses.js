// The poses of "Imite la pose": how to recognise each one on the body's
// landmarks (MediaPipe Pose: normalised image coordinates, y down), and how
// the avatar shows it. Lengths are measured in shoulder widths, so the rules
// do not depend on how far the player stands.

const NEUTRAL = [
  [Math.PI * 0.58, 0.05],
  [Math.PI * 0.42, -0.05],
];

function body(lm) {
  const p = { nose: lm[0], ls: lm[11], rs: lm[12], le: lm[13], re: lm[14], lw: lm[15], rw: lm[16] };
  p.sw = Math.hypot(p.ls.x - p.rs.x, p.ls.y - p.rs.y) || 1e-6;
  p.sy = (p.ls.y + p.rs.y) / 2;
  p.cx = (p.ls.x + p.rs.x) / 2;
  return p;
}

const raised = (p, w) => w.y < p.nose.y - 0.2 * p.sw;
const down = (p, w) => w.y > p.sy + 0.2 * p.sw;

// The avatar's arms are given per side of the screen (it faces you, as in a
// mirror): [shoulder angle, elbow bend] in radians, 0 pointing right, π/2 down.
// "Ta main droite" shows on the right of the mirrored camera, so the avatar
// raises the arm on the right of the screen.
export const POSES = [
  {
    name: "Les deux bras en l'air",
    arms: [[-Math.PI * 0.62, 0.1], [-Math.PI * 0.38, -0.1]],
    check: (p) => p.lw.y < p.nose.y - 0.9 * p.sw && p.rw.y < p.nose.y - 0.9 * p.sw && p.le.y < p.ls.y - 0.45 * p.sw && p.re.y < p.rs.y - 0.45 * p.sw,
  },
  {
    name: "Les bras en croix",
    arms: [[Math.PI, 0], [0, 0]],
    check: (p) => Math.abs(p.lw.y - p.ls.y) < 0.6 * p.sw && Math.abs(p.rw.y - p.rs.y) < 0.6 * p.sw && Math.abs(p.lw.x - p.rw.x) > 2.4 * p.sw,
  },
  {
    name: "Lève la main droite",
    arms: [NEUTRAL[0], [-Math.PI * 0.42, -0.05]],
    check: (p) => raised(p, p.rw) && down(p, p.lw),
  },
  {
    name: "Lève la main gauche",
    arms: [[-Math.PI * 0.58, 0.05], NEUTRAL[1]],
    check: (p) => raised(p, p.lw) && down(p, p.rw),
  },
  {
    name: "Les mains sur la tête",
    arms: [[-Math.PI * 0.92, 1.9], [-Math.PI * 0.08, -1.9]],
    check: (p) =>
      [p.lw, p.rw].every((w) => w.y < p.sy - 0.3 * p.sw && w.y > p.nose.y - 1.3 * p.sw && Math.abs(w.x - p.nose.x) < 0.9 * p.sw) &&
      [[p.le, p.ls], [p.re, p.rs]].every(([e, s]) => Math.abs(e.x - p.cx) > Math.abs(s.x - p.cx) * 0.9 && e.y > s.y - 0.5 * p.sw),
  },
  {
    name: "Penche-toi sur le côté",
    arms: NEUTRAL,
    tilt: 0.3,
    check: (p) => Math.abs(Math.atan2(p.ls.y - p.rs.y, Math.abs(p.ls.x - p.rs.x))) > 0.3,
  },
  {
    name: "Croise les bras",
    arms: [[Math.PI * 0.35, -1.2], [Math.PI * 0.65, 1.2]],
    check: (p) =>
      [p.lw, p.rw].every((w) => w.y > p.sy && w.y < p.sy + 1.6 * p.sw) &&
      // Crossed: each wrist is on the other side of the body from its own shoulder.
      Math.sign(p.lw.x - p.cx) !== Math.sign(p.ls.x - p.cx) && Math.sign(p.rw.x - p.cx) !== Math.sign(p.rs.x - p.cx),
  },
];

export { NEUTRAL };

// Does the body (33 landmarks) hold this pose? False when the upper body is not visible.
export function holds(pose, landmarks) {
  if (!landmarks) return false;
  const visible = [0, 11, 12, 13, 14, 15, 16].every((i) => landmarks[i] && (landmarks[i].visibility ?? 1) > 0.3);
  return visible && pose.check(body(landmarks));
}

// The bones drawn over the camera: shoulders, arms and torso.
export const BONES = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
];
