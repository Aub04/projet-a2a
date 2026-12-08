// Génère le rapport Word du projet : node generer_rapport.js
// Les résultats sont lus dans ../results/campagne (resume.json, figures/*.png) et ../bench_modele/resultats.
// Relancer après chaque campagne : les tableaux et figures se mettent à jour.
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell, WidthType,
  ShadingType, BorderStyle, ImageRun, PageBreak, Footer, PageNumber, LevelFormat, TableOfContents,
} = require("docx");

const RACINE = path.resolve(__dirname, "..");
const CAMPAGNE = path.join(RACINE, "results", "campagne");
const SORTIE = path.join(__dirname, "Rapport_projet_A2A.docx");
const LARGEUR = 9026; // A4 moins 2 x 2,54 cm, en DXA
const BLEU = "1F4E79";
const GRIS = "F2F2F2";

// ---------------------------------------------------------------------------------------------------------------
// Petits outils
// ---------------------------------------------------------------------------------------------------------------
function runs(texte, base = {}) {
  // **gras** et `code` dans le texte
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let i = 0, m;
  while ((m = re.exec(texte))) {
    if (m.index > i) out.push(new TextRun({ text: texte.slice(i, m.index), ...base }));
    const t = m[0];
    if (t.startsWith("**")) out.push(new TextRun({ text: t.slice(2, -2), bold: true, ...base }));
    else out.push(new TextRun({ text: t.slice(1, -1), font: "Consolas", size: 19, ...base }));
    i = m.index + t.length;
  }
  if (i < texte.length) out.push(new TextRun({ text: texte.slice(i), ...base }));
  return out;
}
const P = (t, o = {}) => new Paragraph({ children: runs(t, o.run || {}), spacing: { after: 120, line: 276 },
  alignment: o.align || AlignmentType.JUSTIFIED, ...(o.para || {}) });
const H1 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(t)], pageBreakBefore: true });
const H2 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(t)] });
const H3 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(t)] });
const puce = (t, niveau = 0) => new Paragraph({ numbering: { reference: "puces", level: niveau }, children: runs(t),
  spacing: { after: 60, line: 264 } });
const puces = (liste) => liste.map((t) => puce(t));
const code = (lignes) => lignes.map((l, k) => new Paragraph({
  children: [new TextRun({ text: l || " ", font: "Consolas", size: 17 })],
  shading: { type: ShadingType.CLEAR, color: "auto", fill: GRIS },
  spacing: { after: k === lignes.length - 1 ? 160 : 0, line: 240 },
}));
const legende = (t) => new Paragraph({ children: [new TextRun({ text: t, italics: true, size: 18, color: "555555" })],
  alignment: AlignmentType.CENTER, spacing: { after: 200 } });

const bord = { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" };
const bords = { top: bord, bottom: bord, left: bord, right: bord };
function tableau(entetes, lignes, largeurs, { gauche = false } = {}) {
  const total = largeurs.reduce((a, b) => a + b, 0);
  const cellule = (t, k, entete) => new TableCell({
    borders: bords, width: { size: largeurs[k], type: WidthType.DXA },
    shading: entete ? { type: ShadingType.CLEAR, color: "auto", fill: "DCE6F1" } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: [new Paragraph({ children: runs(String(t ?? ""), { size: 18, bold: entete || undefined }),
      alignment: k === 0 || gauche ? AlignmentType.LEFT : AlignmentType.CENTER })],
  });
  return new Table({
    width: { size: total, type: WidthType.DXA }, columnWidths: largeurs,
    rows: [new TableRow({ tableHeader: true, children: entetes.map((t, k) => cellule(t, k, true)) }),
      ...lignes.map((l) => new TableRow({ children: l.map((t, k) => cellule(t, k, false)) }))],
  });
}
const apresTableau = () => new Paragraph({ children: [], spacing: { after: 120 } });

function image(fichier, largeurCm = 15.5) {
  if (!fs.existsSync(fichier)) return [P(`(figure manquante : ${path.basename(fichier)})`, { run: { italics: true } })];
  const buf = fs.readFileSync(fichier);
  // dimensions PNG lues dans l'en-tête
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  const largeurPx = Math.round(largeurCm / 2.54 * 96);
  return [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 },
    children: [new ImageRun({ type: "png", data: buf, transformation: { width: largeurPx, height: Math.round(largeurPx * h / w) } })] })];
}

