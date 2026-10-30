// The words of the game: ships, sectors, bosses, upgrades.

export const SHIPS = [
  { name: "Éclair", role: "Intercepteur", sprite: "joueur_eclair", color: "#4de1ff", price: 0, text: "Deux blasters à cadence folle. Vif, léger, le premier à partir.", stats: { coque: 5, feu: 4, vitesse: 5, bombes: 2 } },
  { name: "Rempart", role: "Canonnière", sprite: "joueur_rempart", color: "#ffb347", price: 300, text: "Blindage lourd, obus massifs, trois bombes en soute. Encaisse ce que les autres esquivent.", stats: { coque: 7, feu: 4, vitesse: 3, bombes: 3 } },
  { name: "Spectre", role: "Furtif", sprite: "joueur_spectre", color: "#b98bff", price: 700, text: "Une lame. Silhouette minuscule, tirs perforants qui traversent les rangs.", stats: { coque: 4, feu: 5, vitesse: 5, bombes: 2 } },
  { name: "Nova", role: "Prototype", sprite: "joueur_nova", color: "#ff5fd2", price: 1200, text: "Cœur à plasma instable. Ses orbes écrasent tout, sa surcharge se recharge moitié plus vite.", stats: { coque: 5, feu: 5, vitesse: 4, bombes: 2 } },
];

export const SECTORS = [
  { name: "La Ceinture", place: "Champ d'astéroïdes de Kessler" },
  { name: "La Nébuleuse", place: "Nuages ionisés de Véga" },
  { name: "La Station", place: "Ruines du chantier Halcyon" },
  { name: "L'Essaim", place: "Le nid de la Reine" },
  { name: "Le Cœur", place: "Au centre de tout" },
  { name: "Les Glaces", place: "La traîne de la comète Hespéra" },
  { name: "La Forge", place: "Les fonderies de Vulcain" },
  { name: "Le Cimetière", place: "L'épave du cuirassé Argo" },
  { name: "La Tempête", place: "Dans l'œil de Thalassa" },
  { name: "Le Néant", place: "Au-delà de tout" },
];

export const BOSSES = ["Le Concasseur", "La Méduse", "La Forteresse", "La Reine", "Le Cœur", "La Comète", "Le Titan", "L'Argo", "L'Orage", "L'Architecte"];

// rarity: 0 commune, 1 rare, 2 exotique. `text(level)` describes the level being taken.
export const UPGRADES = [
  { name: "Cadence", icon: "ic_cadence", rarity: 0, text: () => "Les canons tirent 16\u202f% plus vite." },
  { name: "Puissance", icon: "ic_degats", rarity: 0, text: () => "+18\u202f% de dégâts pour toutes les armes." },
  { name: "Multitir", icon: "ic_multitir", rarity: 0, text: () => "Un flux de tir de plus, en éventail." },
  { name: "Faisceau", icon: "ic_laser", rarity: 1, text: (l) => (l === 1 ? "Un rayon continu fond tout ce qui passe devant le nez." : "Faisceau plus large, plus brûlant.") },
  { name: "Missiles", icon: "ic_missiles", rarity: 1, text: (l) => `Salves de ${1 + l} missiles à tête chercheuse.` },
  { name: "Canon à rail", icon: "ic_rail", rarity: 1, text: (l) => (l === 1 ? "Un trait instantané traverse toute la colonne." : "Rail plus fréquent, plus dévastateur.") },
  { name: "Plasma", icon: "ic_plasma", rarity: 1, text: () => "Deux orbes lourds partent de chaque flanc." },
  { name: "Éclats", icon: "ic_eclats", rarity: 1, text: () => "Chaque impact projette des éclats vers les ennemis voisins." },
  { name: "Drones", icon: "ic_drones", rarity: 1, text: (l) => (l === 1 ? "Un drone vous escorte et vise seul." : `${l} drones d'escorte.`) },
  { name: "Singularité", icon: "ic_trou_noir", rarity: 2, text: (l) => (l === 1 ? "Ouvre un trou noir qui aspire et broie tout." : "Singularité plus vaste, plus fréquente.") },
  { name: "Bouclier", icon: "ic_bouclier", rarity: 0, text: () => "Un point de bouclier qui se recharge seul." },
  { name: "Réparation", icon: "ic_reparation", rarity: 0, text: () => "Répare 2 points de coque." },
  { name: "Aimant", icon: "ic_aimant", rarity: 0, text: () => "Attire cristaux et énergie de bien plus loin." },
  { name: "Critique", icon: "ic_critique", rarity: 1, text: () => "+6\u202f% de chances de coup critique." },
  { name: "Perforant", icon: "ic_perforant", rarity: 1, text: () => "Les tirs traversent un ennemi de plus." },
  { name: "Ricochet", icon: "ic_ricochet", rarity: 1, text: () => "Les tirs rebondissent vers une autre cible." },
  { name: "Propulseurs", icon: "ic_vitesse", rarity: 0, text: () => "Vaisseau et projectiles plus rapides." },
  { name: "Surcharge", icon: "ic_overdrive", rarity: 1, text: () => "La surcharge dure 0,75\u202fs de plus et se recharge plus vite." },
  { name: "Soute", icon: "ic_bombe", rarity: 1, text: () => "Une bombe de plus, soute remplie." },
  { name: "Frôlement", icon: "ic_graze", rarity: 0, text: () => "Frôler les balles rapporte plus, de plus loin." },
  { name: "Arc", icon: "ic_chaine", rarity: 1, text: () => "Les tirs déclenchent des éclairs en chaîne." },
  { name: "Champ cryo", icon: "ic_gel", rarity: 1, text: () => "Les balles ennemies ralentissent près du vaisseau." },
  { name: "Réflexes", icon: "ic_ralenti", rarity: 2, text: () => "Le temps se fige quand une balle va vous toucher." },
  { name: "Coque", icon: "ic_coeur", rarity: 1, text: () => "+1 point de coque maximum." },
  { name: "Prospecteur", icon: "ic_cristal", rarity: 0, text: () => "+25\u202f% de cristaux récoltés." },
  { name: "Lames", icon: "ic_orbite", rarity: 2, text: (l) => (l === 1 ? "Une lame tourne autour du vaisseau et tranche tout." : `${l} lames en orbite.`) },
];

