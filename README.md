# Clair

**Un petit langage de programmation pensé pour être écrit par des agents IA (comme Claude Code), compilé en WebAssembly directement dans le navigateur.**

```
var t = 0.0;

export fn frame(dt: f64) {
  t += dt;
  draw.clear(color.BLACK);
  draw.circle(320 + 200 * math.cos(t), 240, 30, color.hsv(t * 60, 0.8, 1));
}
```

Ce programme devient un module WebAssembly de quelques centaines d'octets, compilé en quelques millisecondes par la page elle-même, et une balle qui tourne en changeant de couleur s'affiche.

## Démo : collision de galaxies

[`demo/galaxies.html`](demo/galaxies.html) : deux galaxies spirales qui entrent en collision, et chaque étoile attire **toutes** les autres. Avec 16 384 étoiles, cela fait 268 millions de calculs de gravité par pas.

- **Un seul fichier** de 69 Ko, sans rien à installer. Il marche en double-clic, sur n'importe quel hébergement (FTP compris), sur ordinateur et sur mobile.
- **Le calcul est en Rust compilé en WebAssembly** (`demo/galaxies/src/lib.rs`). Il utilise le SIMD (4 calculs par instruction) et tous les cœurs du processeur grâce aux Web Workers.
- **La page s'adapte à l'appareil** : elle mesure la machine au démarrage et choisit le nombre d'étoiles.
- **La comparaison est intégrée** : on bascule le calcul en JavaScript, ou sur un seul cœur, et le bouton **Comparer** mesure les quatre combinaisons sur l'appareil.

Mesures sur un processeur à 4 cœurs (16 384 étoiles, un pas de simulation) :

| Moteur | Temps par pas |
|---|---|
| JavaScript, 1 cœur (une page web classique) | 1 713 ms |
| WebAssembly SIMD, 1 cœur | 290 à 346 ms |
| WebAssembly SIMD, 4 cœurs | 81 ms |

WebAssembly SIMD est donc environ 5 fois plus rapide que JavaScript sur un seul cœur, et 21 fois plus rapide une fois réparti sur les 4 cœurs. L'écart grandit avec le nombre de cœurs. Même si JavaScript utilise tous les cœurs lui aussi, WebAssembly garde l'avantage du SIMD, que JavaScript n'a pas.

Le même calcul pourrait aussi tourner sur la carte graphique (WebGPU), mais WebGPU n'est pas encore disponible partout. Cette démo montre ce que WebAssembly apporte au processeur, sur n'importe quel navigateur moderne.

Pour reconstruire le fichier, il faut Rust et la cible `wasm32-unknown-unknown` :

```bash
node demo/galaxies/build.mjs
```

## Démo : retouche photo avec IA locale

[`demo/retouche/`](demo/retouche/) : un éditeur photo qui tourne entièrement sur l'appareil. Il n'y a ni serveur, ni compte, ni clé d'API, ni coût à l'usage, et aucune photo n'est envoyée.

