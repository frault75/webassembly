// Everything the dungeon is made of: floors, spells, monsters, relics, events
// and the sanctuary's upgrades. The generator (gen.js) draws from these lists,
// so a new entry shows up in runs without other changes.

// ---------- floors ----------

export const BIOMES = [
  {
    name: "La Cave",
    intro: "Sous l'escalier de la cuisine, une porte que tu n'avais jamais vue. L'air sent la terre et le fromage oublié.",
    palette: { wall: "#4a3d2e", wallDark: "#1d1611", floor: "#3a2f24", light: "#ffb054", accent: "#8bc34a", fog: "rgba(160, 190, 120, 0.06)" },
  },
  {
    name: "La Crypte",
    intro: "Plus bas, les murs deviennent froids. Des bougies brûlent toutes seules devant des tombes sans nom.",
    palette: { wall: "#363552", wallDark: "#12111f", floor: "#2a2940", light: "#9fb4ff", accent: "#b48cff", fog: "rgba(150, 160, 255, 0.08)" },
  },
  {
    name: "Les Abysses",
    intro: "Tout au fond, la roche est chaude. Une lueur rouge monte des fissures : quelque chose respire, là-dessous.",
    palette: { wall: "#4d241a", wallDark: "#160706", floor: "#3a1a12", light: "#ff6a2b", accent: "#ff9d3c", fog: "rgba(255, 110, 50, 0.07)" },
  },
];

export const FLOORS = 3; // the run is won after the third boss; deeper floors are the endless mode
export const ROWS = 6; // rooms before the boss on each floor

export const floorName = (floor) => (floor < FLOORS ? BIOMES[floor].name : `Les Profondeurs ${floor - FLOORS + 1}`);
export const biomeOf = (floor) => floor % BIOMES.length;

// ---------- spells ----------

export const ELEMENTS = {
  physique: { name: "physique", color: "#e9e2cf" },
  feu: { name: "feu", color: "#ff7b39" },
  glace: { name: "glace", color: "#7fd6ff" },
  foudre: { name: "foudre", color: "#ffe066" },
  nature: { name: "nature", color: "#6dd36d" },
  lumiere: { name: "lumière", color: "#fff1a6" },
  ombre: { name: "ombre", color: "#b57dff" },
  soutien: { name: "soutien", color: "#5fe0a0" },
};