export const RARITY = ["Commune", "Rare", "Exotique"];

export const UP = { PLASMA: 6, REPARATION: 11 };

// ---------------------------------------------------------------- English

// The same words in English. `localize(lang)` rewrites the tables above in place, so every part
// of the page that reads them follows the language chosen in the settings.
const EN = {
  ships: [
    { name: "Bolt", role: "Interceptor", text: "Twin blasters at a crazy rate. Quick, light, the first to launch." },
    { name: "Bulwark", role: "Gunship", text: "Heavy armour, massive shells, three bombs in the hold. Takes what the others dodge." },
    { name: "Wraith", role: "Stealth", text: "A blade. A tiny silhouette, piercing shots that go through the ranks." },
    { name: "Nova", role: "Prototype", text: "An unstable plasma core. Its orbs crush everything, its overdrive charges half again as fast." },
  ],
  sectors: [
    { name: "The Belt", place: "Kessler asteroid field" },
    { name: "The Nebula", place: "The ionized clouds of Vega" },
    { name: "The Station", place: "Ruins of the Halcyon shipyard" },
    { name: "The Swarm", place: "The Queen's nest" },
    { name: "The Heart", place: "At the center of everything" },
    { name: "The Ice", place: "The tail of the comet Hesperia" },
    { name: "The Forge", place: "The foundries of Vulcan" },
    { name: "The Graveyard", place: "The wreck of the battleship Argo" },
    { name: "The Storm", place: "In the eye of Thalassa" },
    { name: "The Void", place: "Beyond everything" },
  ],
  bosses: ["The Crusher", "The Jellyfish", "The Fortress", "The Queen", "The Heart", "The Comet", "The Titan", "The Argo", "The Storm", "The Architect"],
  rarity: ["Common", "Rare", "Exotic"],
  upgrades: [
    { name: "Fire rate", text: () => "Guns fire 16 % faster." },
    { name: "Power", text: () => "+18 % damage for every weapon." },
    { name: "Multishot", text: () => "One more stream of fire, fanned out." },
    { name: "Beam", text: (l) => (l === 1 ? "A continuous beam melts whatever passes in front of the nose." : "A wider, hotter beam.") },
    { name: "Missiles", text: (l) => `Salvos of ${1 + l} homing missiles.` },
    { name: "Railgun", text: (l) => (l === 1 ? "An instant line pierces the whole column." : "More frequent, more devastating rail shots.") },
    { name: "Plasma", text: () => "Two heavy orbs leave from each flank." },
    { name: "Shards", text: () => "Every hit throws shards at nearby enemies." },
    { name: "Drones", text: (l) => (l === 1 ? "A drone escorts you and aims on its own." : `${l} escort drones.`) },
    { name: "Singularity", text: (l) => (l === 1 ? "Opens a black hole that pulls in and grinds everything." : "A wider, more frequent singularity.") },
    { name: "Shield", text: () => "One shield point that recharges on its own." },
    { name: "Repair", text: () => "Repairs 2 hull points." },
    { name: "Magnet", text: () => "Pulls crystals and energy from much farther away." },
    { name: "Critical", text: () => "+6 % chance of a critical hit." },
    { name: "Piercing", text: () => "Shots go through one more enemy." },
    { name: "Ricochet", text: () => "Shots bounce toward another target." },
    { name: "Thrusters", text: () => "Faster ship and projectiles." },
    { name: "Overdrive", text: () => "Overdrive lasts 0.75 s longer and charges faster." },
    { name: "Bomb bay", text: () => "One more bomb, bay refilled." },
    { name: "Graze", text: () => "Grazing bullets pays more, from farther away." },
    { name: "Arc", text: () => "Shots set off chain lightning." },
    { name: "Cryo field", text: () => "Enemy bullets slow down near the ship." },
    { name: "Reflexes", text: () => "Time freezes when a bullet is about to hit you." },
    { name: "Hull", text: () => "+1 maximum hull point." },
    { name: "Prospector", text: () => "+25 % crystals collected." },
    { name: "Blades", text: (l) => (l === 1 ? "A blade circles the ship and cuts through everything." : `${l} orbiting blades.`) },
  ],
};

const FR = {
  ships: SHIPS.map(({ name, role, text }) => ({ name, role, text })),
  sectors: SECTORS.map(({ name, place }) => ({ name, place })),
  bosses: [...BOSSES],
  rarity: [...RARITY],
  upgrades: UPGRADES.map(({ name, text }) => ({ name, text })),
};

export function localize(lang) {
  const src = lang === "fr" ? FR : EN;
  SHIPS.forEach((s, i) => Object.assign(s, src.ships[i]));
  SECTORS.forEach((s, i) => Object.assign(s, src.sectors[i]));
  UPGRADES.forEach((u, i) => Object.assign(u, src.upgrades[i]));
  BOSSES.splice(0, BOSSES.length, ...src.bosses);
  RARITY.splice(0, RARITY.length, ...src.rarity);
}
