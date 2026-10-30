// The game's words, in English and in French. English unless the player picks French in the
// settings. `t(key, ...args)` gives the text for a key in the current language; entries that
// need numbers or names are functions.

const W = {
  en: {
    "load.init": "Starting",
    "load.engine": "Starting the engine",
    "load.ships": "Building the ships",
    "load.nebulae": "Lighting the nebulae",
    "load.ready": "Ready",
    "load.nowebgl": "This browser cannot display WebGL2.",
    "load.noengine": "engine not found",
    bomb: "Bomb",
    "load.error": (m) => `The game cannot start: ${m}`,

    "title.record": "Best",
    "title.play": "Launch",
    "title.daily": "Daily challenge",
    "title.hangar": "Hangar",
    "title.settings": "Settings",
    "title.dailyBest": (n) => `Best ${n}`,
    crystals: (n) => `${n} ${n === "1" ? "crystal" : "crystals"}`,

    sector: (n) => `Sector ${n}`,
    loop: (n) => `Loop ${n}`,
    "hud.level": "LVL",
    "hint.touch": "Slide anywhere to fly",
    "hint.mouse": "The ship follows the mouse · right click: bomb",
    "daily.prefix": "Daily challenge",

    "choice.title": "Upgrade",
    "choice.sub": (n) => `Level ${n} · Pick a module`,
    "card.level": (r, n) => `${r} · level ${n}`,

    "pause.title": "Pause",
    "pause.modules": "Modules",
    "pause.resume": "Resume",
    "pause.quit": "Give up",

    "cleared.title": "Sector cleared",
    "cleared.reward": "Reward · pick one",
    continue: "Continue",
    "alert.l1": "Alert · massive signature",
    "alert.l3": "Interception imminent",
    phase: (n) => `Phase ${n}`,
    overdrive: "Overdrive",

    "row.score": "Score",
    "row.kills": "Kills",
    "row.grazes": "Grazes",
    "row.crystals": "Crystals",
    "row.reached": "Reached",
    "row.time": "Time",
    "row.level": "Level",
    "row.sectors": "Sectors",
    "row.endings": "Endings seen",
    duration: (m, s) => `${m} min ${s}`,
    record: "record",

    "end.score": "Score",
    "end.destroyed": "Ship destroyed",
    "end.dailyDestroyed": "Daily challenge · ship destroyed",
    "end.abandoned": "Mission abandoned",
    "end.newRecord": "New record",
    "end.gain": (g, total) => `+${t("crystals", g)} · ${total} in all`,
    "end.replay": "Play again",
    "end.share": "Share",
    "end.copied": "Copied",
    "end.hangar": "Hangar",
    "end.home": "Home",

    "victory.title": "Victory",
    "victory.sub": (daily, ship) => `${daily ? "Daily challenge · " : ""}All ten sectors · ${ship}`,
    "victory.gain": (g, b, total) => `+${t("crystals", g)} (${b} for the ending) · ${total} in all`,
    "victory.thanks": "Thank you for playing.",
    "victory.home": "Back to home",
    epilogue: ["The Architect has fallen.", "The Void closes behind you.", "Beyond the last nebula, there is no more war.", "Only light."],
    theEnd: "The End",
    skip: "Tap to skip",
    "share.end": (time, score, ship) => `I finished Nébula: all ten sectors in ${time}, ${score} points, flying the ${ship}.`,
    "share.run": (daily, date, score, where, place, ship) => `${daily ? `Nébula · Daily challenge of ${date}` : "Nébula"}: ${score} points, ${where.toLowerCase()} (${place}) flying the ${ship}.`,

    "hangar.sub": "Choose your ship",
    "hangar.balance": "Crystals",
    "hangar.fly": "Fly",
    "hangar.choose": (name) => `Choose the ${name}`,
    "hangar.unlock": "Unlock",
    "stat.coque": "hull",
    "stat.feu": "firepower",
    "stat.vitesse": "speed",
    "stat.bombes": "bombs",

    "settings.sub": "Options",
    "settings.title": "Settings",
    "settings.music": "Music",
    "settings.effects": "Sound effects",
    "settings.sensitivity": "Sensitivity",
    "settings.decor": "Background",
    "settings.decor.vif": "Vivid",
    "settings.decor.doux": "Soft",
    "settings.decor.sombre": "Dark",
    "settings.quality": "Quality",
    "settings.quality.auto": "Auto",
    "settings.quality.haute": "High",
    "settings.quality.eco": "Eco",
    "settings.language": "Language",
    "settings.help":
      "<b>Touch</b>: slide anywhere, the ship follows your finger and fires on its own. Two fingers: bomb.<br>" +
      "<b>Mouse</b>: the ship follows the pointer, <b>right click</b> bomb, <b>left click</b> overdrive.<br>" +
      "<b>Keyboard</b>: arrows or WASD, <b>Space</b> bomb, <b>Shift</b> overdrive, <b>Esc</b> pause.<br>" +
      "<b>Gamepad</b>: left stick, <b>A</b> bomb, <b>B</b> overdrive.<br>" +
      "<b>Glowing rings</b> mark what you can pick up: experience, crystals, repairs, bombs.<br>" +
      "<b>iPhone</b>: Share → Add to Home Screen, and the game opens full screen like an app.",
    back: "Back",
    rotate: "Turn your phone upright to play",
    "settings.photo": "Photosensitive mode",
    on: "On",
    off: "Off",
    "warn.sub": "Before you play",
    "warn.title": "Photosensitivity warning",
    "warn.text":
      "A very small number of people may have a seizure when they see certain images, such as flashing lights or patterns. " +
      "Nébula is full of explosions, flashes and fast bullets. If you or anyone in your family has epilepsy, talk to a doctor before playing. " +
      "Stop at once and see a doctor if you feel dizzy, see blurred vision, twitch, or lose awareness while playing.",
    "warn.mode": "Photosensitive mode removes every strobe, turns flashes into slow, faint glows and calms the camera. You can change it at any time in Settings.",
    "warn.safe": "Play in photosensitive mode",
    "warn.normal": "Play normally",
  },
  fr: {
    "load.init": "Initialisation",
    "load.engine": "Allumage du moteur",
    "load.ships": "Forge des vaisseaux",
    "load.nebulae": "Préparation des nébuleuses",
    "load.ready": "Prêt",
    "load.nowebgl": "Ce navigateur ne sait pas afficher WebGL2.",
    "load.noengine": "moteur introuvable",
    bomb: "Bombe",
    "load.error": (m) => `Impossible de lancer le jeu : ${m}`,

    "title.record": "Record",
    "title.play": "Décoller",
    "title.daily": "Défi du jour",
    "title.hangar": "Hangar",
    "title.settings": "Réglages",
    "title.dailyBest": (n) => `Record ${n}`,
    crystals: (n) => `${n} ${n === "0" || n === "1" ? "cristal" : "cristaux"}`,

    sector: (n) => `Secteur ${n}`,
    loop: (n) => `Boucle ${n}`,
    "hud.level": "NIV",
    "hint.touch": "Glissez n'importe où pour piloter",
    "hint.mouse": "Le vaisseau suit la souris · clic droit : bombe",
    "daily.prefix": "Défi du jour",

    "choice.title": "Amélioration",
    "choice.sub": (n) => `Niveau ${n} · Choisissez un module`,
    "card.level": (r, n) => `${r} · niveau ${n}`,

    "pause.title": "Pause",
    "pause.modules": "Modules",
    "pause.resume": "Reprendre",
    "pause.quit": "Abandonner",

    "cleared.title": "Secteur nettoyé",
    "cleared.reward": "Récompense · choisissez",
    continue: "Continuer",
    "alert.l1": "Alerte · signature massive",
    "alert.l3": "Interception imminente",
    phase: (n) => `Phase ${n}`,
    overdrive: "Surcharge",

    "row.score": "Score",
    "row.kills": "Destructions",
    "row.grazes": "Frôlements",
    "row.crystals": "Cristaux",
    "row.reached": "Atteint",
    "row.time": "Durée",
    "row.level": "Niveau",
    "row.sectors": "Secteurs",
    "row.endings": "Fins vues",
    duration: (m, s) => `${m} min ${s}`,
    record: "record",

    "end.score": "Score",
    "end.destroyed": "Vaisseau détruit",
    "end.dailyDestroyed": "Défi du jour · vaisseau détruit",
    "end.abandoned": "Mission abandonnée",
    "end.newRecord": "Nouveau record",
    "end.gain": (g, total) => `+${t("crystals", g)} · ${total} au total`,
    "end.replay": "Rejouer",
    "end.share": "Partager",
    "end.copied": "Copié",
    "end.hangar": "Hangar",
    "end.home": "Accueil",

    "victory.title": "Victoire",
    "victory.sub": (daily, ship) => `${daily ? "Défi du jour · " : ""}Les dix secteurs · ${ship}`,
    "victory.gain": (g, b, total) => `+${t("crystals", g)} (dont ${b} pour la fin) · ${total} au total`,
    "victory.thanks": "Merci d'avoir joué.",
    "victory.home": "Retour à l'accueil",
    epilogue: ["L'Architecte est tombé.", "Le Néant se referme derrière vous.", "Au-delà de la dernière nébuleuse, il n'y a plus de guerre.", "Seulement la lumière."],
    theEnd: "Fin",
    skip: "Toucher pour passer",
    "share.end": (time, score, ship) => `J'ai terminé Nébula : les dix secteurs en ${time}, ${score} points, avec ${/^[AEIOUÉ]/.test(ship) ? "l'" : "le "}${ship}.`,
    "share.run": (daily, date, score, where, place, ship) => `${daily ? `Nébula · Défi du ${date}` : "Nébula"} : ${score} points, ${where.toLowerCase()} (${place}) avec ${/^[AEIOUÉ]/.test(ship) ? "l'" : "le "}${ship}.`,

    "hangar.sub": "Choisissez votre vaisseau",
    "hangar.balance": "Cristaux",
    "hangar.fly": "Piloter",
    "hangar.choose": (name) => `Choisir ${name}`,
    "hangar.unlock": "Débloquer",
    "stat.coque": "coque",
    "stat.feu": "feu",
    "stat.vitesse": "vitesse",
    "stat.bombes": "bombes",

    "settings.sub": "Options",
    "settings.title": "Réglages",
    "settings.music": "Musique",
    "settings.effects": "Effets",
    "settings.sensitivity": "Sensibilité",
    "settings.decor": "Décor",
    "settings.decor.vif": "Vif",
    "settings.decor.doux": "Doux",
    "settings.decor.sombre": "Sombre",
    "settings.quality": "Qualité",
    "settings.quality.auto": "Auto",
    "settings.quality.haute": "Haute",
    "settings.quality.eco": "Éco",
    "settings.language": "Langue",
    "settings.help":
      "<b>Tactile</b> : glissez n'importe où, le vaisseau suit le mouvement de votre doigt. Il tire tout seul. Deux doigts : bombe.<br>" +
      "<b>Souris</b> : le vaisseau suit le pointeur, <b>clic droit</b> bombe, <b>clic gauche</b> surcharge.<br>" +
      "<b>Clavier</b> : flèches ou ZQSD, <b>Espace</b> bombe, <b>Maj</b> surcharge, <b>Échap</b> pause.<br>" +
      "<b>Manette</b> : stick gauche, <b>A</b> bombe, <b>B</b> surcharge.<br>" +
      "<b>Les anneaux lumineux</b> entourent ce qui se ramasse : expérience, cristaux, réparations, bombes.<br>" +
      "<b>iPhone</b> : Partager → Sur l'écran d'accueil, et le jeu s'ouvre en plein écran comme une appli.",
    back: "Retour",
    rotate: "Tournez votre téléphone en portrait pour jouer",
    "settings.photo": "Mode photosensible",
    on: "Activé",
    off: "Désactivé",
    "warn.sub": "Avant de jouer",
    "warn.title": "Avertissement photosensibilité",
    "warn.text":
      "Chez un très petit nombre de personnes, certaines images, comme des lumières qui clignotent ou des motifs, peuvent provoquer une crise d'épilepsie. " +
      "Nébula est rempli d'explosions, de flashs et de tirs rapides. Si vous ou un membre de votre famille êtes épileptique, consultez un médecin avant de jouer. " +
      "Arrêtez immédiatement et consultez un médecin si vous ressentez un vertige, un trouble de la vue, des contractions ou une perte de conscience en jouant.",
    "warn.mode": "Le mode photosensible supprime tous les clignotements, change les flashs en lueurs lentes et faibles et calme la caméra. Vous pouvez le changer à tout moment dans les Réglages.",
    "warn.safe": "Jouer en mode photosensible",
    "warn.normal": "Jouer normalement",
  },
};

export const LANGS = ["en", "fr"];
export const WORDS = W;
let lang = "en";

export function setLang(l) {
  lang = W[l] ? l : "en";
  if (typeof document !== "undefined") document.documentElement.lang = lang;
}

export const getLang = () => lang;
export const locale = () => (lang === "fr" ? "fr-FR" : "en-US");

export function t(key, ...args) {
  const v = W[lang][key] ?? W.fr[key] ?? key;
  return typeof v === "function" ? v(...args) : v;
}

// The static texts of the page: elements marked data-t (text) or data-t-html (markup we wrote).
export function translatePage(root = document) {
  for (const el of root.querySelectorAll("[data-t]")) el.textContent = t(el.dataset.t);
  for (const el of root.querySelectorAll("[data-t-html]")) el.innerHTML = t(el.dataset.tHtml);
  for (const el of root.querySelectorAll("[data-t-aria]")) el.setAttribute("aria-label", t(el.dataset.tAria));
}
