// The player's camera: the back one to show objects, the front one to play
// with the body. The image fills its half of the screen (like object-fit:
// cover), mirrored for the front camera, and map() turns the AI's normalised
// coordinates (0..1 of the video) into pixels of the screen.

let stream = null;

export async function start(video, facing) {
  stop(video);
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("ce navigateur ne donne pas accès à la caméra (il faut une page en https)");
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (e) {
    throw new Error(e?.name === "NotAllowedError" ? "l'accès à la caméra a été refusé : autorisez-le dans les réglages du navigateur, puis réessayez" : `la caméra n'a pas pu s'ouvrir (${e?.message ?? e})`);
  }
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  if (!video.videoWidth) await new Promise((r) => video.addEventListener("loadedmetadata", r, { once: true }));
  video.classList.toggle("mirror", facing === "user");
}

export function stop(video) {
  for (const t of stream?.getTracks() ?? []) t.stop();
  stream = null;
  if (video) video.srcObject = null;
}

// rect: the video's half of the screen, in pixels of the drawing canvas.
// Returns map(nx, ny) -> [x, y] and the inverse, unmap(x, y) -> [nx, ny].
export function mapper(video, rect, mirror) {
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = Math.max(rect.w / vw, rect.h / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const ox = rect.x + (rect.w - dw) / 2;
  const oy = rect.y + (rect.h - dh) / 2;
  return {
    map: (nx, ny) => [ox + (mirror ? 1 - nx : nx) * dw, oy + ny * dh],
    unmap: (x, y) => {
      const nx = (x - ox) / dw;
      return [mirror ? 1 - nx : nx, (y - oy) / dh];
    },
    scale: dw,
  };
}