// pack: what the sanctuary must unlock before a spell can be found ("base" is always there).
// levels: the effect, then the effect once improved at a camp fire.
// Effect keys: dmg, hits, pierce (ignores armour), burn (seconds), poison (stacks),
// freeze (s), stun (s), heal, shield, charm (attacks missed), crit (spells doubled),
// bless (+damage this fight), curse (s of +50 % damage taken), parry (riposte), self (HP lost).
export const SPELLS = [
  { id: "epee", name: "Coup d'épée", icon: "🗡️", action: "poing", element: "physique", rarity: "depart", pack: "base", fx: "epee", levels: [{ dmg: 3 }, { dmg: 5 }] },
  { id: "etincelle", name: "Étincelle", icon: "✨", action: "index", element: "foudre", rarity: "depart", pack: "base", fx: "eclair", levels: [{ dmg: 2, pierce: true }, { dmg: 4, pierce: true }] },
  { id: "bouclier", name: "Bouclier", icon: "🛡️", action: "paume", element: "soutien", rarity: "depart", pack: "base", fx: "bouclier", levels: [{ shield: 1 }, { shield: 2 }] },
  { id: "rire", name: "Rire guérisseur", icon: "💚", action: "sourire", element: "soutien", rarity: "depart", pack: "base", fx: "soin", levels: [{ heal: 1 }, { heal: 2 }] },
  { id: "eclair", name: "Éclair", icon: "⚡", action: "victoire", element: "foudre", rarity: "commun", pack: "base", fx: "eclair", levels: [{ dmg: 4, pierce: true }, { dmg: 6, pierce: true }] },
  { id: "rugissement", name: "Rugissement", icon: "🦁", action: "bouche", element: "physique", rarity: "commun", pack: "base", fx: "rugissement", levels: [{ dmg: 1, stun: 2.5 }, { dmg: 2, stun: 3.5 }] },
  { id: "benediction", name: "Bénédiction", icon: "🙏", action: "pouce", element: "soutien", rarity: "commun", pack: "base", fx: "lumiere", levels: [{ bless: 1 }, { bless: 2 }] },
  { id: "lames", name: "Tourbillon de lames", icon: "🌀", action: "poing", element: "physique", rarity: "commun", pack: "base", fx: "epee", levels: [{ dmg: 2, hits: 3 }, { dmg: 3, hits: 3 }] },
  { id: "egide", name: "Égide", icon: "🔰", action: "paume", element: "soutien", rarity: "commun", pack: "base", fx: "bouclier", levels: [{ shield: 1, dmg: 2 }, { shield: 2, dmg: 3 }] },

  { id: "feu", name: "Boule de feu", icon: "🔥", action: "rouge", element: "feu", rarity: "commun", pack: "couleurs", fx: "feu", levels: [{ dmg: 6, burn: 3 }, { dmg: 8, burn: 5 }] },
  { id: "glace", name: "Pic de glace", icon: "❄️", action: "bleu", element: "glace", rarity: "commun", pack: "couleurs", fx: "glace", levels: [{ dmg: 4, freeze: 3 }, { dmg: 5, freeze: 4.5 }] },
  { id: "ronces", name: "Ronces", icon: "🌿", action: "vert", element: "nature", rarity: "commun", pack: "couleurs", fx: "ronces", levels: [{ dmg: 3, poison: 4 }, { dmg: 4, poison: 6 }] },
  { id: "lumiere", name: "Lumière sacrée", icon: "☀️", action: "jaune", element: "lumiere", rarity: "commun", pack: "couleurs", fx: "lumiere", levels: [{ dmg: 5 }, { dmg: 8 }] },

  { id: "charme", name: "Charme", icon: "💋", action: "bisou", element: "soutien", rarity: "commun", pack: "visages", fx: "charme", levels: [{ charm: 1 }, { charm: 2 }] },
  { id: "visee", name: "Œil du chasseur", icon: "🎯", action: "clin", element: "soutien", rarity: "commun", pack: "visages", fx: "visee", levels: [{ crit: 1 }, { crit: 2 }] },
  { id: "meditation", name: "Méditation", icon: "🧘", action: "yeux", element: "soutien", rarity: "commun", pack: "visages", fx: "soin", levels: [{ heal: 2 }, { heal: 3 }] },
  { id: "parade", name: "Parade", icon: "🤺", action: "sourcils", element: "physique", rarity: "commun", pack: "visages", fx: "bouclier", levels: [{ parry: 3 }, { parry: 6 }] },

  { id: "pacte", name: "Pacte du démon", icon: "😈", action: "cornes", element: "ombre", rarity: "rare", pack: "interdit", fx: "ombre", levels: [{ dmg: 10, self: 1 }, { dmg: 15, self: 1 }] },
  { id: "malediction", name: "Malédiction", icon: "💀", action: "pouce_bas", element: "ombre", rarity: "commun", pack: "interdit", fx: "ombre", levels: [{ curse: 6 }, { curse: 9 }] },
  { id: "vampirisme", name: "Vampirisme", icon: "🦇", action: "bouche", element: "ombre", rarity: "commun", pack: "interdit", fx: "ombre", levels: [{ dmg: 4, heal: 1 }, { dmg: 6, heal: 2 }] },

  { id: "brasier", name: "Brasier", icon: "🌋", action: "rouge", element: "feu", rarity: "rare", pack: "rares", fx: "feu", levels: [{ dmg: 10, burn: 5 }, { dmg: 14, burn: 7 }] },
  { id: "blizzard", name: "Blizzard", icon: "🌨️", action: "bleu", element: "glace", rarity: "rare", pack: "rares", fx: "glace", levels: [{ dmg: 6, freeze: 5 }, { dmg: 9, freeze: 6 }] },
  { id: "jugement", name: "Jugement", icon: "🌟", action: "jaune", element: "lumiere", rarity: "rare", pack: "rares", fx: "lumiere", levels: [{ dmg: 12 }, { dmg: 17 }] },
  { id: "tonnerre", name: "Tonnerre", icon: "🌩️", action: "victoire", element: "foudre", rarity: "rare", pack: "rares", fx: "eclair", levels: [{ dmg: 7, stun: 1.5, pierce: true }, { dmg: 10, stun: 2, pierce: true }] },
  { id: "sylve", name: "Colère de la forêt", icon: "🌳", action: "vert", element: "nature", rarity: "rare", pack: "rares", fx: "ronces", levels: [{ dmg: 6, poison: 8 }, { dmg: 8, poison: 12 }] },
];

export const SPELL = Object.fromEntries(SPELLS.map((s) => [s.id, s]));
export const STARTING_DECK = ["epee", "epee", "etincelle", "bouclier", "rire"];

// What a spell does, in a few words, for its card.
export function spellText(spell, level = 0) {
  const e = spell.levels[Math.min(level, spell.levels.length - 1)];
  const parts = [];
  if (e.dmg) parts.push(e.hits ? `${e.hits} × ${e.dmg} dégâts` : `${e.dmg} dégâts`);
  if (e.pierce) parts.push("perce l'armure");
  if (e.burn) parts.push(`brûle ${e.burn} s`);
  if (e.poison) parts.push(`poison ${e.poison}`);
  if (e.freeze) parts.push(`gèle ${e.freeze} s`);
  if (e.stun) parts.push(`étourdit ${e.stun} s`);
  if (e.heal) parts.push(`+${e.heal} PV`);
  if (e.shield) parts.push(`+${e.shield} bouclier${e.shield > 1 ? "s" : ""}`);
  if (e.charm) parts.push(e.charm > 1 ? `ses ${e.charm} prochaines attaques ratent` : "sa prochaine attaque rate");
  if (e.crit) parts.push(e.crit > 1 ? `tes ${e.crit} prochains sorts font double dégâts` : "ton prochain sort fait double dégâts");
  if (e.bless) parts.push(`+${e.bless} dégât${e.bless > 1 ? "s" : ""} à tes sorts (ce combat)`);
  if (e.curse) parts.push(`il prend +50 % de dégâts ${e.curse} s`);
  if (e.parry) parts.push(`pare la prochaine attaque et riposte ${e.parry}`);
  if (e.self) parts.push(`te coûte ${e.self} PV`);
  return parts.join(", ");
}

// ---------- monsters ----------

