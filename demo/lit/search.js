// Finds the passages of a document that answer a question, without a second AI
// model: the document is cut into passages of about PASSAGE_WORDS words, and
// passages are ranked with BM25, the classic formula of search engines, on
// French words with accents removed, common words dropped and endings trimmed.

export const PASSAGE_WORDS = 120;

const STOP = new Set(`a ai aie ainsi alors as au aucun aussi autre aux avec avez avoir avons ayant c ca car ce ceci cela celle celles celui cependant ces cet cette ceux chaque chez ci comme comment combien d dans de des deja dit doit donc dont du elle elles en encore entre est et etaient etait ete etre eu eux faire fait faut il ils j je jusqu l la le les leur leurs lui m ma mais me meme mes moi moins mon n ne ni non nos notre nous on ont ou où par parce pas peu peut peuvent plus pour pourquoi qu quand que quel quelle quelles quels qui quoi s sa sans se selon ses si sinon soit son sont sous sur t ta te tes toi ton tous tout toute toutes tres tu un une vos votre vous y puis peux veux dois aller venir passe`.split(/\s+/));

// Light French stemming: enough for "emprunter", "emprunts" and "empruntés" to meet.
function stem(word) {
  if (word.length <= 4) return word;
  return word.replace(/(issements|issement|ements|ement|ations|ation|atrices|atrice|ateurs|ateur|euses|euse|eurs|eur|ances|ance|ences|ence|ites|ite|ables|able|iques|ique|ismes|isme|istes|iste|ees|ee|es|er|ez|ent|s|x|e)$/, "") || word;
}

export function words(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/œ/g, "oe")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map(stem);
}

// pages: [{ page, text }] → passages: [{ page, text }], cut on sentence ends
// where possible, each starting with the end of the previous one for context.
export function passages(pages) {
  const out = [];
  for (const { page, text } of pages) {
    const sentences = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?;:])\s+(?=[A-ZÀ-ÖØ-Þ0-9«"(])/);
    let current = [];
    let count = 0;
    for (const sentence of sentences) {
      const n = sentence.split(" ").length;
      if (count + n > PASSAGE_WORDS && current.length) {
        out.push({ page, text: current.join(" ") });
        const last = current.at(-1);
        current = last.split(" ").length < PASSAGE_WORDS / 3 ? [last] : [];
        count = current.join(" ").split(" ").length;
      }
      // A sentence longer than a passage is cut on its own.
      if (n > PASSAGE_WORDS) {
        const parts = sentence.split(" ");
        for (let i = 0; i < parts.length; i += PASSAGE_WORDS) out.push({ page, text: parts.slice(i, i + PASSAGE_WORDS).join(" ") });
        current = [];
        count = 0;
        continue;
      }
      current.push(sentence);
      count += n;
    }
    if (current.length) out.push({ page, text: current.join(" ") });
  }
  return out.filter((p) => p.text.trim());
}

export function index(list) {
  const docs = list.map((p) => {
    const tf = new Map();
    const ws = words(p.text);
    for (const w of ws) tf.set(w, (tf.get(w) ?? 0) + 1);
    return { ...p, tf, length: ws.length };
  });
  const df = new Map();
  for (const d of docs) for (const w of d.tf.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  const avg = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length);
  return { docs, df, avg };
}

// The k best passages for a question, as { page, text, score }, best first.
export function search({ docs, df, avg }, question, k) {
  const k1 = 1.5;
  const b = 0.75;
  const terms = [...new Set(words(question))];
  const scored = docs.map((d) => {
    let score = 0;
    for (const t of terms) {
      const f = d.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg));
    }
    return { page: d.page, text: d.text, score };
  });
  return scored.filter((d) => d.score > 0).sort((a, b) => b.score - a.score).slice(0, k);
}