const pct = (x) => (x === null || x === undefined ? "n/a" : `${Math.round(100 * x)} %`);
const nb = (x, d = 0) => (x === null || x === undefined ? "n/a" : Number(x).toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d }));
const NOM = { p2p: "Pair-à-pair", orchestrateur: "Orchestrateur", glouton: "Glouton (sans IA)", solveur: "Solveur exact" };
const DIFF = { facile: "facile", serre: "serré", tres_serre: "très serré" };

// ---------------------------------------------------------------------------------------------------------------
// Données
// ---------------------------------------------------------------------------------------------------------------
const lireJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf-8")) : null);
const resume = lireJson(path.join(CAMPAGNE, "resume.json"));
const meta = lireJson(path.join(CAMPAGNE, "meta.json"));
const benchFichier = fs.existsSync(path.join(RACINE, "bench_modele", "resultats"))
  ? fs.readdirSync(path.join(RACINE, "bench_modele", "resultats")).filter((f) => f.startsWith("resume_")).sort().pop() : null;
const bench = benchFichier ? lireJson(path.join(RACINE, "bench_modele", "resultats", benchFichier)) : null;
const analyse = lireJson(path.join(__dirname, "analyse.json")); // textes d'analyse rédigés après la campagne

// ---------------------------------------------------------------------------------------------------------------
// Contenu
// ---------------------------------------------------------------------------------------------------------------
const C = [];