// Moves. kind:
//   frappe  a blow on a zone of the mirror (gauche, droite, centre, haut; lr = left or right at random)
//   serie   several blows in a row (opp = the side opposite the blow before)
//   regard  a petrifying gaze: shut your eyes when it lands
//   soleil  "un, deux, trois… soleil !": do not move for `hold` seconds
//   rire    a curse: do not smile for `hold` seconds
//   imite   do the expression the monster shows before the end
//   soin    the monster heals part of its life (stun or freeze cancel it)
//   charge  a long, heavy blow on a zone (stun or freeze cancel it)
//   garde   the monster gains armour
const frappe = (name, zone, windup, dmg, w = 1, extra = {}) => ({ kind: "frappe", name, zone, windup, dmg, w, ...extra });
const serie = (name, zones, gap, windup, dmg, w = 1) => ({ kind: "serie", name, zones, gap, windup, dmg, w });
const regard = (name, windup, dmg, w = 1) => ({ kind: "regard", name, windup, dmg, w });
const soleil = (name, windup, hold, dmg, w = 1) => ({ kind: "soleil", name, windup, hold, dmg, w });
const rire = (name, hold, dmg, w = 1) => ({ kind: "rire", name, windup: 1.2, hold, dmg, w });
const imite = (name, windup, dmg, w = 1) => ({ kind: "imite", name, windup, dmg, w });
const soin = (name, windup, heal, w = 1) => ({ kind: "soin", name, windup, heal, w });
const charge = (name, zone, windup, dmg, w = 1) => ({ kind: "charge", name, zone, windup, dmg, w });
const garde = (name, windup, armor, w = 1) => ({ kind: "garde", name, windup, armor, w });

