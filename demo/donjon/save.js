// What the game remembers in the browser: souls and upgrades between runs,
// the bestiary, settings, and the run under way (so a reload continues it).
// Storage may be missing (private browsing): the game then just forgets.

const KEY = "donjon-v1";

export function freshMeta() {
  return {
    v: 1,
    souls: 0,
    soulsTotal: 0,
    upgrades: {}, // id -> level bought
    bestiary: {}, // monster id -> { seen, killed }
    spellsSeen: {}, // spell id -> true
    stats: { runs: 0, wins: 0, best: 0, kills: 0, bossKills: 0 },
    settings: { music: 0.7, sfx: 0.9 },
    tutorial: false, // first fight done
    hints: {}, // one-time hints shown
    daily: null, // { date, result }
    run: null,
  };
}

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return freshMeta();
    return { ...freshMeta(), ...JSON.parse(raw) };
  } catch {
    return freshMeta();
  }
}

export function save(meta) {
  try {
    localStorage.setItem(KEY, JSON.stringify(meta));
  } catch {
    // Full or blocked storage: the run goes on, unsaved.
  }
}

export function wipe() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to do
  }
}

// The day's dungeon: the same seed for everyone on a given (local) date.
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const dailySeed = (date = today()) => Number(date.replaceAll("-", "")) * 7919;
