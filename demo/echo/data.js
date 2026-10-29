// The words of the game: the five depths, the perks, the journal's pages.

export const THEMES = [
  { name: "Les Caves", text: "Pierre humide, tonneaux, silence." },
  { name: "Les Égouts", text: "L'eau garde chaque son. Chaque pas sonne." },
  { name: "Les Catacombes", text: "Galeries basses, murs d'os." },
  { name: "Le Sanctuaire", text: "Des salles immenses. Votre souffle revient de loin." },
  { name: "L'Abîme", text: "Les murs sont chauds. Ils respirent." },
];

export const theme = (depth) => THEMES[Math.min(depth, THEMES.length - 1)];

// Each perk multiplies (or adds to) the engine's perk values; they stack.
export const PERKS = [
  { g: "pas", c: "#9fd0ff", name: "Pas de velours", text: "Vos pas font un tiers de bruit en moins.", apply: (p) => (p[0] *= 0.65) },
  { g: "onde", c: "#e6f2ff", name: "Écho persistant", text: "Ce que le son révèle reste visible 40 % plus longtemps.", apply: (p) => (p[1] *= 1.4) },
  { g: "pierre", c: "#ffb878", name: "Poches profondes", text: "Deux pierres de plus, et la place pour les garder.", apply: (p, s) => ((p[2] += 2), (s.stones += 2)) },
  { g: "oreille", c: "#ff8a78", name: "Oreille fine", text: "Les sons des créatures révèlent plus loin, plus longtemps.", apply: (p) => ((p[3] *= 1.6), (p[10] *= 1.3)) },
  { g: "coeur", c: "#9fd0ff", name: "Sang-froid", text: "Il faut faire plus de bruit pour qu'ils vous entendent.", apply: (p) => (p[4] *= 0.8) },
  { g: "vent", c: "#9fd0ff", name: "Course légère", text: "Courir fait 30 % de bruit en moins.", apply: (p) => (p[5] *= 0.7) },
  { g: "mains", c: "#e6f2ff", name: "Claque", text: "Votre claquement de mains porte 40 % plus loin.", apply: (p) => (p[6] *= 1.4) },
  { g: "souffle", c: "#ff6a5a", name: "Second souffle", text: "Une fois, vous échapperez à leur prise.", apply: (p) => (p[7] += 1) },
  { g: "cloche", c: "#6dffa4", name: "Carillon", text: "La porte de sortie chante plus fort et se laisse mieux voir.", apply: (p) => (p[8] *= 1.8) },
  { g: "impact", c: "#ffb878", name: "Pierre sonore", text: "Les pierres lancées révèlent une zone bien plus large.", apply: (p) => (p[9] *= 1.5) },
  { g: "jambes", c: "#9fd0ff", name: "Jambes", text: "Vous courez 12 % plus vite.", apply: (p) => (p[11] *= 1.12) },
  { g: "memoire", c: "#d9c8ff", name: "Mémoire", text: "Tout ce que vous voyez s'efface plus lentement.", apply: (p) => ((p[1] *= 1.2), (p[10] *= 1.2)) },
];

// The journal of the last expedition, found one page at a time, in order.
export const PAGES = [
  "Jour un. La corde a cédé derrière nous. Ici, aucune lumière ne tient : les lampes s'éteignent d'elles-mêmes, comme soufflées.",
  "Quand on frappe dans ses mains, les murs répondent. Pendant une seconde, on voit. Puis le noir revient, plus épais qu'avant.",
  "Marcel dit qu'il a entendu quelqu'un claquer des doigts, loin devant. Nous étions tous immobiles.",
  "Les caves sont pleines de tonneaux. Le vin a tourné en pierre. Qui buvait, ici ?",
  "Sur un mur, des milliers d'oreilles sculptées. Pas un seul œil.",
  "Ne courez pas. Ils entendent les pas qui courent. Ils n'entendent presque pas ceux qui hésitent.",
  "J'ai jeté une pierre au fond d'un couloir. Elle est tombée, et quelque chose est allé voir. Ça m'a sauvé la vie.",
  "L'eau des égouts garde les sons. Chaque pas y sonne comme une cloche. Marcel n'a pas compris à temps.",
  "Ils ne sont pas aveugles. Ils n'ont jamais eu besoin de voir.",
  "Les sceaux. Chaque porte en demande. Les anciens fermaient leur ville de l'intérieur.",
  "Le carillon de la porte chante pour ceux qui partent. Les autres l'entendent aussi.",
  "Dans les catacombes, les os sont rangés par voix : les aigus en haut, les graves en bas.",
  "J'ai compris leurs clics. Ils voient avec, comme nous avec nos mains. Quand ils cliquent, je les vois aussi, rouges, un instant.",
  "Celui qui hurle réveille les autres. Il faut s'éloigner avant que le cri finisse.",
  "Le grand marche lentement, et tout tremble. Il entend un cœur battre à trente mètres. Calmez votre cœur.",
  "Il y en a un qui ne fait aucun bruit. Je ne l'ai vu qu'une fois, dans l'écho de ma propre voix. Il était juste derrière moi.",
  "Le Sanctuaire est immense. On y entend sa propre respiration revenir de très loin, déformée. Comme une prière.",
  "Les anciens se sont rendus au noir de leur plein gré. Ils ont échangé leurs yeux contre le Chant.",
  "Le Chant. Je l'entends maintenant, sous tout le reste. Il vient d'en bas.",
  "Je n'ai plus d'allumettes depuis longtemps. Je n'en ai plus besoin. Je vois mieux ainsi. C'est ce qui me fait peur.",
  "L'Abîme n'a pas de fond. Les murs y sont chauds et respirent.",
  "Si vous lisez ceci, vous avez trouvé le chemin. Ne le suivez pas jusqu'au bout.",
  "Ils ne nous chassent pas. Ils nous appellent.",
  "Je vais descendre encore. Le Chant dit mon nom. — L. V.",
];

// The blind ones, by kind: who found you, and how they sound.
export const CREATURES = [
  { name: "Rôdeur", who: "Un Rôdeur vous a trouvé.", pitch: 1 },
  { name: "Hurleur", who: "Un Hurleur vous a trouvé. Son cri a réveillé les autres.", pitch: 1.18 },
  { name: "Colosse", who: "Le Colosse vous a trouvé. Il entend battre les cœurs.", pitch: 0.62 },
  { name: "Muet", who: "Le Muet était juste derrière vous.", pitch: 0.9 },
];

// The floor's material, for the sound of a step.
export const STEP_SOUND = ["pas_pierre", "pas_eau", "pas_metal", "pas_bois", "pas_os", "pas_eau"];