export const MONSTERS = [
  // La Cave
  { id: "rat", name: "Rat géant", icon: "🐀", biome: 0, tier: "normal", hp: 11, idle: [2.2, 3.2], moves: [frappe("Morsure", "lr", 1.6, 1)], lore: "Il a grossi en finissant les restes de ta cuisine." },
  { id: "chauvesouris", name: "Chauve-souris", icon: "🦇", biome: 0, tier: "normal", hp: 8, idle: [1.6, 2.6], weak: ["lumiere"], moves: [frappe("Piqué", "haut", 1.35, 1, 2), frappe("Battement d'ailes", "lr", 1.35, 1)], lore: "Elle a horreur de la lumière. Et des gens qui sourient." },
  { id: "gelee", name: "Gelée verte", icon: "🟢", draw: "gelee", biome: 0, tier: "normal", hp: 15, idle: [2.4, 3.4], weak: ["feu"], resist: ["physique"], moves: [frappe("Bond gluant", "centre", 1.8, 1)], lore: "Elle avale tout ce qui tombe derrière le frigo. Les épées ne lui font pas grand-chose." },
  { id: "araignee", name: "Araignée des caves", icon: "🕷️", biome: 0, tier: "normal", hp: 12, idle: [2.2, 3], weak: ["feu"], moves: [serie("Morsures", ["lr", "opp"], 0.75, 1.5, 1, 2), frappe("Toile", "haut", 1.5, 1)], lore: "Huit pattes, huit yeux, et aucune patience." },
  { id: "champignon", name: "Champignon sporeux", icon: "🍄", biome: 0, tier: "normal", hp: 13, idle: [2.4, 3.2], weak: ["feu"], moves: [frappe("Nuage de spores", "centre", 1.7, 1), frappe("Bond", "lr", 1.6, 1)], lore: "Ne le mange pas. Vraiment." },
  { id: "gobelin", name: "Gobelin chapardeur", icon: "👺", biome: 0, tier: "normal", hp: 14, idle: [2, 2.8], moves: [frappe("Coup de dague", "lr", 1.45, 1, 2), frappe("Vol à la tire", "centre", 1.6, 1, 1, { steal: 8 })], lore: "Il collectionne les pièces, les cuillères et les chaussettes dépareillées." },
  { id: "loupgarou", name: "Loup-garou", icon: "🐺", biome: 0, tier: "elite", hp: 30, idle: [1.8, 2.6], weak: ["lumiere"], moves: [serie("Griffes", ["lr", "opp"], 0.65, 1.35, 1, 2), frappe("Bond", "centre", 1.5, 2)], lore: "Le jour, c'est le voisin du dessous." },
  { id: "troll", name: "Troll des cuisines", icon: "🧌", biome: 0, tier: "elite", hp: 36, armor: 1, idle: [2.2, 3], weak: ["feu"], moves: [charge("Massue", "centre", 2.4, 2, 2), frappe("Revers", "lr", 1.6, 1, 2), soin("Grignotage", 2.2, 0.12)], lore: "Il a mangé une table entière. La chaise, il la garde pour demain." },
  {
    id: "roirat", name: "Le Roi des Rats", icon: "🐀", crown: "👑", biome: 0, tier: "boss", hp: 75, idle: [1.8, 2.6],
    moves: [frappe("Morsure royale", "lr", 1.45, 1, 2), frappe("Coup de sceptre", "centre", 1.6, 1), serie("Appel de la nuée", ["lr", "opp", "lr"], 0.6, 1.5, 1)],
    phases: [{ at: 0.5, text: "La nuée arrive !", speed: 1.25, moves: [serie("Nuée de rats", ["lr", "opp", "lr", "opp"], 0.55, 1.4, 1, 2), frappe("Morsure royale", "lr", 1.3, 1)] }],
    lore: "Il règne sur tout ce qui grignote. Sa couronne est un ancien rond de serviette.",
  },

  // La Crypte
  { id: "squelette", name: "Squelette", icon: "💀", biome: 1, tier: "normal", hp: 15, armor: 2, undead: true, idle: [2, 2.8], weak: ["lumiere"], moves: [frappe("Coup d'épée rouillée", "lr", 1.45, 1, 2), serie("Double coup", ["lr", "opp"], 0.7, 1.45, 1)], lore: "Ses os claquent quand il marche. L'éclair passe entre ses côtes." },
  { id: "fantome", name: "Fantôme", icon: "👻", biome: 1, tier: "normal", hp: 14, undead: true, idle: [2, 3], weak: ["lumiere"], resist: ["physique"], moves: [frappe("Traversée", "haut", 1.35, 1), rire("Hurlement lugubre", 4, 1), frappe("Hou !", "centre", 1.5, 1)], lore: "Il ne supporte pas qu'on rie de lui. Ne souris pas quand il hurle." },
  { id: "zombie", name: "Zombie", icon: "🧟", biome: 1, tier: "normal", hp: 22, undead: true, idle: [2.6, 3.6], weak: ["feu", "lumiere"], moves: [charge("Étreinte", "centre", 2.4, 2, 2), frappe("Coup mou", "lr", 1.8, 1)], lore: "Lent, mais il ne se fatigue jamais." },
  { id: "vampire", name: "Vampire", icon: "🧛", biome: 1, tier: "normal", hp: 20, undead: true, lifesteal: 3, idle: [2, 2.8], weak: ["lumiere"], moves: [frappe("Morsure", "lr", 1.35, 1, 2), imite("Hypnose", 2.6, 1), serie("Nuée de chauves-souris", ["haut", "lr"], 0.7, 1.5, 1)], lore: "Chaque morsure le soigne. L'ail le dégoûte." },
  { id: "gargouille", name: "Gargouille", icon: "🗿", biome: 1, tier: "normal", hp: 22, armor: 3, idle: [2.2, 3], weak: ["foudre"], moves: [soleil("Un, deux, trois… soleil !", 1.6, 2.6, 1, 2), frappe("Coup de pierre", "lr", 1.6, 2)], lore: "Elle ne bouge que quand tu ne la regardes pas. Et toi, tu dois faire pareil." },
  { id: "reflet", name: "Le Reflet", icon: "🪞", biome: 1, tier: "normal", hp: 16, idle: [2, 2.8], moves: [imite("Imite-moi !", 2.6, 1, 2), frappe("Éclat de verre", "lr", 1.4, 1)], lore: "Il fait tout comme toi. Sauf quand c'est toi qui dois faire comme lui." },
  { id: "chevalier", name: "Chevalier noir", icon: "🤺", biome: 1, tier: "elite", hp: 46, armor: 2, idle: [1.8, 2.6], weak: ["foudre"], moves: [frappe("Estocade", "centre", 1.35, 2, 2), serie("Enchaînement", ["lr", "opp", "lr"], 0.6, 1.4, 1, 2), garde("Garde haute", 1.2, 2)], lore: "Son armure n'a pas de défaut. Ses articulations, si." },
  { id: "necromancien", name: "Nécromancien", icon: "🧙", biome: 1, tier: "elite", hp: 46, idle: [1.8, 2.6], weak: ["lumiere"], moves: [rire("Malédiction du rire", 4, 1), frappe("Rayon d'os", "lr", 1.35, 1, 2), soin("Drain de vie", 2.2, 0.12), imite("Imite-moi !", 2.4, 1)], lore: "Il parle aux morts. Ils ne répondent pas toujours poliment." },
  {
    id: "liche", name: "La Liche", icon: "☠️", crown: "👑", aura: "#b48cff", biome: 1, tier: "boss", hp: 120, undead: true, idle: [1.8, 2.6], weak: ["lumiere"],
    moves: [frappe("Rayon d'os", "lr", 1.35, 1, 2), rire("Malédiction du rire", 4, 1), imite("Imite-moi !", 2.4, 1), serie("Danse macabre", ["lr", "opp"], 0.65, 1.4, 1)],
    phases: [{ at: 0.5, text: "La Liche se relève…", speed: 1.2, moves: [regard("Regard du tombeau", 1.8, 2, 2), serie("Tempête d'âmes", ["lr", "opp", "centre", "lr"], 0.55, 1.4, 1, 2), rire("Malédiction du rire", 4, 1)] }],
    lore: "Elle a caché son âme dans une boîte à biscuits. Personne ne sait laquelle.",
  },

  // Les Abysses
  { id: "diablotin", name: "Diablotin", icon: "😈", biome: 2, tier: "normal", hp: 22, idle: [1.8, 2.6], weak: ["glace"], resist: ["feu"], moves: [serie("Fourche", ["lr", "opp"], 0.55, 1.25, 1, 2), rire("Rire moqueur", 3.5, 1)], lore: "Il rit de tout. Surtout de toi." },
  { id: "salamandre", name: "Salamandre", icon: "🦎", biome: 2, tier: "normal", hp: 27, idle: [2, 2.8], weak: ["glace"], resist: ["feu"], moves: [frappe("Jet de flammes", "centre", 1.4, 2), frappe("Coup de queue", "lr", 1.3, 1, 2)], lore: "Elle se baigne dans la lave pour se rafraîchir." },
  { id: "golem", name: "Golem de lave", icon: "🪨", biome: 2, tier: "normal", hp: 40, armor: 4, idle: [2.6, 3.4], weak: ["glace"], resist: ["feu"], moves: [charge("Poing de magma", "lr", 2.3, 3, 2), frappe("Éruption", "haut", 1.6, 2)], lore: "Lent, lourd, brûlant. Le froid le fait craquer." },
  { id: "meduse", name: "Méduse", icon: "🐍", biome: 2, tier: "normal", hp: 30, idle: [2, 2.8], moves: [regard("Regard pétrifiant", 1.9, 2, 2), frappe("Morsure de serpent", "lr", 1.3, 1)], lore: "Ne la regarde jamais quand ses yeux brillent. Ferme les tiens." },
  { id: "cerbere", name: "Cerbère", icon: "🐕", biome: 2, tier: "normal", hp: 34, idle: [2, 2.8], weak: ["glace"], moves: [serie("Trois têtes", ["lr", "opp", "lr"], 0.5, 1.35, 1, 2), frappe("Bond", "centre", 1.4, 2)], lore: "Trois têtes, une seule idée : toi." },
  { id: "demon", name: "Démon", icon: "👹", biome: 2, tier: "normal", hp: 36, idle: [1.8, 2.6], weak: ["lumiere"], moves: [frappe("Griffes", "lr", 1.25, 2, 2), imite("Pacte", 2.4, 2), frappe("Flammes", "centre", 1.4, 2)], lore: "Il propose des pactes. Ne signe rien." },
  { id: "wyverne", name: "Wyverne", icon: "🐲", biome: 2, tier: "elite", hp: 76, idle: [1.8, 2.6], weak: ["glace"], moves: [frappe("Piqué", "haut", 1.25, 2, 2), serie("Souffle", ["gauche", "centre", "droite"], 0.5, 1.5, 1), frappe("Coup de queue", "lr", 1.3, 2)], lore: "La petite cousine du dragon. Elle a quelque chose à prouver." },
  { id: "seigneur", name: "Seigneur démon", icon: "👿", biome: 2, tier: "elite", hp: 85, armor: 2, idle: [1.8, 2.6], weak: ["lumiere"], moves: [soleil("Un, deux, trois… enfer !", 1.3, 3, 2), imite("Pacte", 2.2, 2), serie("Enchaînement", ["lr", "opp", "lr"], 0.5, 1.3, 1, 2)], lore: "Il règne sur les Abysses. Enfin, juste en dessous du dragon." },
  {
    id: "dragon", name: "Le Dragon", icon: "🐉", aura: "#ff6a2b", biome: 2, tier: "boss", hp: 200, idle: [1.8, 2.5], weak: ["glace"], resist: ["feu"],
    moves: [serie("Griffes", ["lr", "opp"], 0.55, 1.3, 2, 2), serie("Souffle de feu", ["gauche", "droite", "gauche"], 0.5, 1.6, 2), frappe("Coup de queue", "haut", 1.3, 2)],
    phases: [
      { at: 0.6, text: "Le Dragon prend son envol !", speed: 1.15, moves: [frappe("Piqué", "haut", 1.2, 2, 2), regard("Regard ancien", 1.8, 2), serie("Souffle de feu", ["droite", "gauche", "droite"], 0.5, 1.5, 2)] },
      { at: 0.25, text: "La rage du Dragon !", speed: 1.3, moves: [serie("Fournaise", ["lr", "opp", "centre", "lr", "opp"], 0.45, 1.4, 1, 2), frappe("Morsure", "lr", 1.1, 3)] },
    ],
    lore: "Il dort sur un trésor depuis mille ans. Tu l'as réveillé.",
  },

  // Special: the chest that bites, and the first rat.
  { id: "mimique", name: "Coffre-mimique", icon: "🧰", draw: "mimique", biome: -1, tier: "special", hp: 20, idle: [1.8, 2.6], moves: [frappe("Croc", "lr", 1.3, 1, 2), charge("Engloutir", "centre", 2.2, 2)], lore: "Un coffre au trésor. Avec des dents." },
  { id: "rat_tuto", name: "Rat d'entraînement", icon: "🐀", biome: -1, tier: "special", hp: 9, idle: [3, 4], moves: [frappe("Morsure", "lr", 2.6, 1)], lore: "Le premier. On s'en souvient toujours." },
];