- **Réglages en direct** : exposition, contraste, saturation, température, netteté, débruitage et vignette. Ils sont calculés en Rust/WebAssembly (`demo/photo/src/lib.rs`) sur tous les cœurs. Le débruitage (un filtre bilatéral 7 × 7, soit 49 voisins par pixel) est le réglage le plus lourd.
- **Détourage par IA** : le modèle U²-Net « silueta » (44 Mo, licence Apache 2.0) tourne dans le navigateur grâce à ONNX Runtime Web, lui-même en WebAssembly. Les bords du masque sont ensuite affinés par un filtre guidé en Rust. Si l'appareil manque de mémoire, l'éditeur bascule tout seul sur « u2netp », un modèle léger de 5 Mo, moins précis.
- **iPhone et iPad** : on utilise ONNX Runtime Web 1.18 en mode un seul cœur. Depuis la version 1.19, le moteur réserve d'un coup 4 Go de mémoire partagée, ce que Safari sur iOS refuse (« RangeError: Out of memory », voir [l'issue GitHub](https://github.com/microsoft/onnxruntime/issues/22086)).
- **Arrière-plans** : flou façon mode portrait (le sujet ne déborde pas dans le flou), transparent (export PNG) ou couleur unie.
- **Export en pleine résolution** : jusqu'à 16 Mpx sur ordinateur et 8 Mpx sur mobile. Sur téléphone, la photo passe par le menu de partage.
- **Comparer les moteurs** : le bouton mesure le même rendu en WebAssembly et en JavaScript, sur 1 cœur et sur tous.

Mesures sur un processeur à 4 cœurs, avec une photo de 12 Mpx (aperçu de 2,6 Mpx), débruitage et netteté activés :

| Moteur | Temps pour réafficher l'aperçu |
|---|---|
| JavaScript, 1 cœur (une page web classique) | 1,3 à 1,5 s par mouvement de curseur |
| WebAssembly SIMD, 4 cœurs | 0,1 à 0,15 s |

L'analyse par l'IA prend quelques secondes (un seul cœur). Le premier lancement télécharge en plus le modèle (44 Mo), que le navigateur garde ensuite en cache.

**Mise en ligne** : copier le dossier `demo/retouche/` tel quel sur l'hébergement (par FTP, par exemple). Le fichier `.htaccess` fourni indique aux serveurs Apache le bon type pour les fichiers `.wasm` et `.onnx`.
- Contrairement à la démo des galaxies, cette page ne s'ouvre pas en double-clic : le navigateur refuse de charger le modèle depuis le disque.

Pour reconstruire le dossier, il faut Rust (cible `wasm32-unknown-unknown`), puis :

```bash
cd demo/photo && npm install && node build.mjs
```

## Démo : votre photo en 3D

[`demo/relief/`](demo/relief/) : une IA estime la profondeur de chaque point d'une photo, puis la photo bouge en relief quand on penche le téléphone, qu'on glisse le doigt ou qu'on bouge la souris.

- **L'IA** : Depth Anything V2 Small (licence Apache 2.0), dont j'ai réduit les poids à 8 bits (35 Mo au lieu de 99, pour une qualité visuellement identique). Elle tourne sur l'appareil grâce à ONNX Runtime Web en WebAssembly et estime la profondeur en 2 à 3 secondes.
- **Le rendu 3D** : un shader WebGL suit, pour chaque pixel, un rayon à travers la carte de profondeur (« parallax occlusion mapping »). Les objets proches cachent vraiment ce qui est derrière eux quand on bouge.
- **Les commandes** : inclinaison du téléphone (iPhone et Android), animation automatique, vue de la carte de profondeur, et export d'une vidéo de 5 secondes à partager.

Comme pour la retouche, il suffit de copier le dossier tel quel sur l'hébergement.

## Démo : Causette, une IA de conversation hors ligne

[`demo/causette/`](demo/causette/) : un petit ChatGPT qui tourne entièrement dans le navigateur. Il ne demande ni compte, ni clé, ni serveur, et une fois chargé il marche même en mode avion.

Causette rassemble aussi les autres démos d'IA, avec le bouton + :

- **Photo** : on joint une image et on pose une question dessus. Causette libère la mémoire de son modèle de conversation et charge le modèle de vision de [Causette voit](#démo--causette-voit-une-ia-qui-regarde-vos-photos), qui reste ensuite pour la conversation : un téléphone n'a pas la place pour deux modèles à la fois.
- **Document** : on joint un PDF ou un texte, et Causette répond à partir de lui en citant les pages, avec la recherche de [Causette lit](#démo--causette-lit-discutez-avec-un-pdf). pdf.js n'est chargé qu'à ce moment-là.
- **Traduire** : un mode où les messages (ou le texte d'une photo, d'un menu, d'un panneau) sont traduits par le [traducteur hors ligne](#démo--traducteur-hors-ligne), sans passer par l'IA de conversation. Sur téléphone, le modèle de conversation attend sur l'appareil pendant ce temps et revient ensuite.
- **Karaoké** : on choisit une chanson, et l'IA du [karaoké](#démo--karaoké-ia) sépare la voix de la musique dans la conversation, avec un lecteur (de la voix seule au karaoké) et les deux pistes à télécharger. Sur téléphone, le modèle de conversation attend sur l'appareil pendant le calcul.
- **Sur un hébergement**, copier `demo/llm/`, `demo/lit/`, `demo/traducteur/` et `demo/karaoke/` à côté de `demo/causette/`.

- **Le moteur** : wllama, c'est-à-dire llama.cpp (le moteur de référence pour faire tourner des modèles de langage) compilé en WebAssembly. L'ancien moteur est la version 2.3.7, dont la variante un seul cœur emploie une mémoire ordinaire en 32 bits, compatible iPhone. La version 2.4 passe en mémoire 64 bits (Memory64), ce que Safari refuse.
- **Le moteur v3, par défaut depuis qu'il marche sur iPhone** (l'ancien reste accessible avec `?moteur=v2`, sans photos ni documents) : wllama 3.8 sait calculer sur la puce graphique (WebGPU), là où le navigateur le permet.
  - Sur Safari, il prend sa variante « compat », en 32 bits mais plus lente.
  - Le test de wllama pour choisir sa variante se trompe sur iPhone : Safari y accepte de créer une mémoire 64 bits depuis JavaScript, mais refuse ensuite le module 64 bits. La page remplace ce test par une question posée directement à l'analyseur WebAssembly.
  - Cette variante demande une mémoire partagée de 4 Go, qu'iOS refuse. La page abaisse ce plafond à la taille du modèle plus 512 Mo.
  - Elle essaie d'abord la puce graphique, puis le processeur. Le bandeau indique où le calcul se fait.
  - La puce graphique n'a pas pu être testée ici : le GPU logiciel de l'environnement de développement n'a pas les calculs en 16 bits que llama.cpp exige.
- **Les modèles** : Qwen 2.5 Instruct (licence Apache 2.0), réduit à 4 bits. Deux tailles sont proposées : 0,5 milliard de paramètres (400 Mo, téléphone ou ordinateur) ou 1,5 milliard (1,1 Go, ordinateur conseillé).
  - Le navigateur télécharge le modèle une seule fois depuis Hugging Face, puis le garde en cache.
  - La page essaie d'abord le dépôt officiel de Qwen, puis un miroir connu du même fichier.
  - Pour essayer un autre modèle GGUF : `?model=<URL du fichier .gguf>`.
- **Plusieurs cœurs** : le fichier `.htaccess` fourni (serveurs Apache) permet de les utiliser ; sans lui, ou sur iPhone, l'IA tourne sur un seul cœur.
- **Ce qui a été testé, et ce qui ne l'a pas été** : tout le circuit (chargement, conversation, affichage au fil de l'eau, bouton Stop, mode iPhone) a été vérifié dans Chromium avec un mini-modèle de test aux poids aléatoires. Les vrais modèles n'ont pas pu être essayés depuis l'environnement de développement, qui n'a pas accès à Hugging Face.

## Démo : Causette voit, une IA qui regarde vos photos

[`demo/voit/`](demo/voit/) : on prend une photo (ou on en choisit une) et on pose des questions dessus : ce qu'il y a, ce qui est écrit, combien de personnes… Tout se passe sur l'appareil, la photo n'est envoyée nulle part.

- **Le modèle** : LFM2.5-VL de Liquid AI (licence LFM Open License), en deux tailles : 450 millions de paramètres (environ 350 Mo, téléphone) ou 1,6 milliard (environ 1,3 Go, ordinateur). La page trouve les fichiers sur Hugging Face par leur niveau de compression (Q4_0 pour le modèle, Q8_0 pour la partie vision), avec la génération précédente (LFM2-VL) en secours.
- **Le moteur** : wllama 3, partagé avec Causette dans [`demo/llm/`](demo/llm/), avec les mêmes correctifs pour l'iPhone. Pour l'installer sur un hébergement, copier `demo/llm/` à côté de `demo/voit/`.
- **Les photos** sont réduites à 512 pixels de côté sur téléphone (768 sur ordinateur) avant d'être montrées à l'IA : bien plus rapide, et suffisant pour ce modèle.
- **Ce qui a été testé** : tout le circuit (recherche des fichiers, téléchargement, lecture hors ligne à la visite suivante, photo, questions enchaînées), en mode iPhone simulé, avec un mini-modèle de vision aux poids aléatoires fabriqué pour l'occasion. Le vrai modèle n'a pas pu être essayé depuis l'environnement de développement, qui n'a pas accès à Hugging Face.

## Démo : Causette lit, discutez avec un PDF

[`demo/lit/`](demo/lit/) : on donne un PDF (contrat, notice, cours, règlement…) et on lui pose des questions. L'IA répond à partir du document en citant les pages, et la page montre les passages lus, avec les mots de la question surlignés. Rien ne quitte l'appareil.

- **La lecture** : pdf.js de Mozilla (licence Apache 2.0), dans sa version pour navigateurs plus anciens, extrait le texte page par page. Les fichiers texte (.txt, .md) marchent aussi. Un PDF sans texte (un scan) est signalé.
- **La recherche des passages** : le document est découpé en passages d'environ 120 mots, classés par BM25, la formule classique des moteurs de recherche, sur des mots français sans accents, sans mots courants et sans terminaisons. Pas de second modèle à télécharger. Les 3 meilleurs passages (6 sur ordinateur) sont donnés à l'IA.
- **L'IA** : le même Qwen 2.5 que Causette, via le moteur partagé de [`demo/llm/`](demo/llm/). Un modèle déjà téléchargé pour Causette sert directement.
- **Un exemple** est fourni : le règlement fictif d'une médiathèque, en PDF, pour essayer sans document sous la main.
- **Ce qui a été testé** : la lecture du PDF d'exemple par pdf.js et la recherche, avec de vraies questions dont le passage attendu est vérifié (tests automatiques) ; tout le parcours dans la page en mode iPhone simulé, avec le mini-modèle de test. Les réponses du vrai modèle n'ont pas pu être essayées ici.

## Démo : Causette code, une IA qui programme des jeux en Clair

[`demo/code/`](demo/code/) : on décrit un petit jeu (« des balles qui rebondissent », « un vaisseau qui évite des astéroïdes »…). Une petite IA l'écrit en Clair, le compilateur lui renvoie chaque erreur avec la correction à faire, elle corrige, et le jeu tourne aussitôt en WebAssembly. On peut ensuite demander des modifications, ou retoucher le code à la main.

- **La boucle** ([`demo/code/agent.js`](demo/code/agent.js)) : l'IA reçoit un aide-mémoire de Clair et un programme complet en exemple (environ 2 800 caractères en tout). Après chaque essai, les erreurs du compilateur, avec leur indice, lui sont renvoyées, jusqu'à 4 essais. C'est exactement l'usage pour lequel Clair a été conçu : des erreurs assez précises pour qu'une IA les corrige seule.
- **L'IA** : Qwen 2.5 Coder (licence Apache 2.0), 0,5 milliard de paramètres sur téléphone, 1,5 milliard sur ordinateur, via le moteur partagé de [`demo/llm/`](demo/llm/), avec une mémoire de 4 096 jetons.
- **Sur téléphone** : des flèches et une touche Espace apparaissent sous le jeu quand le programme lit le clavier.
- **Ce qui a été testé** : la boucle de correction avec des réponses préparées (tests automatiques : l'erreur et sa correction exacte sont bien renvoyées, l'IA abandonne proprement après 4 essais) ; toute la page en mode iPhone simulé avec le mini-modèle de test, y compris les flèches tactiles et l'affichage des erreurs d'exécution. La qualité du code écrit par le vrai modèle n'a pas pu être mesurée ici : une petite IA réussit les jeux simples, moins les compliqués.

## Démo : traducteur hors ligne

[`demo/traducteur/`](demo/traducteur/) : un traducteur qui tourne entièrement sur l'appareil, pour le texte et les photos. Ni compte ni serveur : rien de ce qu'on écrit ou photographie n'est envoyé, et une fois chargé il marche en mode avion.

- **La traduction** : Bergamot, le moteur des traductions hors ligne de Firefox, compilé en WebAssembly, avec les modèles « tiny » de Mozilla (licence MPL 2.0). Français, anglais et espagnol ; entre le français et l'espagnol, la traduction passe par l'anglais. Une phrase se traduit en quelques centièmes de seconde.
- **Les photos** : on photographie un menu, un panneau ou un document ; Tesseract (licence Apache 2.0) lit le texte, qu'on peut corriger avant de le traduire.
- **iPhone** : les deux moteurs tournent sur un seul cœur, en mémoire 32 bits ordinaire. Les blocs de mémoire du moteur de traduction ont été réduits (de 128 à 16 Mo, trois octets changés dans le fichier WebAssembly, documentés dans `build.mjs`) : un modèle prend environ 240 Mo au lieu de 440.
- **Hors ligne** : la page garde ses fichiers sur l'appareil, et un bouton enregistre d'un coup toutes les langues avant un voyage (78 Mo en tout).
- **Réutilisable** : `demo/traducteur/translate.js` offre la traduction et la lecture de photos à d'autres pages, comme Causette.
- **Ce qui a été testé** : de vraies traductions et la lecture d'une photo de menu, dans Chromium en mode iPhone simulé, y compris hors ligne après rechargement. Pas encore sur un vrai iPhone. Les modèles sont petits : la traduction peut se tromper, surtout sur les menus.

## Démo : karaoké IA

[`demo/karaoke/`](demo/karaoke/) : choisissez une chanson, une IA sépare la voix de la musique directement sur l'appareil. Un curseur passe de la voix seule à la musique seule (le karaoké), et les deux pistes se téléchargent en WAV. Rien n'est envoyé sur Internet.

- **L'IA** : SCNet (2024, licence MIT ; provenance et licences détaillées dans `demo/karaoke/LICENCES.txt`), 11 Mo en poids 8 bits. Elle tourne avec ONNX Runtime Web 1.18 en WebAssembly, dans sa version un seul cœur à mémoire ordinaire, la seule qu'accepte l'iPhone.
- **Plusieurs calculs en parallèle sans en-têtes spéciaux** : le morceau est découpé en segments de 11 s. Sur ordinateur, plusieurs workers ont chacun leur propre moteur WebAssembly (3 sur un processeur à 4 cœurs) ; sur téléphone, un seul.
- **Moins de mémoire** : la longueur des segments est devenue libre dans le modèle (aucun poids appris n'est modifié). ONNX Runtime réserve alors 515 Mo au lieu de 1,25 Go pour 11 s de musique.
- **Mesures** (Chromium, processeur à 4 cœurs) : 82 s de calcul par minute de musique avec 3 workers, 188 s avec un seul ; compter plusieurs minutes pour une chanson sur téléphone, écran allumé. Sur un mélange test (voix parlée sur du jazz), 88 % de l'énergie de la voix arrive dans la piste voix ; voix + musique redonnent exactement l'original.
- **Réutilisable** : `demo/karaoke/separate.js` est un module sans DOM (`separate()`, `toWav()`, `release()`), utilisé aussi par Causette.

## Démo : Duel IA, bats l'IA avec ta caméra

[`demo/duel/`](demo/duel/) : des mini-jeux contre un avatar, l'écran coupé en deux (en haut l'avatar dans sa pièce, en bas ta caméra ; côte à côte en paysage). La reconnaissance d'images tourne sur l'appareil : rien n'est envoyé.

- **Chasse aux objets** (caméra arrière) : un objet est demandé (une tasse, un stylo, une télé…) ; trouve-le chez toi et vise-le, pendant que l'avatar scanne les objets de sa pièce avec sa tablette. Deux modèles se relaient : un détecteur d'objets (EfficientDet-Lite0, 80 classes) et une reconnaissance d'images au centre de l'écran (EfficientNet-Lite0, 1 000 classes), pour 30 objets du quotidien ; il faut 3 détections d'affilée pour valider.
- **Ping-pong tête** (caméra avant) : ta raquette suit ton nez (détecteur de visage BlazeFace), celle de l'avatar suit la balle.
- **Imite la pose** (caméra avant) : l'avatar annonce une pose et commence à la faire ; copie-la avant lui (squelette du corps, Pose Landmarker). 7 poses, reconnues par des règles mesurées en largeurs d'épaules.
- **Attrape les étoiles** (caméra avant) : touche les étoiles qui tombent du bout des doigts (Hand Landmarker), pendant que l'avatar attrape les siennes.
- **Trois niveaux** d'avatar : Débutant, Malin, Champion.
- **Le moteur** : MediaPipe de Google (licence Apache 2.0), en WebAssembly à mémoire ordinaire de 32 bits, comme l'iPhone l'exige ; chaque jeu ne charge que ses modèles (0,2 à 10 Mo). Les modèles 8 bits tournent sur le processeur, les autres sur la puce graphique quand c'est possible.
- **Ce qui a été testé** : chaque jeu dans Chromium en mode iPhone, avec des photos de test de Google en guise de caméra : les objets d'une planche de photos (chaise, ordinateur portable, ballon, guitare, montre) sont reconnus, le visage d'un portrait guide la raquette, la pose « bras en croix » d'une photo de yoga est reconnue (et aucune autre), les bouts des doigts d'une photo de main attrapent des étoiles. Pas encore sur un vrai iPhone.

## Démo : Le Donjon, un roguelite à jouer avec ton visage

[`demo/donjon/`](demo/donjon/) : un donjon sous ta maison, différent à chaque descente. En haut la salle et son monstre, en bas ta caméra, devenue un miroir magique. Tout se joue sans toucher l'écran.

- **Lancer des sorts** : chaque carte en main montre un geste. Fais-le devant la caméra et tiens-le un instant : ✊ coup d'épée, ✌️ éclair, ✋ bouclier, 😁 soin, 😮 rugissement qui étourdit, 😗 charme, 😉 visée, 😌 méditation… Les sorts de couleur demandent de montrer un objet rouge, bleu, vert ou jaune.
- **Esquiver** : quand un monstre prépare un coup, une zone rouge s'allume sur le miroir ; sors ta tête de la zone avant que le cercle se referme. Certains monstres ont leurs ruses : ferme les yeux devant la Méduse, ne bouge plus devant la Gargouille (« un, deux, trois… soleil ! »), ne souris pas quand le Fantôme hurle, imite le Reflet.
- **Un donjon nouveau à chaque partie** : trois étages (la Cave, la Crypte, les Abysses) puis les Profondeurs sans fond. Chaque étage est une carte générée : combats, élites, salles mystère, épreuves, trésors (parfois une mimique), marchand, feu de camp, et un boss en plusieurs phases. 29 monstres avec des traits au hasard (enragé, blindé, sournois…), 25 sorts, 27 reliques, 14 événements.
- **Dans le miroir, c'est toi** : l'image de la caméra prend la lumière de l'étage (torches de la Cave, froid bleu de la Crypte, rouge des Abysses). Tes sorts partent de ta main ou de ta bouche, ton bouclier t'entoure la tête, les griffes et les flammes des monstres te frappent au visage et fendent le miroir. Tes reliques se portent : la couronne du Roi des Rats sur ta tête, le chat noir sur ton épaule, une plume, un casque, des peintures de guerre. La salle bouge avec ta tête comme une fenêtre, et le monstre te suit des yeux et te parle.
- **Micro-défis** : des ordres éclair de plus en plus rapides, à la WarioWare, avant que la mèche brûle (« Souris ! », « Cache-toi ! », « Attrape la pièce avec ton nez ! », « Dis oui au roi ! », « Ne souris pas ! »…). On les trouve dans les salles ⚡ Épreuve, quand un boss change de phase et lance sa malédiction, et dans le mode Épreuves éclair de l'écran titre, sans fin, avec son record.
- **Les salles mystère** se jouent aussi à la caméra : énigme à résoudre en montrant un objet de chez toi (« J'ai une anse mais pas de panier »), pont de corde où garder la tête dans une bande qui bouge, pierre-feuille-ciseaux contre un gobelin, miroir à imiter.
- **Progresser** : les monstres vaincus donnent des âmes ; au Sanctuaire, elles débloquent pour toujours plus de vie, de nouveaux sorts (couleurs, visages, sorts interdits, sorts légendaires), des reliques, une quatrième carte en main. Un Donjon du jour, le même pour tout le monde, se partage en emojis.
- **Sans toucher l'écran** : hors combat, on répond avec la main : 1 à 4 doigts pour choisir, 👍 pour continuer, ✋ pour passer.
- **Ambiance** : salles peintes en perspective pour chaque étage, torches, brume ou braises, monstres animés. Musique et bruitages sont créés en direct par le navigateur (Web Audio), différents à chaque partie.
- **Les IA** : MediaPipe de Google (Apache 2.0) en WebAssembly 32 bits : le visage et ses expressions (Face Landmarker, 3,8 Mo) et les gestes des mains (Gesture Recognizer, 8,4 Mo), plus la détection d'objets de Duel IA pour les énigmes. Rien n'est envoyé.
- **Ce qui a été testé** : des parties entières au clavier en mode test (`?test`), et avec les vrais modèles dans Chromium en mode iPhone, sur une fausse caméra (un visage qui se balance et des mains qui changent de geste) : la calibration au sourire, les choix au doigt, des sorts lancés au poing et à l'index, des coups esquivés de la tête. Des tests automatiques vérifient les cartes générées, le contenu et les règles des combats. Pas encore sur un vrai iPhone.

## Démo : Nébula, un shoot'em up en WebAssembly

[`demo/nebula/`](demo/nebula/) : un shoot'em up vertical pour le téléphone et l'ordinateur. Tout ce qui demande du calcul tourne en Rust compilé en WebAssembly (SIMD) : la simulation du combat, le gaz de la nébuleuse, la musique.

- **Piloter** : on glisse le doigt n'importe où sur l'écran et le vaisseau suit le mouvement du doigt. Il tire tout seul. Deux doigts ou le bouton rond lâchent une bombe ; la surcharge se remplit en frôlant les balles. À la souris, le vaisseau suit le pointeur (clic droit : bombe, clic gauche : surcharge). Au clavier : flèches ou ZQSD, Espace, Maj. À la manette : stick, A, B.
- **Toujours différent** : dix secteurs de plus en plus durs (la Ceinture d'astéroïdes, la Nébuleuse, la Station en ruine, l'Essaim, le Cœur, puis les Glaces, la Forge, le Cimetière, la Tempête et le Néant), chacun avec son boss (le Concasseur, la Méduse, la Forteresse, la Reine, le Cœur, la Comète qui lance ses éclats de glace, le Titan et ses marteaux, l'Argo, cuirassé fantôme qui disparaît et réapparaît ailleurs, l'Orage et sa cage d'éclairs, l'Architecte et ses quatre mains). Après le dixième, une vraie fin : le vaisseau s'échappe en hyperespace, quelques lignes, le générique, un bonus de cristaux, et le record du temps le plus court pour finir le jeu. Rien ne s'apprend par cœur : le côté d'où frappe un marteau, le sens où balaie un laser (il penche déjà un peu de ce côté pendant sa charge), le sens des spirales et les déplacements des boss sont tirés au hasard à chaque fois. Un metteur en scène tire les vagues parmi 17 formations faites à la main (dont les lanciers qui plongent, les gardiens à bouclier, les fantômes et les orbes reliés par un arc électrique), selon le goût du secteur et le calme de l'écran. Un Défi du jour donne la même graine à tout le monde.
- **Lisibilité** : un réglage Décor (vif, doux, sombre) atténue le ciel et le gaz pour que les balles se détachent toujours ; le gaz ne peut plus virer au blanc. Tout ce qui se ramasse est entouré d'un anneau lumineux qu'aucune balle ennemie ne porte, et les boss gardent leur dessin sous le feu (leur flash d'impact est bref et rationné).
- **Langues et accessibilité** : anglais ou français, au choix dans les Réglages (au premier lancement, la langue du téléphone). Le premier lancement s'ouvre sur un avertissement photosensibilité qui propose le mode photosensible : plus aucun clignotement rapide (boss, lasers, éclairs de la Tempête, HUD), des flashs lents et faibles, pas de voile rouge, une caméra calme. Le réglage « réduire les animations » du système adoucit aussi les secousses. Téléphone tourné en paysage : un écran demande de le remettre droit et la partie attend.
- **Comme une appli** : une icône tirée du vaisseau Éclair et un manifeste ; ajouté à l'écran d'accueil de l'iPhone, le jeu s'ouvre en plein écran.
- **Construire son vaisseau** : à chaque niveau, trois modules au choix parmi 26 (faisceau, missiles, canon à rail, drones, trou noir, lames en orbite, ricochets, arcs électriques, champ cryo, réflexes qui figent le temps…), et un module rare à chaque secteur nettoyé. Les cristaux ramassés débloquent trois autres vaisseaux au hangar (Rempart, Spectre, Nova).
- **Ce que fait le WebAssembly** : un gaz simulé en direct (fluides stables de Stam avec confinement de vorticité, 120 × 214 cellules, 20 itérations de pression par image) que les moteurs, les explosions et les trous noirs remuent ; 2 200 poussières et les braises des explosions portées par ses tourbillons ; jusqu'à 12 000 balles et 24 000 particules ; une grille de collisions ; des essaims qui volent en nuée. Une image de simulation coûte environ 2 ms sur un ordinateur de bureau.
- **Le rendu** (WebGL2) : ciels procéduraux par secteur (nébuleuses, planète à anneaux, chantier spatial, nid organique, étoile du Cœur), vaisseaux éclairés en direct par les tirs et les explosions grâce à leurs cartes de relief, lumière en haute dynamique avec halo (bloom), ondes de choc qui déforment l'image, lentille gravitationnelle des trous noirs, aberration chromatique. La résolution s'adapte pour garder la fluidité.
- **Les graphismes** ne sont pas des images : `atlas.js` dessine chaque vaisseau, boss, astéroïde et icône au chargement, en trois couches (couleur, lumière émise, relief).
- **La musique** est composée en direct par un synthétiseur en Rust/WebAssembly qui tourne dans un AudioWorklet, sans aucun fichier audio. Chaque scène a son ambiance : écran titre, chacun des dix secteurs, chaque boss, victoire, défaite, hangar, et une musique de fin qui reprend les thèmes entendus pendant la partie. Elle monte en intensité avec le combat (batterie, arpèges, puis le thème complet). Les 26 bruitages sont synthétisés de la même façon ; ceux qui se répètent sans cesse (tirs, impacts, frôlements, missiles) sont doux et varient à chaque coup, le faisceau a une voix continue au lieu d'un grésillement répété, et les cristaux ramassés à la suite montent la gamme du morceau en cours. Sur iPhone, quand Safari revient sans le son, le premier toucher reconstruit l'audio.
- **Ce qui a été testé** :
  - des tests automatiques vérifient que le moteur est déterministe, que le premier secteur amène ses vagues et son boss, que chacun des dix boss peut être vaincu, que leurs lasers balaient tantôt d'un côté tantôt de l'autre, que toutes les armes à la fois restent stables dans tous les secteurs, que chaque secteur mène au suivant, que chaque texte existe en anglais et en français et que le mode photosensible tient d'une partie à l'autre ;
  - un audit dans Chromium (iPhone, tablette, ordinateur, manette simulée) a reproduit puis corrigé : la pause juste après un boss qui bloquait le jeu, les cartes validées deux fois par un double toucher, l'écran de fin masqué par une animation en retard, la manette qui continuait d'avancer et ne servait pas dans les menus, le pilotage perdu après une bombe à deux doigts, l'épilogue sauté au retour d'une autre appli, les renforts des boss qui tiraient encore après leur mort, une sauvegarde abîmée qui empêchait le jeu de démarrer, et la résolution qui baissait pour rien sur un écran à 30 ou 50 Hz ;
  - dans Chromium en mode iPhone : le dernier boss vaincu, la fin, l'écran de victoire et la sauvegarde de la fin ;
  - dans Chromium en mode iPhone : le pilotage au doigt (vrais événements tactiles), la bombe à deux doigts, une partie complète (boss, bilan, récompense, secteur suivant, fin), le clavier, et la musique qui démarre.
  - Pas encore sur un vrai iPhone.

## Démo : Abysse, une plongée dans les grands fonds

[`demo/abysse/`](demo/abysse/) : un mini-sous-marin quitte le navire L'Albatros et descend dans une grotte sous-marine de 4 000 m, différente à chaque plongée. Le monde, sa faune et ses courants sont simulés en Rust compilé en WebAssembly ; la musique aussi.

- **Piloter** : on pose le doigt n'importe où et on glisse, le sous-marin part dans cette direction et sa lampe éclaire devant lui. À la souris, il va vers le pointeur ; au clavier, flèches ou ZQSD ; à la manette, un stick pour avancer, l'autre pour la lampe.
- **La lampe** fait tout : elle révèle la roche, scanne les créatures qu'on garde dans le faisceau (elles entrent dans l'encyclopédie et rapportent des crédits), mais elle attire aussi les prédateurs. Le sonar dessine les parois et signale trésors et dangers ; une fusée éclairante distrait un requin ; éteindre la lampe et couper le moteur rend discret.
- **Cinq zones** de plus en plus noires : le Récif ensoleillé, la Pente et ses forêts de kelp, le Crépuscule où la vie s'allume, les Abysses et leurs cheminées brûlantes, la Fosse où vit le Léviathan. 28 espèces (bancs de poissons, méduses, calmars, baudroies à leurre, siphonophores, dragons noirs, isopodes…) et leurs variantes rares (albinos, lumineuses, géantes).
- **Le dilemme** : chaque plongée ramène coquillages, perles, cristaux, minerai, amphores, coffres d'épaves et reliques des Veilleurs, mais il faut décider quand remonter. La batterie s'épuise, et sous sa profondeur maximale la coque se fissure. Un naufrage perd tout le butin ; une remontée d'urgence n'en sauve que la moitié.
- **Revenir** : cinq sous-marins à acheter (Luciole, Marlin et sa poussée, Foreuse qui creuse la roche, Sonde et son impulsion électrique, Abysse pour toucher le fond), six améliorations chacun ; la coque décide jusqu'où l'on peut descendre. Une encyclopédie à compléter avec ses primes, vingt reliques nommées, une prime pour chaque première descente dans une zone, trois contrats par jour et une plongée du jour, la même pour tout le monde.
- **Ce que fait le WebAssembly** : la grotte est générée morceau par morceau pendant la descente, avec un champ de distance exact à la roche (transformée de Felzenszwalb, affinée par la densité continue) ; il sert aux collisions, aux créatures qui évitent les parois, au sonar et, sur la carte graphique, à la forme de la roche et aux ombres de la lampe. Un fluide (Stam) suit la caméra : l'hélice, les créatures et les cheminées le remuent, il soulève le limon et porte le plancton qui s'illumine quand l'eau bouge. Jusqu'à 3 200 poissons en bancs (boids sur une grille), des chasseurs qui guettent la lumière, le Léviathan qui ne passe pas dans les boyaux étroits. Une image de simulation coûte environ 1 ms sur un ordinateur de bureau.
- **Le rendu** (WebGL2) : la roche est sculptée à partir du champ de distance (relief, strates, fissures, veines minérales qui luisent dans les grands fonds), éclairée par la lampe avec des ombres douces, par le soleil près de la surface (rayons coupés par la roche, caustiques) et par la vie des abysses. Le faisceau traverse une eau où la neige marine scintille, la couleur de l'eau et des créatures change avec la profondeur, puis halo lumineux, vignette et effets de pression.
- **Les graphismes** ne sont pas des images : `atlas.js` dessine chaque sous-marin, créature, décor et icône au chargement, en trois couches (couleur, lumière émise, relief).
- **La musique** est composée en direct par un synthétiseur en Rust/WebAssembly dans un AudioWorklet ; elle s'assombrit avec la profondeur et se tend quand un prédateur chasse.
- **Ce qui a été testé** :
  - des tests automatiques vérifient que la grotte est ouverte de la surface au fond pour chaque graine, que la même graine donne la même plongée, qu'un Luciole est écrasé sous sa profondeur maximale, qu'on remonte avec son butin, que l'Abysse atteint la Fosse en croisant toutes les zones et que la foreuse ouvre un passage ;
  - dans Chromium en mode iPhone et sur grand écran : le pilotage au doigt et à la souris, les écrans (navire, hangar, atelier, encyclopédie, contrats, pause, bilan), les cinq zones, et le son qui démarre ;
  - pas encore sur un vrai iPhone.

## Démo : Écho, l'horreur où l'on ne voit que par le son

[`demo/echo/`](demo/echo/) : tout est noir. Chaque son (un pas, une pierre lancée, un claquement de mains, et même un vrai claquement dans le micro) envoie une onde qui dessine le décor en points et en lignes de lumière pendant quelques secondes. Sous une ville enfouie, il faut trouver les sceaux dorés puis la porte, pendant que des créatures aveugles chassent à l'oreille. À jouer au casque.

- **Se déplacer** : au doigt, à gauche on glisse pour marcher (à peine : on est discret, à fond : on court), à droite on glisse pour regarder ; deux boutons, Claquer et Pierre. Sur ordinateur, la souris est capturée : ZQSD ou flèches, Maj pour courir, C pour marcher sans bruit, Espace ou clic droit pour claquer, clic gauche pour lancer une pierre. À la manette, les deux sticks, A pour claquer, B pour lancer.
- **Le son, c'est la vue et le danger** : un claquement révèle toute la salle, mais il s'entend loin ; courir éclaire devant soi et attire tout ce qui rôde. Les créatures se révèlent en rouge quand elles cliquent, grognent ou courent ; une pierre lancée au loin les attire ailleurs. Quatre espèces : le Rôdeur, le Hurleur dont le cri réveille les autres, le Colosse qui entend battre les cœurs, et le Muet, qu'on ne voit que dans l'écho de sa propre voix.
- **Cinq profondeurs** de plus en plus grandes : les Caves, les Égouts (l'eau fait sonner chaque pas), les Catacombes, le Sanctuaire et ses salles immenses, l'Abîme dont les murs respirent. Après la cinquième, la descente peut continuer sans fin.
- **Revenir** : des labyrinthes générés à chaque partie, des créatures qui n'entendent pas tout pareil d'une partie à l'autre, un don à choisir parmi trois entre deux profondeurs (pas de velours, écho persistant, second souffle…), les 24 pages du carnet de la dernière expédition à retrouver, et une descente du jour, la même pour tout le monde.
- **Ce que fait le WebAssembly** (Rust) : chaque son lance de quelques centaines à 8 000 rayons qui rebondissent sur les murs (miroir sur l'eau et le métal, diffus sur la pierre) ; chaque impact laisse des points qui naissent quand l'onde arrive, à la vitesse du son ralentie, puis s'éteignent. Les points tombés près d'une arête (un coin, le pied d'un mur, le bord d'un objet, les joints des pierres) sont posés sur l'arête elle-même : c'est ce qui dessine les lignes. Les créatures entendent par le chemin le plus court dans les couloirs, pas à vol d'oiseau. Un claquement entier coûte environ 8 ms, réparti sur deux ou trois images ; les points vivent dans un anneau de 524 288 que la carte graphique lit directement.
- **Le son** est synthétisé en direct par un synthétiseur en Rust/WebAssembly dans un AudioWorklet, en binaural : chaque bruit vient de sa direction (devant, derrière, un peu au-dessus), s'étouffe derrière un mur, et la réverbération suit la taille de la salle.
- **Ce qui a été testé** :
  - des tests automatiques vérifient que chaque labyrinthe est ouvert jusqu'à la sortie et à chaque sceau, que la même graine donne la même partie, qu'un claquement pose ses points sur les murs et dessine les arêtes, que les créatures entendent un bruit fort et pas un murmure, que courir fait plus de bruit que marcher, que la porte reste fermée sans les sceaux, la saisie et le second souffle ;
  - le son, rendu hors ligne dans Chromium avec le vrai AudioWorklet : chaque scène et chaque bruitage, sans saturation ni silence ; une source qui tourne autour de la tête garde ses différences de temps et de niveau entre les oreilles (jusqu'à 0,8 ms et 24 dB) ; la réverbération va de 0,45 s dans un couloir à 3,5 s dans une grande salle ; environ 13 % d'un cœur de processeur dans le pire cas ;
  - dans Chromium en mode iPhone (debout et couché) et sur grand écran : les écrans, les commandes, une partie jusqu'à la cinquième profondeur et au-delà ;
  - pas encore sur un vrai iPhone.

## Pourquoi un langage « pour agents IA » ?

Un agent qui code travaille en boucle : il écrit, compile, lit les erreurs, corrige, puis vérifie. Clair raccourcit chaque étape de cette boucle.

- **Syntaxe familière, une seule façon de faire.** La syntaxe ressemble à Rust ou TypeScript, que les modèles connaissent bien. Il n'y a pas de variantes de style à choisir.
- **Rien d'implicite.** Pas de conversion silencieuse entre entiers et flottants. Les accolades et les `;` sont obligatoires. Mélanger `&&` et `||` sans parenthèses est refusé. Les pièges de priorité d'opérateurs ne peuvent pas arriver.
- **Des erreurs qui donnent la solution.** Chaque erreur a un code, une ligne, une colonne et, presque toujours, le correctif exact. Les réflexes venus d'autres langages (`x++`, `===`, `for (;;)`, `function`, `const`…) reçoivent la traduction en Clair. Avec `--json`, le tout est lisible par une machine.
- **Des tests dans le langage.** Les blocs `test "..." { assert_eq(...); }` s'exécutent sans navigateur.
- **L'agent peut voir ce qu'il a dessiné.** `clair render` exécute le programme sans navigateur et enregistre le canevas en PNG. Claude Code peut ouvrir cette image et vérifier son travail.
- **Reproductible.** En mode headless, le hasard est initialisé avec une graine fixe et l'horloge est virtuelle : même code, même résultat, même image.
- **Les erreurs d'exécution pointent vers la source.** Un indice hors limites, une division par zéro, une récursion infinie ou une boucle sans fin sont rapportés avec la ligne et la chaîne d'appels, au lieu d'un plantage WebAssembly opaque.
- **Toute la référence tient sur une page.** L'agent la lit une fois avant d'écrire : [LANGUAGE.md](LANGUAGE.md).

## Essayer

Aucune dépendance, juste Node 18 ou plus récent.

```bash
npm run serve
```

Ouvrez ensuite http://localhost:8080/ pour accéder au bac à sable : éditeur, exemples (balles, spirale, jeu de la vie, serpent), recompilation pendant la frappe, bouton Tests, téléchargement du `.wasm` et lien de partage.

## Mettre un programme Clair dans n'importe quelle page

```html
<script type="module" src="clair.js"></script>
<script type="text/clair">
  export fn main() {
    draw.clear(0x1d2b53);
    draw.text("Bonjour !", 40, 40, 32, color.WHITE);
  }
</script>
```

Chaque balise `<script type="text/clair">` (dans la page, ou avec `src="fichier.clair"`) est compilée en WebAssembly et affichée dans un canevas. Voir [examples/embed.html](examples/embed.html).

## En ligne de commande (ce qu'utilise un agent)

```bash
node cli/clair.js check examples/serpent.clair --json
```

```bash
node cli/clair.js test examples/vie.clair
```

```bash
node cli/clair.js render examples/spirale.clair -o spirale.png --frames 60
```

```bash
node cli/clair.js explain E0201
```

```bash
node cli/clair.js api
```

Les autres commandes sont `run` (exécute et affiche les `io.print`) et `build` (écrit le `.wasm`).

## Comment c'est fait

Tout est en JavaScript, sans dépendance, et le même code tourne dans le navigateur et dans Node :

| Fichier | Rôle |
|---|---|
| `src/lexer.js`, `src/parser.js` | texte → arbre syntaxique, avec détection des syntaxes d'autres langages |
| `src/checker.js` | types, portées, signatures, suggestions (« vouliez-vous dire… ») |
| `src/codegen.js`, `src/wasm.js` | arbre → octets WebAssembly écrits à la main, plus une table octet → ligne source |
| `src/runtime.js` | fonctions fournies au programme (dessin, maths, clavier, erreurs) |
| `src/browser.js`, `clair.js` | exécution dans un `<canvas>` et balises `<script type="text/clair">` |
| `src/headless.js`, `src/raster.js`, `src/png.js` | exécution sans navigateur, rendu logiciel et export PNG |
| `playground/`, `index.html` | le bac à sable |

```bash
npm test
```

Ce sont 15 tests : la sémantique du langage (écrite en Clair dans `tests/language.clair`), tous les exemples, chaque message d'erreur et son correctif, les erreurs d'exécution, la ligne de commande, et la synchronisation de la doc avec les fonctions intégrées.

## Limites actuelles

C'est un prototype (v0.1). Il n'y a pas encore de structures, de chaînes manipulables (concaténation), de tableaux locaux ni de modules. Les données passent par des tableaux globaux de taille fixe, un par champ. C'est suffisant pour des visualisations, des simulations et de petits jeux. Pour aller plus loin, il faudrait commencer par les structures et les chaînes formatées.
