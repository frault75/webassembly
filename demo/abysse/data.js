// The words and numbers of the game: zones, species, submarines, upgrades,
// what can be brought back, the relics of the deep, the contracts.

export const ZONES = [
  { name: "Le Récif", from: 0, first: 0, text: "Lumière, coraux, bancs de poissons." },
  { name: "La Pente", from: 150, first: 400, text: "Forêts de kelp et requins." },
  { name: "Le Crépuscule", from: 500, first: 1500, text: "Le soleil s'éteint, la vie s'allume." },
  { name: "Les Abysses", from: 1200, first: 4000, text: "Noir total, cheminées brûlantes." },
  { name: "La Fosse", from: 2500, first: 10000, text: "Ce qui vit ici n'a jamais vu de lumière." },
];

// Index = the engine's species id.
export const SPECIES = [
  { name: "Poisson-corail", zone: 0, text: "Il vit en bancs serrés qui changent de couleur d'un récif à l'autre. Chaque banc a sa teinte." },
  { name: "Poisson-ange", zone: 0, text: "Solitaire et curieux, il suit parfois les sous-marins pour inspecter leurs hublots." },
  { name: "Hippocampe", zone: 0, text: "Il s'accroche aux herbes par la queue. C'est le mâle qui porte les petits." },
  { name: "Tortue verte", zone: 0, text: "Elle peut retenir son souffle plusieurs heures et revient pondre sur la plage où elle est née." },
  { name: "Raie aigle", zone: 0, text: "Elle vole plus qu'elle ne nage, en longs battements d'ailes." },
  { name: "Barracuda", zone: 0, text: "Attiré par ce qui brille. Éteindre la lampe le fait souvent passer son chemin." },
  { name: "Sardine argentée", zone: 1, text: "Des bancs de milliers d'individus qui se déchirent et se reforment à chaque menace." },
  { name: "Méduse lune", zone: 1, text: "Quatre anneaux dans une cloche de verre. Sa piqûre est légère, mais elle n'aime pas qu'on la frôle." },
  { name: "Nautile", zone: 1, text: "Un fossile vivant : sa coquille à chambres existait déjà il y a 500 millions d'années." },
  { name: "Calmar", zone: 1, text: "Pris dans la lumière, il crache son encre et disparaît dans le nuage." },
  { name: "Requin", zone: 1, text: "Il sent le moteur avant de voir la lampe. Une fusée éclairante l'occupe un moment." },
  { name: "Mérou géant", zone: 1, text: "Placide gardien des surplombs, il peut dépasser deux mètres." },
  { name: "Poisson-lanterne", zone: 2, text: "Ses photophores dessinent une constellation. Il monte la nuit, descend le jour, et adore ta lampe." },
  { name: "Poisson-hache", zone: 2, text: "Son ventre luit pour effacer sa silhouette vue d'en dessous." },
  { name: "Calmar vampire", zone: 2, text: "Ni calmar ni pieuvre. Menacé, il se retourne comme un parapluie hérissé de lumières." },
  { name: "Méduse couronne", zone: 2, text: "Rouge comme le sang, invisible dans le noir, elle brille quand on la touche." },
  { name: "Siphonophore", zone: 2, text: "Pas un animal mais une colonie, longue comme une rue, dont chaque anneau a son rôle." },
  { name: "Requin lutin", zone: 2, text: "Sa mâchoire jaillit hors de sa bouche pour mordre. Il chasse au moteur." },
  { name: "Crevette lumineuse", zone: 3, text: "Elle crache un nuage de lumière bleue pour éblouir ce qui la chasse." },
  { name: "Baudroie", zone: 3, text: "Elle agite son leurre dans le noir et attend. Ce qui s'approche de la lumière ne repart pas." },
  { name: "Dragon noir", zone: 3, text: "Il voit en rouge, une couleur que les autres ne voient pas, et chasse avec sa propre lampe." },
  { name: "Isopode géant", zone: 3, text: "Cousin des cloportes, gros comme un chat. Il peut jeûner cinq ans." },
  { name: "Poulpe dumbo", zone: 3, text: "Il nage avec ses oreilles et se pose sur le fond comme une ombrelle." },
  { name: "Ver géant", zone: 3, text: "Sans bouche ni ventre, il vit des bactéries qui mangent le soufre des cheminées." },
  { name: "Poisson fantôme", zone: 4, text: "Si transparent qu'on voit battre son cœur." },
  { name: "Holothurie", zone: 4, text: "Elle marche au fond sur des pieds minuscules et nage quand elle veut fuir." },
  { name: "Méduse géante", zone: 4, text: "Ses voiles traînent sur des dizaines de mètres. Elle n'a jamais été filmée." },
  { name: "Léviathan", zone: 4, text: "Les anciens l'appelaient le Veilleur. Il dort dans la Fosse depuis avant les hommes, et il entend tout." },
];

export const VARIANTS = ["", "albinos", "lumineux", "géant"];