// Page de titre
C.push(
  new Paragraph({ spacing: { before: 2400 }, children: [] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Projet métier IR5", size: 28, color: "555555" })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400, after: 200 },
    children: [new TextRun({ text: "Systèmes multi-agents A2A :", size: 52, bold: true, color: BLEU })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 },
    children: [new TextRun({ text: "pair-à-pair ou orchestrateur ?", size: 52, bold: true, color: BLEU })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 },
    children: [new TextRun({ text: "Comparaison expérimentale sur l'organisation des jurys de soutenance d'une école d'ingénieurs", size: 26, italics: true })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1600 }, children: [new TextRun({ text: "Rapport des étapes du projet", size: 26 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ESAIP, décembre 2026", size: 24, color: "555555" })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200 }, children: [new TextRun({ text: "Dépôt : github.com/Aub04/projet-a2a", size: 22, color: "555555" })] }),
);

// Sommaire
C.push(new Paragraph({ pageBreakBefore: true, children: [new TextRun({ text: "Sommaire", bold: true, size: 32, color: BLEU })], spacing: { after: 200 } }),
  new TableOfContents("Sommaire", { hyperlink: true, headingStyleRange: "1-2" }));

// 1. Introduction
C.push(H1("1. Introduction"),
  P("Un système multi-agents réunit plusieurs agents autonomes qui doivent se coordonner pour atteindre un objectif commun. Depuis 2025, le protocole **A2A** (Agent2Agent), publié par Google puis confié à la Linux Foundation, propose une façon standard de faire communiquer des agents IA, quels que soient leur fabricant et leur modèle : chaque agent publie une carte d'identité (ses compétences), et les agents s'échangent des messages par HTTP en JSON-RPC."),
  P("Deux grandes façons d'organiser ces agents existent. En **pair-à-pair**, il n'y a pas de chef : les agents négocient directement entre eux. Avec un **orchestrateur**, un agent central collecte les informations, décide et répartit le travail. Les deux sont souvent présentées avec leurs avantages théoriques (robustesse et confidentialité d'un côté, vue d'ensemble et efficacité de l'autre), mais rarement mesurées sur le même problème, avec les mêmes agents."),
  P("**Notre question** : sur un problème réel de coordination, quelle architecture donne les meilleurs résultats, à quel coût, et comment réagit-elle aux imprévus ?"),
  P("Pour y répondre, nous avons construit un banc d'essai complet : un contexte réaliste (l'organisation des jurys de soutenance d'une école d'ingénieurs), des agents IA qui fonctionnent avec un modèle de langage local, les deux architectures implémentées avec le SDK officiel A2A, deux références sans IA (dont un solveur qui calcule le meilleur planning possible), un outil de visualisation en direct, et une campagne de mesures sur 21 scénarios figés."),
  P("Ce rapport retrace les étapes du projet, les choix faits et leurs raisons, puis présente et analyse les résultats."));

// 2. A2A
C.push(H1("2. Le protocole A2A et les deux architectures"),
  H2("2.1 Le protocole A2A"),
  P("A2A définit comment un agent se présente et comment on lui parle :"),
  ...puces([
    "**la carte d'agent** (`/.well-known/agent-card.json`) : nom, description, adresse, compétences de l'agent ; elle permet à un autre agent de le découvrir ;",
    "**les messages** : un agent envoie à un autre une requête JSON-RPC `SendMessage` contenant un message composé de parties (texte, données JSON, fichiers) ; l'autre répond par un message ou par une tâche suivie dans le temps ;",
    "**l'indépendance** : chaque agent est un service web autonome, qui peut tourner sur une autre machine, avec un autre modèle, écrit par une autre équipe.",
  ]),
  P("Nous utilisons le SDK Python officiel `a2a-sdk` (version 1.3.0, spécification A2A 1.0). Chaque agent de notre système est un vrai serveur HTTP A2A avec sa carte ; les messages échangés sont des parties de données JSON de la forme `{type, de, a, contenu}`."),
  H2("2.2 Pair-à-pair et orchestrateur"),
  tableau(["", "Pair-à-pair", "Orchestrateur"], [
    ["Qui décide ?", "chaque agent, par négociation", "l'agent central"],
    ["Vue d'ensemble", "aucune", "complète"],
    ["Informations privées", "restent chez chaque agent, partagées au cas par cas", "toutes envoyées à l'orchestrateur"],
    ["Point de défaillance", "aucun point unique", "l'orchestrateur"],
    ["Coût en messages", "élevé (négociations)", "faible"],
    ["Conflits", "possibles (deux agents réservent la même personne)", "évités par la vue globale"],
  ], [2200, 3413, 3413], { gauche: true }), apresTableau(),
  P("Ce tableau résume les idées reçues. Le but du projet est de les **vérifier par la mesure**."));

// 3. Étapes
C.push(H1("3. Les étapes du projet"),
  H2("3.1 Étude des architectures et du protocole"),
  P("Le groupe a d'abord étudié le protocole A2A (spécification, SDK, exemples) et les architectures multi-agents : pair-à-pair (dont le protocole Contract Net, classique en négociation entre agents : un agent lance un appel d'offres, les autres répondent, il attribue) et orchestration centralisée. C'est de cette étude qu'est venue l'idée de comparer les deux sur un même problème."),
  H2("3.2 Première version (17 au 20 novembre 2026)"),
  P("Une première version a été réalisée sur le thème de la répartition des tâches de notre propre groupe de projet (un agent par membre). Elle a validé plusieurs choix techniques repris ensuite : le SDK A2A officiel, le principe « le code vérifie les règles, le modèle choisit », un générateur de scénarios et une référence sans IA. Elle a aussi montré ses limites :"),
  ...puces([
    "une seule exécution réelle par architecture, sur un ordinateur sans carte graphique : 11 secondes par appel au modèle et 31 minutes pour une exécution pair-à-pair ;",
    "l'orchestrateur retirait 5 tâches sur 15, faute de savoir faire tenir les heures de travail ;",
    "les profils des membres n'avaient pas été remplis, ce qui retirait son sens à la mesure de satisfaction ;",
    "pas d'outil de visualisation ni de campagne de mesures.",
  ]),
  P("Cette version est conservée dans le dépôt (étiquette git `v1`)."),
  H2("3.3 Nouveau contexte : les jurys de soutenance"),
  P("Nous avons choisi un contexte plus parlant et plus exigeant : **organiser les jurys de soutenance d'une école d'ingénieurs fictive**, exactement l'exercice que vit le jury qui nous écoute."),
  ...puces([
    "3 jours (lundi à mercredi), 6 créneaux d'une heure par jour (9h, 10h, 11h, 14h, 15h, 16h), 3 salles ;",
    "chaque soutenance demande un jury de **deux enseignants dont au moins un expert** du domaine du sujet (niveau 4 ou 5 sur 5) ;",
    "le **tuteur** de l'étudiant assiste mais ne juge pas : il doit être libre, mais ne peut pas être juré ;",
    "chaque enseignant a un nombre maximal de jurys, des indisponibilités, et des **préférences privées** (« plutôt le matin », « pas le mercredi après-midi », « pas plus de 2 jurys par jour », « enchaîner mes jurys sur une journée », « j'aime juger les sujets d'IA ») ;",
    "trois **imprévus** surviennent : un enseignant malade pour une journée, une salle fermée, une soutenance ajoutée au dernier moment.",
  ]),
  P("Ce problème contient une vraie difficulté de coordination : il faut que **trois personnes** (deux jurés et le tuteur) et une salle soient libres au même moment, et les experts de certains domaines sont rares."),
  H2("3.4 Choix du modèle de langage"),
  P("Les agents utilisent un modèle de langage **local** (Ollama), pour la confidentialité et pour pouvoir lancer des centaines d'exécutions sans coût. Le PC de démonstration dispose d'une carte graphique RTX 5070 Laptop (8 Go). Plutôt que de choisir sur la réputation, nous avons écrit un **mini-benchmark** de 17 décisions types de nos agents (se porter candidat, choisir un binôme, relire un planning, planifier, remplacer, échanger), chacune avec une bonne réponse vérifiable par le code."));
if (bench) {
  const q = bench.find((b) => b.model === "qwen3:8b"), l = bench.find((b) => b.model === "llama3.1:8b");
  C.push(tableau(["", "qwen3:8b rapide", "qwen3:8b avec réflexion", "llama3.1:8b"], [
    ["Réponses JSON valides", `${q.rapide.json_ok_pct} %`, `${q.think.json_ok_pct} %`, `${l.rapide.json_ok_pct} %`],
    ["Bonnes décisions", `${nb(q.rapide.correct_pct, 1)} %`, `${nb(q.think.correct_pct, 1)} %`, `${nb(l.rapide.correct_pct, 1)} %`],
    ["Temps médian par appel", `${nb(q.rapide.latence_med_s, 2)} s`, `${nb(q.think.latence_med_s, 2)} s`, `${nb(l.rapide.latence_med_s, 2)} s`],
    ["8 agents en même temps", `${nb(q.parallele.duree_totale_s, 1)} s`, "", `${nb(l.parallele.duree_totale_s, 1)} s`],
  ], [2826, 2100, 2100, 2000]), apresTableau());
}
C.push(
  P("Nous avons retenu **qwen3:8b**, entièrement chargé sur la carte graphique, en mode « mixte » : la réflexion (le modèle raisonne avant de répondre) n'est activée que pour les décisions qui en profitent, avec un plafond de longueur. Les modèles plus récents (Qwen3.5, Gemma 4) n'ont pas pu être testés : ils demandent une mise à jour d'Ollama de 2 Go et notre connexion ne dépassait pas 0,1 Mo/s. Changer de modèle ne demande de modifier qu'une ligne de configuration."),
  H2("3.5 Conception : garde-fous et équité"),
  H3("Le code vérifie, le modèle choisit"),
  P("Un modèle de 8 milliards de paramètres se trompe parfois. Nous avons donc séparé les rôles : **le code calcule les options possibles** (créneaux libres, expertise suffisante, maximum de jurys, salle disponible) et le **modèle choisit** parmi elles, classe, argumente et négocie. Les identifiants autorisés sont imposés dans le schéma JSON de la réponse : le modèle ne peut pas inventer un créneau. Une réponse invalide est renvoyée deux fois au modèle avec le message d'erreur ; ensuite, le code applique une réponse par défaut, comptée comme « repli »."),
  P("La cohérence d'ensemble (deux tuteurs qui veulent le même enseignant au même moment, planning global sans conflit) n'est **pas** garantie par ces garde-fous : c'est précisément le travail de la coordination, donc ce que nous comparons."),
  H3("Une comparaison équitable"),
  ...puces([
    "même modèle, même température (0,2), mêmes graines aléatoires, mêmes scénarios, mêmes imprévus au même moment ;",
    "**le même agent enseignant** (même code, même consigne) dans les deux architectures : seule la coordination change ;",
    "même règle de réflexion pour un même type de décision ;",
    "mêmes mesures, calculées par le même code, et deux références sans IA : un algorithme glouton et un **solveur exact** (OR-Tools CP-SAT) qui donne l'optimum.",
  ]),
  H2("3.6 Implémentation"),
  P("Le système est écrit en Python 3.12. Ses principaux modules :"),
  tableau(["Module", "Rôle"], [
    ["domain/", "modèle de données, règles dures, validateur, mesures, générateur de scénarios, glouton et solveur exact"],
    ["a2a_layer.py", "serveurs A2A (un par agent), cartes d'agent, envoi des messages"],
    ["agents.py", "agent enseignant (commun aux deux architectures), service des salles, orchestrateur"],
    ["prompts.py", "consignes données au modèle, schémas JSON, réponses par défaut"],
    ["llm.py", "client Ollama : réflexion plafonnée, relances, repli ; faux modèle pour les tests"],
    ["runner.py", "une exécution complète : planification, imprévus, mesures, trace"],
    ["campagne.py", "campagne de mesures avec reprise, résumé, tableaux et figures"],
    ["ui/", "interface « Labo » : visualisation en direct et rejeu"],
  ], [2200, 6826], { gauche: true }), apresTableau(),
  H3("Pair-à-pair : le protocole Contract Net"),
  P("L'agent du tuteur de chaque étudiant organise la soutenance : il demande au service des salles où une salle est libre, lance un **appel à candidatures** à ses collègues (en parallèle), reçoit des candidatures (les créneaux préférés de chacun), calcule les binômes possibles, fait choisir le meilleur par son modèle, réserve la salle et envoie les **attributions**. Chaque juré revérifie son agenda et accepte, ou refuse s'il a été pris entre-temps par un autre tuteur. En cas d'échec : option suivante, puis nouveau tour (3 au plus), puis signalement à un humain. Tous les tuteurs travaillent en même temps : les conflits sont réels."),
  H3("Orchestrateur : collecte, planification, concertation"),
  P("L'orchestrateur demande à chaque agent ses disponibilités, expertises et préférences, construit le planning (par lots, en commençant par les soutenances les plus contraintes, en choisissant parmi des options calculées par le code), puis soumet à chaque agent sa partie. Chaque agent **relit et objecte** s'il le faut, en citant son profil. L'orchestrateur replanifie (3 tours au plus, puis il tranche), réserve toutes les salles en un message et diffuse le planning final. Grâce à sa vue globale, il peut aussi **réparer** : déplacer une soutenance déjà placée pour faire de la place à une soutenance bloquée."),
  H3("Les imprévus"),
  P("Ils sont injectés après la planification initiale. L'enseignant malade prévient les tuteurs concernés (pair-à-pair) ou l'orchestrateur ; le service des salles annonce la fermeture ; le tuteur de la nouvelle soutenance l'organise (pair-à-pair) ou la confie à l'orchestrateur."),
  H2("3.7 Le Labo : voir les agents travailler"),
  P("Pour comprendre ce que font les agents (et ne pas avancer à l'aveugle), nous avons construit une interface web, le **Labo**. Elle montre en direct le graphe des agents et les messages qui circulent, les agents qui « réfléchissent », le planning qui se remplit, toutes les mesures, et le journal de chaque échange (avec la question posée au modèle, sa réflexion et sa réponse). Elle permet de déclencher les imprévus à la main, de rejouer une exécution enregistrée, et de rejouer **côte à côte** un pair-à-pair et un orchestrateur sur la même horloge. C'est aussi l'outil de la démonstration."));
const shots = path.join(__dirname, "captures");
if (fs.existsSync(path.join(shots, "labo_direct.png"))) C.push(...image(path.join(shots, "labo_direct.png")), legende("Le Labo pendant une exécution en direct"));
C.push(
  H2("3.8 Mise au point : ce que les essais nous ont appris"),
  P("Chaque essai est enregistré (trace complète de chaque message et de chaque appel au modèle). Les principales corrections, toutes consignées dans `docs/DECISIONS.md` :"),
  ...puces([
    "**ressources rares** : en pair-à-pair, une experte rare épuisait son maximum de jurys comme seconde jurée ailleurs. La consigne commune rappelle désormais la capacité restante, et le classement des options ne favorise plus les jurys à deux experts (un seul suffit) ;",
    "**réflexion trop longue** : pour la planification centrale, la réflexion dépassait le plafond sans conclure (près de 2 minutes par passe) : cette décision est passée en mode rapide ;",
    "**planifier tout d'un coup** : le modèle choisissait des options qui se gênaient entre elles (6 conflits sur 12). L'orchestrateur planifie maintenant par lots de 4, des soutenances les plus contraintes aux moins contraintes ;",
    "**objections sans alternative** : une objection retirait une soutenance même sans autre solution ; le jury d'origine est désormais maintenu dans ce cas ;",
    "**confidentialité** : compter les informations révélées ne suffisait pas ; nous comptons aussi combien d'agents les reçoivent (une information envoyée à 7 collègues compte 7 fois).",
  ]),
  H2("3.9 Campagne de mesures"),
  P("Les scénarios de mesure sont générés une fois pour toutes puis **figés** (leur empreinte SHA-256 est vérifiée par les tests) : 21 scénarios de test, 7 par niveau de difficulté (facile, serré, très serré), chacun avec 8 enseignants, 18 soutenances et 3 imprévus. Le générateur part d'une solution complète cachée : un planning complet existe toujours. Six autres scénarios servent à la mise au point, pour ne jamais régler le système sur les scénarios de mesure."),
  P("Chaque scénario est exécuté par les deux architectures, deux fois (graines 43 et 44), plus le glouton et le solveur. Un essai pilote vérifie d'abord que tout fonctionne (aucune règle violée, appels au modèle présents, peu de replis) et estime la durée. La campagne tourne la nuit, reprend automatiquement là où elle s'est arrêtée, et enregistre la machine, la version d'Ollama, l'empreinte du modèle et la version du code."));

// 4. Résultats
C.push(H1("4. Résultats"));
if (!resume) {
  C.push(P("Les résultats de la campagne seront insérés ici automatiquement (relancer `node generer_rapport.js` après la campagne).", { run: { italics: true } }));
} else {
  const g = resume.global, A = resume.archs;
  if (meta && meta.length) {
    const m = meta[meta.length - 1];
    C.push(P(`Campagne : ${resume.executions} exécutions, modèle ${m.modele} (Ollama ${m.ollama || "?"}), carte graphique ${String(m.gpu || "?").split(",")[0]}, code ${m.commit || "?"}.`));
  }
  C.push(H2("4.1 Vue d'ensemble"));
  const L = (nom, k, f) => [nom, ...A.map((a) => f(g[a][k]))];
  C.push(tableau(["Mesure", ...A.map((a) => NOM[a])], [
    L("Soutenances placées", "taux_placement", pct),
    L("Part de l'optimum", "ratio_optimum", pct),
    L("Plannings complets", "complet_pct", (x) => (x == null ? "n/a" : `${nb(x)} %`)),
    L("Règles violées (moyenne)", "violations", (x) => nb(x, 2)),
    L("Préférences respectées", "score_preferences", pct),
    L("Écart de charge", "ecart_charge", (x) => nb(x, 2)),
    L("Messages A2A", "messages", (x) => nb(x)),
    L("Appels au modèle", "appels_llm", (x) => nb(x)),
    L("Tokens", "tokens", (x) => nb(x)),
    L("Durée (s)", "duree_s", (x) => nb(x)),
    L("Replis du modèle", "replis_pct", (x) => (x == null ? "n/a" : `${nb(x, 1)} %`)),
    L("Infos privées révélées (créneaux)", "revele_creneaux", (x) => nb(x)),
    L("Préférences révélées", "revele_preferences", (x) => nb(x)),
    L("Copies reçues par d'autres agents", "revele_expositions", (x) => nb(x)),
  ], [3026, ...A.map(() => Math.floor(6000 / A.length))]), apresTableau());
  C.push(P("Planification initiale, moyenne sur tous les scénarios de test. La part de l'optimum compare le nombre de soutenances placées à celui du solveur exact."));
  C.push(H2("4.2 Selon la difficulté"));
  C.push(tableau(["Architecture", ...resume.difficultes.map((d) => DIFF[d] || d)], A.map((a) => [NOM[a],
    ...resume.difficultes.map((d) => { const x = resume.par_difficulte[a][d]; return `${pct(x.taux_placement)} placées, ${pct(x.score_preferences)} préf.`; })]),
  [2426, ...resume.difficultes.map(() => Math.floor(6600 / resume.difficultes.length))]), apresTableau());
  const F = (f, t) => { C.push(...image(path.join(CAMPAGNE, "figures", f)), legende(t)); };
  F("placement.png", "Soutenances placées selon la difficulté");
  F("preferences.png", "Préférences des enseignants respectées");
  C.push(H2("4.3 Coût de la coordination"));
  F("messages.png", "Messages A2A échangés pendant la planification initiale");
  F("appels_llm.png", "Appels au modèle pendant la planification initiale");
  F("duree.png", "Durée de la planification initiale");
  C.push(H2("4.4 Confidentialité"));
  F("confidentialite.png", "Créneaux privés révélés à d'autres agents");
  F("expositions.png", "Copies d'informations privées reçues par d'autres agents");
  C.push(H2("4.5 Réaction aux imprévus"));
  const types = [...new Set(A.flatMap((a) => Object.keys(resume.imprevus_par_type[a] || {})))];
  const NT = { prof_malade: "enseignant malade", salle_fermee: "salle fermée", soutenance_ajoutee: "soutenance ajoutée" };
  if (types.length) C.push(tableau(["Architecture", ...types.map((t) => NT[t] || t)], A.map((a) => [NOM[a],
    ...types.map((t) => { const x = (resume.imprevus_par_type[a] || {})[t]; return x ? `${pct(x.ratio_optimum)} de l'optimum, ${nb(x.messages)} msg` : "n/a"; })]),
  [2426, ...types.map(() => Math.floor(6600 / types.length))]), apresTableau());
  F("imprevus.png", "Après un imprévu : part de l'optimum atteinte");
  if (resume.stabilite && Object.keys(resume.stabilite).length) {
    C.push(H2("4.6 Stabilité"));
    C.push(...puces(Object.entries(resume.stabilite).map(([a, s]) => `**${NOM[a]}** : sur ${s.scenarios_compares} scénarios exécutés deux fois, ${nb(s.plannings_identiques_pct)} % des affectations sont identiques ; écart moyen de placement : ${pct(s.ecart_taux_placement)}.`)));
  }
}

// 5. Analyse
C.push(H1("5. Analyse"));
if (analyse && analyse.analyse) analyse.analyse.forEach((b) => C.push(b.titre ? H2(b.titre) : P(b.texte)));
else C.push(P("Analyse rédigée après la campagne de mesures.", { run: { italics: true } }));

// 6. Limites
C.push(H1("6. Limites et perspectives"),
  ...puces([
    "**un seul modèle**, de 8 milliards de paramètres : un modèle plus grand prendrait de meilleures décisions, mais l'écart entre architectures, lui, vient de la coordination ;",
    "**scénarios générés** : réalistes mais fictifs ; une école réelle a plus de contraintes (salles spécialisées, jurys extérieurs) ;",
    "**orchestrateur et réparation** : la réparation (déplacer une soutenance pour en placer une autre) n'existe que pour l'orchestrateur, parce qu'elle demande la vue d'ensemble ; elle est comptée à part ;",
    "**messages système** : l'horloge de la simulation (démarrage, imprévus) n'est pas comptée dans les messages ;",
    "**sécurité** : pas d'authentification entre agents (tout tourne en local) ; A2A prévoit des schémas d'authentification qu'un déploiement réel devrait utiliser ;",
    "**perspectives** : une architecture hybride (orchestrateur qui délègue la négociation aux agents), des agents de modèles différents, et un vrai test avec les préférences d'enseignants volontaires.",
  ]));

// 7. Conclusion
C.push(H1("7. Conclusion"));
if (analyse && analyse.conclusion) analyse.conclusion.forEach((t) => C.push(P(t)));
else C.push(P("Conclusion rédigée après la campagne de mesures.", { run: { italics: true } }));

// Annexes
C.push(H1("Annexe A. Reproduire les résultats"),
  ...code([
    "git clone https://github.com/Aub04/projet-a2a.git && cd projet-a2a",
    "uv sync                                   # environnement Python, versions épinglées",
    "ollama pull qwen3:8b                      # modèle local",
    "uv run pytest                             # tests (faux modèle, environ 1 min 30)",
    "uv run python -m jurys_a2a.ui.server --ouvrir           # le Labo",
    "uv run python -m jurys_a2a.campagne --pilote            # essai pilote",
    "uv run python -m jurys_a2a.campagne --split test --repetitions 2",
  ]),
  P("Toutes les décisions, avec leur date et leur raison, sont dans `docs/DECISIONS.md` ; la conception détaillée dans `docs/CONCEPTION.md`."));

// ---------------------------------------------------------------------------------------------------------------
const doc = new Document({
  creator: "Groupe projet métier IR5", title: "Systèmes multi-agents A2A : pair-à-pair ou orchestrateur ?",
  styles: {
    default: { document: { run: { font: "Calibri", size: 22 } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Calibri", size: 34, bold: true, color: BLEU }, paragraph: { spacing: { before: 240, after: 200 }, keepNext: true, outlineLevel: 0 } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Calibri", size: 27, bold: true, color: BLEU }, paragraph: { spacing: { before: 280, after: 120 }, keepNext: true, outlineLevel: 1 } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Calibri", size: 23, bold: true, color: "404040" }, paragraph: { spacing: { before: 200, after: 80 }, keepNext: true, outlineLevel: 2 } },
    ],
  },
  numbering: { config: [{ reference: "puces", levels: [
    { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } },
    { level: 1, format: LevelFormat.BULLET, text: "–", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1080, hanging: 270 } } } },
  ] }] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: "777777" })] })] }) },
    children: C,
  }],
});
Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(SORTIE, buf); console.log("écrit :", SORTIE); });
