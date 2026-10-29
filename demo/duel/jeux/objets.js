// The objects of the hunt: what is asked in French, how it looks in the
// avatar's room, and the labels under which each model knows it: the object
// detector (EfficientDet-Lite0, COCO classes) and the image classifier
// (EfficientNet-Lite0, ImageNet classes). The tests check every label exists.

export const OBJECTS = [
  { name: "une tasse", emoji: "☕", detector: ["cup"], classifier: ["coffee mug", "cup", "measuring cup"] },
  { name: "une bouteille", emoji: "🍾", detector: ["bottle"], classifier: ["water bottle", "pop bottle", "beer bottle", "wine bottle", "pill bottle"] },
  { name: "une télé ou un écran", emoji: "📺", detector: ["tv"], classifier: ["television", "monitor", "screen"] },
  { name: "un ordinateur portable", emoji: "💻", detector: ["laptop"], classifier: ["laptop", "notebook"] },
  { name: "un clavier", emoji: "⌨️", detector: ["keyboard"], classifier: ["computer keyboard", "typewriter keyboard"] },
  { name: "une souris d'ordinateur", emoji: "🖱️", detector: ["mouse"], classifier: ["mouse"] },
  { name: "une télécommande", emoji: "🎛️", detector: ["remote"], classifier: ["remote control"] },
  { name: "un livre", emoji: "📕", detector: ["book"], classifier: ["book jacket", "comic book"] },
  { name: "un stylo", emoji: "🖊️", detector: [], classifier: ["ballpoint", "fountain pen"] },
  { name: "une chaise", emoji: "🪑", detector: ["chair"], classifier: ["folding chair", "rocking chair", "barber chair"] },
  { name: "une plante", emoji: "🪴", detector: ["potted plant"], classifier: ["pot"] },
  { name: "des ciseaux", emoji: "✂️", detector: ["scissors"], classifier: [] },
  { name: "une cuillère", emoji: "🥄", detector: ["spoon"], classifier: ["wooden spoon"] },
  { name: "un bol", emoji: "🥣", detector: ["bowl"], classifier: ["soup bowl", "mixing bowl"] },
  { name: "une banane", emoji: "🍌", detector: ["banana"], classifier: ["banana"] },
  { name: "une pomme", emoji: "🍎", detector: ["apple"], classifier: ["Granny Smith"] },
  { name: "une orange", emoji: "🍊", detector: ["orange"], classifier: ["orange"] },
  { name: "une peluche", emoji: "🧸", detector: ["teddy bear"], classifier: ["teddy"] },
  { name: "une horloge ou une montre", emoji: "⏰", detector: ["clock"], classifier: ["analog clock", "wall clock", "digital clock", "digital watch", "stopwatch"] },
  { name: "une chaussure", emoji: "👟", detector: [], classifier: ["running shoe", "Loafer", "clog", "sandal", "cowboy boot"] },
  { name: "des lunettes de soleil", emoji: "🕶️", detector: [], classifier: ["sunglass", "sunglasses"] },
  { name: "un sac à dos", emoji: "🎒", detector: ["backpack"], classifier: ["backpack"] },
  { name: "une brosse à dents", emoji: "🪥", detector: ["toothbrush"], classifier: [] },
  { name: "une lampe", emoji: "💡", detector: [], classifier: ["table lamp", "lampshade"] },
  { name: "une chaussette", emoji: "🧦", detector: [], classifier: ["sock"] },
  { name: "un parapluie", emoji: "☂️", detector: ["umbrella"], classifier: ["umbrella"] },
  { name: "un ballon", emoji: "⚽", detector: ["sports ball"], classifier: ["soccer ball", "basketball", "volleyball", "tennis ball", "rugby ball"] },
  { name: "un portefeuille", emoji: "👛", detector: [], classifier: ["wallet"] },
  { name: "une bougie", emoji: "🕯️", detector: [], classifier: ["candle"] },
  { name: "une guitare", emoji: "🎸", detector: [], classifier: ["acoustic guitar", "electric guitar"] },
];

// French names for what the detector may see besides the target, for the boxes on screen.
export const FRENCH = Object.fromEntries([
  ...OBJECTS.flatMap((o) => o.detector.map((d) => [d, o.name.replace(/^(une?|des) /, "").replace(/ ou .*/, "")])),
  ["person", "personne"],
  ["cell phone", "téléphone"],
  ["dining table", "table"],
  ["couch", "canapé"],
  ["bed", "lit"],
  ["cat", "chat"],
  ["dog", "chien"],
  ["sink", "évier"],
  ["refrigerator", "frigo"],
  ["microwave", "micro-ondes"],
  ["oven", "four"],
  ["vase", "vase"],
  ["handbag", "sac à main"],
  ["wine glass", "verre"],
  ["knife", "couteau"],
  ["fork", "fourchette"],
]);

// Does the AI see `target` in these results? Detections need a fair score, the
// classifier (on the centre of the image) a lower one: its 1000 classes split the
// score. A find also needs several sightings in a row (see the game), which keeps
// these thresholds from letting a passing glimpse count.
export const DETECTOR_MIN = 0.35;
export const CLASSIFIER_MIN = 0.15;

export function sees(target, detections = [], categories = []) {
  for (const d of detections) {
    for (const c of d.categories) {
      if (target.detector.includes(c.categoryName) && c.score >= DETECTOR_MIN) return { score: c.score, box: d.boundingBox };
    }
  }
  for (const c of categories) {
    if (target.classifier.includes(c.categoryName) && c.score >= CLASSIFIER_MIN) return { score: c.score, box: null };
  }
  return null;
}