// The fleet. `base` are the engine's stats (see engine.js STAT), before upgrades.
export const SUBS = [
  {
    name: "Luciole", role: "Mini-sous-marin", sprite: "sub_luciole", mount: { lamp: [14.0, -10.9], prop: [-19.0, -0.2] }, color: "#ffd25a", price: 0, tier: 120,
    text: "Petit, sûr, increvable. Le premier sous-marin de tout plongeur.",
    special: "", base: { speed: 115, accel: 230, hull: 100, rating: 300, battery: 360, lampRange: 240, lampHalf: 0.4, lampPower: 1.0, cargo: 10, sonar: 380, flares: 3, special: 0, radius: 12, noise: 1.0, scan: 1.0, w: 40, h: 26 },
  },
  {
    name: "Marlin", role: "Éclaireur", sprite: "sub_marlin", mount: { lamp: [22.0, 3.6], prop: [-24.0, 0.0] }, color: "#ff7a45", price: 2500, tier: 300,
    text: "Le plus rapide de la flotte. Sa poussée d'urgence distance n'importe quel prédateur.",
    special: "Poussée", base: { speed: 165, accel: 330, hull: 90, rating: 600, battery: 420, lampRange: 260, lampHalf: 0.36, lampPower: 1.0, cargo: 9, sonar: 420, flares: 3, special: 1, radius: 10, noise: 1.2, scan: 1.0, w: 50, h: 18 },
  },
  {
    name: "Foreuse", role: "Mineur", sprite: "sub_foreuse", mount: { lamp: [14.9, -12.0], prop: [-25.8, -0.6] }, color: "#ff9a2a", price: 7000, tier: 650,
    text: "Blindée, lente, insatiable. Sa foreuse ouvre des passages et arrache le minerai à la roche.",
    special: "Foreuse", base: { speed: 105, accel: 200, hull: 200, rating: 1000, battery: 520, lampRange: 250, lampHalf: 0.42, lampPower: 1.1, cargo: 18, sonar: 380, flares: 4, special: 2, radius: 14, noise: 1.4, scan: 0.9, w: 54, h: 28 },
  },
  {
    name: "Sonde", role: "Laboratoire", sprite: "sub_sonde", mount: { lamp: [17.7, -9.8], prop: [-22.4, -0.2] }, color: "#5fe8e0", price: 15000, tier: 1200,
    text: "Silencieuse, sonar géant, scanner deux fois plus rapide. Son impulsion électrique paralyse ce qui s'approche.",
    special: "Impulsion", base: { speed: 130, accel: 260, hull: 140, rating: 1600, battery: 620, lampRange: 320, lampHalf: 0.5, lampPower: 1.3, cargo: 14, sonar: 700, flares: 5, special: 3, radius: 13, noise: 0.6, scan: 1.8, w: 48, h: 28 },
  },
  {
    name: "Abysse", role: "Bathyscaphe", sprite: "sub_abysse", mount: { lamp: [26.3, -2.0], prop: [-29.3, -9.0] }, color: "#7fb0ff", price: 35000, tier: 2400,
    text: "Une sphère d'acier capable de toucher le fond de la Fosse. Le seul à pouvoir y rester.",
    special: "Impulsion", base: { speed: 150, accel: 300, hull: 280, rating: 2600, battery: 900, lampRange: 360, lampHalf: 0.5, lampPower: 1.6, cargo: 24, sonar: 650, flares: 6, special: 3, radius: 15, noise: 0.8, scan: 1.5, w: 58, h: 34 },
  },
];

// Upgrade tracks, five levels each; `apply` changes the stats for a level.
export const UPGRADES = [
  { id: "coque", name: "Coque", icon: "ic_coque", text: (l) => `+15 % de profondeur supportée, +12 % de solidité`, apply: (s, l) => { s.rating *= 1 + 0.15 * l; s.hull *= 1 + 0.12 * l; } },
  { id: "batterie", name: "Batterie", icon: "ic_batterie", text: () => "+18 % d'autonomie", apply: (s, l) => { s.battery *= 1 + 0.18 * l; } },
  { id: "moteur", name: "Moteur", icon: "ic_moteur", text: () => "+7 % de vitesse, meilleure accélération", apply: (s, l) => { s.speed *= 1 + 0.07 * l; s.accel *= 1 + 0.1 * l; } },
  { id: "lampe", name: "Lampe", icon: "ic_lampe", text: () => "Faisceau plus long, plus large, plus fort", apply: (s, l) => { s.lampRange *= 1 + 0.1 * l; s.lampHalf += 0.03 * l; s.lampPower *= 1 + 0.12 * l; } },
  { id: "soute", name: "Soute", icon: "ic_soute", text: () => "Plus de place pour le butin", apply: (s, l) => { s.cargo += [0, 2, 4, 7, 10, 14][l]; } },
  { id: "sonar", name: "Sonar et fusées", icon: "ic_sonar", text: () => "Sonar plus loin, une fusée de plus tous les deux niveaux", apply: (s, l) => { s.sonar *= 1 + 0.12 * l; s.flares += Math.floor(l / 2); } },
];
export const UPGRADE_COST = [1, 1.8, 3.2, 5.5, 9];