export const MONSTER = Object.fromEntries(MONSTERS.map((m) => [m.id, m]));

// Extra traits that make a monster harder; elites always have one.
export const AFFIXES = [
  { id: "enrage", name: "Enragé", icon: "😤", text: "+1 dégât à chaque coup" },
  { id: "rapide", name: "Rapide", icon: "💨", text: "attaque plus vite" },
  { id: "blinde", name: "Blindé", icon: "🛡️", text: "+2 d'armure" },
  { id: "geant", name: "Géant", icon: "⛰️", text: "+50 % de vie" },
  { id: "vampirique", name: "Vampirique", icon: "🩸", text: "se soigne quand il te touche" },
  { id: "sournois", name: "Sournois", icon: "🌫️", text: "ses zones d'attaque apparaissent tard" },
  { id: "regeneration", name: "Régénérant", icon: "💚", text: "regagne de la vie avec le temps" },
];
export const AFFIX = Object.fromEntries(AFFIXES.map((a) => [a.id, a]));

// ---------- relics ----------

export const RELICS = [
  { id: "ail", name: "Gousse d'ail", icon: "🧄", pack: "base", text: "Les morts-vivants subissent +50 % de dégâts." },
  { id: "chat", name: "Chat noir", icon: "🐈‍⬛", pack: "base", text: "15 % de chance d'éviter un coup qui t'aurait touché." },
  { id: "bottes", name: "Bottes de vent", icon: "🥾", pack: "base", text: "Chaque esquive inflige 2 dégâts à l'ennemi." },
  { id: "anneau", name: "Anneau du rieur", icon: "💍", pack: "base", text: "Tes soins rendent 1 PV de plus." },
  { id: "aimant", name: "Aimant", icon: "🧲", pack: "base", text: "+30 % d'or." },
  { id: "coeur", name: "Cœur de troll", icon: "🫀", pack: "base", text: "+2 PV max." },
  { id: "pierre", name: "Pierre à aiguiser", icon: "🔪", pack: "base", text: "+1 dégât à tes sorts physiques." },
  { id: "braise", name: "Braise éternelle", icon: "🧨", pack: "base", text: "Tes brûlures durent deux fois plus longtemps." },
  { id: "givre", name: "Cristal de givre", icon: "🧊", pack: "base", text: "Le gel dure 2 s de plus." },
  { id: "trefle", name: "Trèfle à quatre feuilles", icon: "🍀", pack: "base", text: "15 % de chance qu'un sort fasse double dégâts." },
  { id: "sablier", name: "Sablier", icon: "⏳", pack: "base", text: "Les ennemis mettent 20 % de temps en plus à préparer leurs attaques." },
  { id: "gigot", name: "Gigot", icon: "🍖", pack: "base", text: "+1 PV après chaque combat gagné." },
  { id: "casque", name: "Casque cabossé", icon: "🪖", pack: "base", text: "Commence chaque combat avec 1 bouclier." },
  { id: "lanterne", name: "Lanterne", icon: "🏮", pack: "base", text: "Montre sur la carte ce qui t'attend dans chaque salle." },
  { id: "bourse", name: "Bourse du marchand", icon: "👛", pack: "base", text: "Les marchands te font 25 % de rabais." },
  { id: "masque", name: "Masque de guerre", icon: "👺", pack: "anciennes", text: "+50 % de dégâts, mais −2 PV max." },
  { id: "plume", name: "Plume de phénix", icon: "🪶", pack: "anciennes", text: "Une fois, reviens à la vie avec 3 PV." },
  { id: "fiole", name: "Fiole de sève", icon: "🧪", pack: "anciennes", text: "Soigne 3 PV au début de chaque étage." },
  { id: "de", name: "Dé pipé", icon: "🎲", pack: "anciennes", text: "Les récompenses proposent 4 sorts au lieu de 3." },
  { id: "miroir", name: "Miroir d'argent", icon: "🔮", pack: "anciennes", text: "La première attaque de chaque combat est renvoyée à l'ennemi." },
  { id: "chapelet", name: "Chapelet", icon: "📿", pack: "anciennes", text: "Tes sorts de lumière font +3 dégâts." },
  { id: "cape", name: "Cape d'ombre", icon: "🦹", pack: "anciennes", text: "Après une esquive, ton prochain sort fait double dégâts." },
  { id: "horloge", name: "Horloge arrêtée", icon: "🕰️", pack: "anciennes", text: "Ton premier sort de chaque combat étourdit l'ennemi 2 s." },
  { id: "calice", name: "Calice de sang", icon: "🍷", pack: "anciennes", text: "Chaque monstre vaincu te soigne 1 PV." },
  // Boss trophies: never found elsewhere.
  { id: "couronne", name: "Couronne du Roi des Rats", icon: "👑", pack: "boss", text: "Une 4e carte en main." },
  { id: "phylactere", name: "Phylactère", icon: "🏺", pack: "boss", text: "+1 PV max et +1 dégât à tous tes sorts." },
  { id: "ecaille", name: "Écaille de dragon", icon: "🐉", pack: "boss", text: "Tu prends 1 dégât de moins par coup (minimum 1)." },
];
export const RELIC = Object.fromEntries(RELICS.map((r) => [r.id, r]));
export const BOSS_TROPHY = { roirat: "couronne", liche: "phylactere", dragon: "ecaille" };

