// The names of the sprites, in the order the page maps them to the art's atlas.

macro_rules! sprites {
    ($($id:ident = $name:literal),* $(,)?) => {
        #[derive(Clone, Copy, PartialEq, Eq, Debug)]
        #[repr(u16)]
        pub enum S { $($id),* }
        pub const SPRITE_NAMES: &str = concat!($($name, "\n"),*);
    };
}

sprites! {
    SubLuciole = "sub_luciole", SubMarlin = "sub_marlin", SubForeuse = "sub_foreuse", SubSonde = "sub_sonde", SubAbysse = "sub_abysse",
    Helice = "helice", DroneSonde = "drone_sonde",
    PoissonCorail = "poisson_corail", PoissonAnge = "poisson_ange", Hippocampe = "hippocampe", Tortue = "tortue", Raie = "raie", Barracuda = "barracuda",
    Sardine = "sardine", MeduseLune = "meduse_lune", Nautile = "nautile", Calmar = "calmar", Requin = "requin", Merou = "merou",
    Lanterne = "lanterne", PoissonHache = "poisson_hache", CalmarVampire = "calmar_vampire", MeduseCouronne = "meduse_couronne",
    SiphonoTete = "siphono_tete", SiphonoSeg = "siphono_seg", RequinLutin = "requin_lutin",
    Crevette = "crevette", Baudroie = "baudroie", DragonTete = "dragon_tete", DragonSeg = "dragon_seg", Isopode = "isopode",
    PoulpeDumbo = "poulpe_dumbo", VerTube = "ver_tube",
    PoissonFantome = "poisson_fantome", Holothurie = "holothurie", MeduseGeante = "meduse_geante",
    LeviathanTete = "leviathan_tete", LeviathanSeg = "leviathan_seg", LeviathanQueue = "leviathan_queue",
    AlgueSeg = "algue_seg", Herbe = "herbe", CorailBranche = "corail_branche", CorailEventail = "corail_eventail", Anemone = "anemone",
    Eponge = "eponge", Huitre = "huitre", Coquillage = "coquillage",
    CristalBleu = "cristal_bleu", CristalRouge = "cristal_rouge", CristalVert = "cristal_vert", CristalOr = "cristal_or", Minerai = "minerai", Perle = "perle",
    Epave = "epave", EpaveMat = "epave_mat", Coffre = "coffre", Amphore = "amphore", Statue = "statue", Colonne = "colonne", Artefact = "artefact",
    Cheminee = "cheminee", RocherA = "rocher_a", RocherB = "rocher_b", Navire = "navire",
    Lueur = "lueur", Bulle = "bulle", Etincelle = "etincelle", Limon = "limon", Onde = "onde", Fusee = "fusee", Encre = "encre",
    Debris1 = "debris_1", Debris2 = "debris_2", Debris3 = "debris_3", Plancton = "plancton",
}

pub const SUB_SPRITES: [S; 5] = [S::SubLuciole, S::SubMarlin, S::SubForeuse, S::SubSonde, S::SubAbysse];