// What the engine's item codes are.
export const ITEMS = [
  { name: "Coquillage", icon: "coquillage" },
  { name: "Perle", icon: "perle" },
  { name: "Cristal bleu", icon: "cristal_bleu" },
  { name: "Cristal vert", icon: "cristal_vert" },
  { name: "Cristal rouge", icon: "cristal_rouge" },
  { name: "Cristal d'or", icon: "cristal_or" },
  { name: "Minerai", icon: "minerai" },
  { name: "Amphore", icon: "amphore" },
  { name: "Coffre", icon: "coffre" },
  { name: "Relique", icon: "artefact" },
];

// Twenty relics of the Veilleurs, the people who lived by the Fosse.
export const RELICS = [
  { name: "Œil des Veilleurs", value: 2400, text: "Une sphère de verre noir où quelque chose bouge encore." },
  { name: "Boussole d'obsidienne", value: 1400, text: "Son aiguille indique toujours le fond." },
  { name: "Lyre de nacre", value: 1800, text: "Elle joue seule quand le courant la traverse." },
  { name: "Couronne de corail", value: 1600, text: "Le corail a poussé autour d'un cercle d'or." },
  { name: "Masque de jade", value: 2000, text: "Un visage sans bouche, aux yeux immenses." },
  { name: "Sphère qui chante", value: 2600, text: "Collée à l'oreille, on entend un chant de baleine très ancien." },
  { name: "Tablette des marées", value: 1200, text: "Des milliers de traits gravés : un calendrier de marées disparues." },
  { name: "Ancre d'argent", value: 900, text: "Trop petite pour un navire, trop lourde pour un bijou." },
  { name: "Clé de basalte", value: 1500, text: "Elle ouvre une porte que personne n'a trouvée." },
  { name: "Lanterne froide", value: 1700, text: "Une lumière bleue brûle dedans sans flamme." },
  { name: "Dent du Léviathan", value: 3000, text: "Longue comme un bras. Il en a d'autres." },
  { name: "Carte des courants", value: 1300, text: "Des fils d'or tressés montrent les routes de la mer." },
  { name: "Statuette du Plongeur", value: 1100, text: "Un homme aux bras levés, dans une bulle de verre." },
  { name: "Coquille de cuivre", value: 800, text: "Un nautile moulé dans le métal, parfait jusqu'à la dernière chambre." },
  { name: "Miroir sans reflet", value: 1900, text: "Il montre la mer, jamais celui qui regarde." },
  { name: "Collier d'écailles", value: 1000, text: "Chaque écaille est d'une espèce différente." },
  { name: "Gong des profondeurs", value: 2200, text: "Frappé, il fait taire tout ce qui vit autour." },
  { name: "Sablier noir", value: 1600, text: "Le sable y remonte." },
  { name: "Plume de verre", value: 1400, text: "Pour écrire sous l'eau, dit la légende." },
  { name: "Cœur de la Fosse", value: 4000, text: "Il bat, lentement, une fois par minute." },
];

// Contract templates; the page picks three a day.
export const CONTRACTS = [
  { kind: "depth", text: (n) => `Descendre à ${n} m`, values: [150, 250, 400, 600, 900, 1300, 1800, 2600], reward: (n) => Math.round(n * 1.2 + 150) },
  { kind: "scans", text: (n) => `Scanner ${n} créatures en une plongée`, values: [3, 5, 8, 12], reward: (n) => n * 90 },
  { kind: "crystals", text: (n) => `Rapporter ${n} cristaux`, values: [3, 5, 8, 12], reward: (n) => n * 70 },
  { kind: "treasure", text: (n) => (n === 1 ? "Ouvrir un coffre" : `Ouvrir ${n} coffres`), values: [1, 2, 3], reward: (n) => n * 300 },
  { kind: "haul", text: (n) => `Remonter un butin de ${n} crédits`, values: [300, 600, 1200, 2500, 5000], reward: (n) => Math.round(n * 0.35) },
  { kind: "new", text: (n) => (n === 1 ? "Découvrir une nouvelle espèce" : `Découvrir ${n} nouvelles espèces`), values: [1, 2, 3], reward: (n) => n * 250 },
  { kind: "dark", text: (n) => `Descendre à ${n} m sans être blessé`, values: [100, 200, 350, 600], reward: (n) => Math.round(n * 1.5 + 100) },
];

// Rewards for scans: the first time a species is seen, and its rare variants.
export function scanReward(zone, first, variant) {
  if (first) return Math.round(100 * Math.pow(1 + zone, 1.5)) + (variant ? 600 : 0);
  return 10 * (1 + zone) + (variant ? 150 : 0);
}

// Encyclopedia milestones: species scanned → bonus.
export const MILESTONES = [
  { n: 7, reward: 1000 },
  { n: 14, reward: 3000 },
  { n: 21, reward: 8000 },
  { n: 28, reward: 20000 },
];