// ---------- events ----------

// Riddles for the objects of Duel IA's hunt (by their names in demo/duel/jeux/objets.js):
// things a player can carry to the camera.
export const RIDDLES = {
  "une tasse": ["Le matin, je tiens ton café au chaud.", "J'ai une anse mais pas de panier."],
  "une bouteille": ["J'ai un goulot mais pas de cou.", "Je garde l'eau, le soda, ou parfois un message."],
  "une télécommande": ["Avec mes boutons, tu commandes l'image sans te lever.", "On me cherche toujours sous les coussins du canapé."],
  "un livre": ["J'ai des pages mais je ne suis pas un écuyer.", "Ouvre-moi et je te raconte des histoires."],
  "un stylo": ["Je laisse une trace d'encre partout où je passe.", "On me mâchouille pendant les devoirs."],
  "une cuillère": ["Je plonge dans la soupe mais je ne la mange jamais.", "Je suis creuse et en métal, la cousine de la fourchette."],
  "un bol": ["Le matin, je reçois les céréales et le lait.", "Je suis rond et creux, sans anse."],
  "une banane": ["Je suis jaune, courbée, et les singes m'adorent.", "On m'épluche avant de me manger."],
  "une pomme": ["Une par jour éloigne le médecin, paraît-il.", "Blanche-Neige m'a croquée, et ça s'est mal fini."],
  "une orange": ["Je porte le nom de ma couleur.", "Je suis un fruit plein de jus et de pépins."],
  "une peluche": ["Je suis toute douce et je garde tes nuits.", "Je ne mords pas, j'ai juste l'air d'un ours."],
  "une horloge ou une montre": ["J'ai des aiguilles mais je ne couds pas.", "Je te dis toujours l'heure, même quand tu es en retard."],
  "une chaussure": ["J'ai une langue mais je ne parle pas.", "Je vais toujours par deux et je dors près de la porte."],
  "des lunettes de soleil": ["Je protège tes yeux quand le ciel brille.", "Je suis noire devant et je me pose sur ton nez."],
  "une brosse à dents": ["Je te vois tous les matins et tous les soirs, avec de la mousse.", "J'ai des poils mais je ne suis pas un chat."],
  "une chaussette": ["Je suis toujours en train de perdre ma jumelle.", "Je vais dans ta chaussure, mais avant ton pied."],
  "un ballon": ["On me tape dessus et je rebondis.", "Je suis rond et je cours après les buts."],
  "un portefeuille": ["Je garde tes cartes et tes billets.", "Je suis plat et je vis dans une poche."],
  "une bougie": ["Plus je brille, plus je fonds.", "Je n'ai qu'une seule flamme dans la vie."],
  "un clavier": ["J'ai des touches mais je ne joue pas de piano.", "On m'écrit dessus, mais jamais avec un stylo."],
  "une souris d'ordinateur": ["Je suis une souris qui n'a pas peur des chats.", "On me pose la main dessus pour cliquer."],
  "des ciseaux": ["J'ai deux lames mais je ne suis pas une épée.", "Je coupe le papier mais la pierre me bat."],
};

// The events of the "?" rooms. Each choice has an effect for app.js; `test` is
// a challenge in front of the camera: objet (a riddle), couleur, sourire (hold
// a smile), sequence (do actions in a row), pont (keep the head in a band),
// pfc (rock-paper-scissors with the hand), action (one action).
export const EVENTS = [
  {
    id: "porte", name: "La porte scellée", icon: "🚪", figure: "🚪",
    text: "Une lourde porte barre le passage. Une voix sort de la serrure : « Montre-moi ce que je décris, et je t'ouvrirai mon trésor. »",
    choices: [
      { label: "Écouter l'énigme", test: "objet", win: { relic: true, gold: 20 }, lose: {} },
      { label: "Passer ton chemin", effect: {} },
    ],
  },
  {
    id: "fontaine", name: "La fontaine", icon: "⛲",
    text: "Une fontaine murmure dans le noir. Son eau brille d'un vert étrange.",
    choices: [
      { label: "Boire (au hasard : +2 PV max ou −2 PV)", effect: { gamble: [{ maxHp: 2, heal: 2 }, { hp: -2 }] } },
      { label: "Remplir ta gourde : montre une bouteille ou une tasse", test: "objet", objects: ["une bouteille", "une tasse"], win: { healAll: true }, lose: {} },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "miroir", name: "Le miroir maudit", icon: "🪞",
    text: "Ton reflet te regarde… puis te fait une grimace. « Imite-moi trois fois sans te tromper, et je te donne un secret. »",
    choices: [
      { label: "Relever le défi", test: "sequence", count: 3, win: { spell: "rare" }, lose: { hp: -1 } },
      { label: "Briser le miroir (+40 or, −1 PV max)", effect: { gold: 40, maxHp: -1 } },
    ],
  },
  {
    id: "bouffon", name: "Le bouffon triste", icon: "🃏", figure: "🤡",
    text: "Un bouffon pleure dans un coin. « Plus personne ne rit à mes blagues… Souris-moi, juste un peu ! »",
    choices: [
      { label: "Lui sourire 3 secondes", test: "sourire", seconds: 3, win: { gold: 45 }, lose: {} },
      { label: "L'ignorer", effect: {} },
    ],
  },
  {
    id: "autel", name: "L'autel de sang", icon: "🩸", figure: "🕯️",
    text: "Sur un autel de pierre, un grimoire relié de cuir rouge. Il réclame un prix.",
    choices: [
      { label: "Donner 3 PV pour un sort rare", effect: { hp: -3, spell: "rare" } },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "pont", name: "Le pont de corde", icon: "🪢", figure: "🪢",
    text: "Un vieux pont de corde au-dessus du vide. De l'autre côté, un sac de pièces. Garde l'équilibre : ta tête doit rester dans la bande verte.",
    choices: [
      { label: "Traverser", test: "pont", seconds: 7, win: { gold: 60 }, lose: { hp: -2 } },
      { label: "Faire demi-tour", effect: {} },
    ],
  },
  {
    id: "chat", name: "Le chat noir", icon: "🐈‍⬛",
    text: "Un chat noir te barre la route et te fixe de ses yeux jaunes. Il a l'air de vouloir de l'affection.",
    choices: [
      { label: "Lui faire un bisou 😗", test: "action", action: "bisou", win: { relicId: "chat" }, lose: {} },
      { label: "Le contourner", effect: {} },
    ],
  },
  {
    id: "bibliotheque", name: "La bibliothèque engloutie", icon: "📚", figure: "📖",
    text: "Des étagères pourries, des livres gonflés d'eau. Un seul brille encore… mais il ne s'ouvrira que devant un autre livre.",
    choices: [
      { label: "Lui montrer un livre", test: "objet", objects: ["un livre"], win: { upgrade: true, spell: "choix" }, lose: {} },
      { label: "Fouiller au hasard", effect: { gamble: [{ spell: "choix" }, { hp: -2 }] } },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "gobelin", name: "Le gobelin joueur", icon: "🎲", figure: "👺",
    text: "« Pierre, feuille, ciseaux ! Trois manches, 25 pièces d'or en jeu ! » Ta main : ✊ pierre, ✋ feuille, ✌️ ciseaux.",
    choices: [
      { label: "Jouer (25 or en jeu)", test: "pfc", needGold: 25, win: { gold: 25 }, lose: { gold: -25 } },
      { label: "Refuser", effect: {} },
    ],
  },
  {
    id: "statue", name: "La statue qui pleure", icon: "🗿",
    text: "Une statue de pierre pleure des larmes bleues. « Montre-moi la couleur du ciel, et je te bénirai. »",
    choices: [
      { label: "Lui montrer du bleu", test: "couleur", color: "bleu", win: { maxHp: 1, heal: 3 }, lose: {} },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "puits", name: "Le puits aux souhaits", icon: "🪙", figure: "🪣",
    text: "Un puits très profond. On entend des pièces tinter tout au fond.",
    choices: [
      { label: "Jeter 20 or (une chance sur deux : une relique)", effect: { gold: -20, gamble: [{ relic: true }, {}] }, needGold: 20 },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "forgeron", name: "Le forgeron fantôme", icon: "⚒️", figure: "👻",
    text: "Un forgeron transparent tape sur une enclume. « Je peux renforcer un sort. Donne-moi 30 or… ou un bout de métal : une cuillère ou des ciseaux. »",
    choices: [
      { label: "Payer 30 or", effect: { gold: -30, upgrade: true }, needGold: 30 },
      { label: "Lui montrer du métal", test: "objet", objects: ["une cuillère", "des ciseaux"], win: { upgrade: true }, lose: {} },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "champignons", name: "Les champignons lumineux", icon: "🍄",
    text: "Des champignons qui brillent dans le noir. Ils ont l'air… comestibles ?",
    choices: [
      { label: "En manger (au hasard)", effect: { gamble: [{ heal: 4 }, { maxHp: 1 }, { hp: -2 }] } },
      { label: "Partir", effect: {} },
    ],
  },
  {
    id: "sorciere", name: "La sorcière du chaudron", icon: "🧹", figure: "🧙‍♀️",
    text: "Une sorcière touille un chaudron. « Apporte-moi un ingrédient de la couleur que je dis, et ma potion est à toi ! »",
    choices: [
      { label: "Accepter", test: "couleur", color: "hasard", win: { healAll: true, maxHp: 1 }, lose: {} },
      { label: "Partir", effect: {} },
    ],
  },
];
export const EVENT = Object.fromEntries(EVENTS.map((e) => [e.id, e]));

// ---------- the sanctuary: what souls buy between runs ----------

export const UPGRADES = [
  { id: "vie", name: "Cœur vaillant", icon: "❤️", text: "+1 PV max au départ", costs: [12, 30, 60] },
  { id: "bourse", name: "Bourse de départ", icon: "💰", text: "+20 or au départ", costs: [8, 20, 40] },
  { id: "couleurs", name: "Grimoire des couleurs", icon: "🎨", text: "Sorts de couleur : montre du rouge, du bleu, du vert, du jaune", costs: [20] },
  { id: "visages", name: "Grimoire des visages", icon: "🎭", text: "Sorts du visage : bisou, clin d'œil, yeux fermés, sourcils", costs: [25] },
  { id: "interdit", name: "Grimoire interdit", icon: "📕", text: "Sorts d'ombre : Pacte du démon, Malédiction, Vampirisme", costs: [40] },
  { id: "anciennes", name: "Reliques anciennes", icon: "🏺", text: "9 reliques de plus dans le donjon", costs: [45] },
  { id: "rares", name: "Sorts légendaires", icon: "🌟", text: "Brasier, Blizzard, Jugement, Tonnerre, Colère de la forêt", costs: [70] },
  { id: "main", name: "Quatrième carte", icon: "🃏", text: "4 cartes en main au lieu de 3", costs: [110] },
  { id: "relance", name: "Seconde chance", icon: "🔄", text: "Relancer une récompense, une fois par étage", costs: [35] },
  { id: "heritage", name: "Héritage", icon: "🎒", text: "Commencer chaque partie avec une relique", costs: [90] },
];
export const UPGRADE = Object.fromEntries(UPGRADES.map((u) => [u.id, u]));

// The rooms of the map.
export const ROOMS = {
  combat: { icon: "⚔️", name: "Combat" },
  elite: { icon: "💀", name: "Élite" },
  mystere: { icon: "❓", name: "Mystère" },
  epreuve: { icon: "⚡", name: "Épreuve" },
  tresor: { icon: "💰", name: "Trésor" },
  marchand: { icon: "🛒", name: "Marchand" },
  camp: { icon: "🔥", name: "Feu de camp" },
  boss: { icon: "👑", name: "Boss" },
};

// What monsters say: when they appear, when the player dodges, when a blow
// lands, when they are nearly dead. Bosses have their own entrance.
export const LINES = {
  entree: ["Un humain ! Miam.", "Tu n'aurais pas dû descendre…", "Encore un aventurier ?", "Grrr…", "C'est chez moi, ici !", "Tu sens le dentifrice."],
  esquive: ["Arrête de bouger !", "Reste tranquille !", "Raté ?!", "Tu es rapide…", "Grr, reviens ici !"],
  touche: ["Ha ha !", "Ça pique, hein ?", "Prends ça !", "Trop lent !", "Et de un !"],
  faible: ["Attends… on peut discuter ?", "Aïe aïe aïe…", "Pitié !", "Je reviendrai…"],
  roirat: "Qui ose entrer dans mon royaume de miettes ?",
  liche: "Ton âme rejoindra ma collection.",
  dragon: "Tiens… un petit déjeuner qui marche tout seul.",
  gobelin: "Ta bourse a l'air bien lourde…",
  vampire: "Tu as un joli cou.",
  fantome: "Hou… hou…",
  reflet: "Fais comme moi. Si tu peux.",
  gargouille: "…",
  meduse: "Regarde-moi dans les yeux.",
};
