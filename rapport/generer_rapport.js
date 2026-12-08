// Génère le rapport Word du projet : npm install, puis node generer_rapport.js, puis powershell -File finaliser.ps1
// Figures : rapport/figures (captures de la démo, schémas, graphiques). Les chiffres viennent de la campagne de nuit
// (commit aa313db, results/campagne/runs.jsonl) et sont écrits en clair dans ce fichier.
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Table, TableRow, TableCell, WidthType,
  ShadingType, BorderStyle, ImageRun, Footer, Header, PageNumber, LevelFormat, TableOfContents,
} = require("docx");

const FIG = path.join(__dirname, "figures");
const SORTIE = path.join(__dirname, "Rapport_projet_A2A.docx");
const BLEU = "1F2530";
const ORANGE = "B5482B";
const GRIS = "F2F3F5";

// ---------------------------------------------------------------------------------------------------------------
// Outils de mise en page
// ---------------------------------------------------------------------------------------------------------------
function runs(texte, base = {}) {
  // **gras**, *italique* et `code` dans le texte
  const out = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let i = 0, m;
  while ((m = re.exec(texte))) {
    if (m.index > i) out.push(new TextRun({ text: texte.slice(i, m.index), ...base }));
    const t = m[0];
    if (t.startsWith("**")) out.push(new TextRun({ text: t.slice(2, -2), bold: true, ...base }));
    else if (t.startsWith("*")) out.push(new TextRun({ text: t.slice(1, -1), italics: true, ...base }));
    else out.push(new TextRun({ text: t.slice(1, -1), font: "Consolas", size: 19, ...base }));
    i = m.index + t.length;
  }
  if (i < texte.length) out.push(new TextRun({ text: texte.slice(i), ...base }));
  return out;
}
const P = (t, o = {}) => new Paragraph({ children: runs(t, o.run || {}), spacing: { after: 140, line: 288 },
  alignment: o.align || AlignmentType.JUSTIFIED, ...(o.para || {}) });
const H1 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(t)] });
const H2 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(t)] });
const H3 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun(t)] });
const puce = (t) => new Paragraph({ numbering: { reference: "puces", level: 0 }, children: runs(t),
  spacing: { after: 80, line: 276 }, alignment: AlignmentType.LEFT });
const puces = (liste) => liste.map(puce);
const code = (lignes) => lignes.map((l, k) => new Paragraph({
  children: [new TextRun({ text: l || " ", font: "Consolas", size: 17 })],
  shading: { type: ShadingType.CLEAR, color: "auto", fill: GRIS },
  spacing: { before: k === 0 ? 80 : 0, after: k === lignes.length - 1 ? 200 : 0, line: 240 },
  indent: { left: 200, right: 200 },
}));

let numFigure = 0;
function figure(fichier, legende, largeurCm = 15.5) {
  const f = path.join(FIG, fichier);
  const buf = fs.readFileSync(f);
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  const largeurPx = Math.round(largeurCm / 2.54 * 96);
  numFigure += 1;
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 160, after: 80 }, keepNext: true,
      children: [new ImageRun({ type: "png", data: buf, transformation: { width: largeurPx, height: Math.round(largeurPx * h / w) },
        altText: { title: `Figure ${numFigure}`, description: legende, name: fichier } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 },
      children: [new TextRun({ text: `Figure ${numFigure}. `, bold: true, size: 18, color: "555555" }),
        new TextRun({ text: legende, italics: true, size: 18, color: "555555" })] }),
  ];
}

const bord = { style: BorderStyle.SINGLE, size: 4, color: "BFC3C8" };
const bords = { top: bord, bottom: bord, left: bord, right: bord };
let numTableau = 0;
function tableau(titre, entetes, lignes, largeurs, { gauche = false, gras = [], fin = false } = {}) {
  const total = largeurs.reduce((a, b) => a + b, 0);
  numTableau += 1;
  const cellule = (t, k, entete, li) => new TableCell({
    borders: bords, width: { size: largeurs[k], type: WidthType.DXA },
    shading: entete ? { type: ShadingType.CLEAR, color: "auto", fill: "E4E7EB" } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    children: [new Paragraph({ children: runs(String(t ?? ""), { size: 19, bold: entete || gras.includes(`${li},${k}`) || undefined,
      color: gras.includes(`${li},${k}`) ? ORANGE : undefined }),
      alignment: k === 0 || gauche ? AlignmentType.LEFT : AlignmentType.CENTER })],
  });
  return [
    new Paragraph({ keepNext: true, spacing: { before: 160, after: 80 },
      children: [new TextRun({ text: `Tableau ${numTableau}. `, bold: true, size: 18, color: "555555" }),
        new TextRun({ text: titre, italics: true, size: 18, color: "555555" })] }),
    new Table({
      width: { size: total, type: WidthType.DXA }, columnWidths: largeurs,
      rows: [new TableRow({ tableHeader: true, children: entetes.map((t, k) => cellule(t, k, true, -1)) }),
        ...lignes.map((l, li) => new TableRow({ cantSplit: true, children: l.map((t, k) => cellule(t, k, false, li)) }))],
    }),
    ...(fin ? [] : [new Paragraph({ children: [], spacing: { after: 160 } })]),
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Contenu
// ---------------------------------------------------------------------------------------------------------------
const C = [];

// Page de titre ---------------------------------------------------------------------------------------------------
C.push(
  new Paragraph({ spacing: { before: 600 }, children: [] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Projet métier IR5", size: 28, color: "555555" })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400, after: 120 },
    children: [new TextRun({ text: "Jurys A2A", size: 60, bold: true, color: BLEU })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 },
    children: [new TextRun({ text: "Des agents IA reliés par le protocole A2A : pair-à-pair ou orchestrateur ?", size: 32, color: BLEU })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 },
    children: [new TextRun({ text: "Comparaison expérimentale sur l'organisation des jurys de soutenance d'une école d'ingénieurs", size: 24, italics: true })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400, after: 120 }, children: [new TextRun({ text: "Rapport de projet", size: 26 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 120 },
    children: [new TextRun({ text: "LE REUN Gaël, FINKELSTEIN Thomas, BEKKALI Mohamed, HERAULT Aubin, CHAABANE Mohamed Mehdi", size: 22 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ESAIP, décembre 2026", size: 22, color: "555555" })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 160 }, children: [new TextRun({ text: "Dépôt du code : github.com/Aub04/projet-a2a", size: 20, color: "555555" })] }),
);

// Sommaire --------------------------------------------------------------------------------------------------------
C.push(new Paragraph({ spacing: { before: 600 }, children: [new TextRun({ text: "Sommaire", bold: true, size: 34, color: BLEU })], spacing: { after: 200 } }),
  new TableOfContents("Sommaire", { hyperlink: true, headingStyleRange: "1-1" }));

// 1. Introduction -------------------------------------------------------------------------------------------------
C.push(new Paragraph({ pageBreakBefore: true, children: [] }), H1("1. Introduction"),
  P("Le protocole A2A (Agent2Agent), publié par Google en avril 2025 puis confié à la Linux Foundation, fixe la façon dont un agent IA se présente, reçoit un message et répond. Il ne dit rien de la façon dont un groupe d'agents doit s'organiser pour se mettre d'accord. Deux organisations reviennent souvent : le pair-à-pair, où les agents négocient directement entre eux (réputé discret mais bavard) ; et l'orchestrateur, où un agent central collecte, propose et arbitre (réputé efficace mais point de passage unique). Nous les avons vérifiées sur un même problème."),
  P("Nous avons construit les deux versions d'un même système sur un problème concret : organiser les jurys de soutenance d'une école d'ingénieurs. Chaque enseignant est représenté par son propre agent, un vrai serveur A2A qui raisonne avec un modèle de langage local. Les deux versions sont mesurées sur les mêmes scénarios et comparées à deux références sans IA, dont un solveur exact. Quatre questions guident l'étude : combien de soutenances sont placées, les préférences sont-elles respectées, combien coûte la coordination (messages, décisions du modèle), et qui apprend les informations privées des autres."));

// 2. Cahier des charges -------------------------------------------------------------------------------------------
C.push(H1("2. Le cahier des charges et son évolution"),
  P("La spécification initiale prévoyait que chaque membre de notre groupe d'alternants ait un agent connaissant ses compétences, ses disponibilités selon le rythme d'alternance et ses limites, et que les agents se répartissent les tâches du projet et calent les réunions, avec des imprévus (absence, tâche urgente, échéance avancée) et une cinquantaine d'équipes fictives pour l'évaluation. Son cadre technique a été respecté (Python, SDK A2A, un serveur par agent, même modèle local Ollama pour les deux architectures, messages JSON vérifiables, tours limités, suivi web en direct, référence sans IA), ainsi que son hypothèse à tester : orchestrateur plus rapide et économe, pair-à-pair plus respectueux des préférences."),
  P("Une première version (17-20 novembre, étiquette `v1`) a validé le SDK `a2a-sdk` 1.3.0, le principe « le code vérifie, le modèle choisit », un générateur de scénarios et une référence sans IA, mais sur un PC sans carte graphique un appel au modèle prenait 11 s et une exécution pair-à-pair 31 min, l'orchestrateur retirait 5 tâches sur 15, et les profils des membres n'avaient pas pu être remplis, ce qui ôtait son sens à la mesure de satisfaction. Le 6 décembre, nous sommes passés aux jurys de soutenance : même type de problème (personnes représentées, contraintes dures, préférences privées, imprévus), vraie difficulté de coordination (trois personnes et une salle libres en même temps), et exercice que notre jury connaît bien."),
  P("**Écarts à la spécification.** Jurys d'une école fictive au lieu des tâches du groupe (profils réels impossibles à réunir, problème plus riche) ; 21 scénarios figés dont 8 joués au lieu d'une cinquantaine d'équipes (campagne interrompue, partie 8) ; part des préférences respectées, calculée, au lieu d'une note de 1 à 5 (mesure objective et reproductible) ; glouton et solveur exact OR-Tools au lieu d'un simple algorithme (l'optimum donne une échelle) ; une page de démonstration et une page des enseignants comme interface de suivi (lisible pour un public qui découvre le sujet)."),
);

// 3. A2A ----------------------------------------------------------------------------------------------------------
C.push(H1("3. Le protocole A2A"),
  P("A2A est un standard ouvert pour que des agents écrits par des équipes différentes puissent se découvrir, se parler et se confier du travail (Google, avril 2025 ; Linux Foundation, juin 2025). Des SDK officiels existent en Python, JavaScript, Java, Go et .NET ; nous utilisons `a2a-sdk` 1.3.0, conforme à la version 1.0 de la spécification. Deux idées le structurent. L'opacité : un agent annonce ce qu'il sait faire, jamais comment ; son modèle, ses outils et sa mémoire restent chez lui, ce qui garde le profil et les notes privées d'un enseignant dans son agent. La complémentarité avec MCP : MCP relie un agent à ses outils, A2A relie des agents entre eux. Nos agents n'utilisent que A2A."),
  H2("3.1 La carte d'agent"),
  P("Chaque agent publie une carte à `/.well-known/agent-card.json` : nom, description, compétences (*skills*), formats acceptés, adresse, transport et version. Le client du SDK lit la carte avant le premier envoi et choisit le transport annoncé. Carte de Mme Ndiaye capturée pendant la démonstration (abrégée) :"),
  ...code([
    "{\"name\": \"Mme Ndiaye\", \"version\": \"2.0.0\", \"supportedInterfaces\": [{\"url\": \"http://127.0.0.1:9405\", \"protocolBinding\": \"JSONRPC\", \"protocolVersion\": \"1.0\"}],",
    " \"capabilities\": {\"streaming\": false}, \"defaultInputModes\": [\"application/json\"], \"skills\": [{\"id\": \"planifier_jurys\", ...}]}",
  ]),
  P("La carte peut déclarer une authentification (`securitySchemes`) ; tout tournant sur une machine, nous ne l'avons pas utilisée (voir les limites)."),
  H2("3.2 Messages et tâches"),
  P("Un échange est une requête JSON-RPC 2.0 en HTTP POST, méthode `SendMessage`. Un message est fait de parts (texte, fichier ou données) ; nous envoyons une part de données JSON avec notre enveloppe : `type`, `de`, `a`, `contenu`. Exemple réel : Mme Martin, tutrice de E01, demande à Mme Ndiaye si elle veut être jurée ; la réponse revient dans la même requête HTTP, avec un motif rédigé par le modèle de Mme Ndiaye."),
  ...code([
    "POST :9405/ {\"method\": \"SendMessage\", \"params\": {\"message\": {\"parts\": [{\"data\": {\"type\": \"appel_candidatures\", \"de\": \"martin\", \"a\": \"ndiaye\", \"contenu\": {\"soutenance\": \"E01\"}}}]}}}",
    "→ {\"type\": \"candidature\", \"contenu\": {\"creneaux\": [\"mer-14\", \"mar-10\", \"mar-11\"], \"motif\": \"Préférence pour les sujets de data et éviter le lundi matin.\"}}",
  ]),
  P("A2A prévoit aussi, pour les travaux longs, des tâches à état (`submitted`, `working`, `input-required`, `completed`, échec, annulée) suivies par *streaming* ou notification *push*. Nos décisions durent quelques secondes : nos agents répondent directement par un message, le même mécanisme dans les deux architectures."),
  H2("3.3 Ce que le protocole apporte, et ce qu'il laisse"),
  P("A2A apporte l'interopérabilité (n'importe quel agent A2A, dans un autre langage ou avec un autre modèle, pourrait remplacer un enseignant), la confidentialité par construction (un agent n'envoie que ce que la négociation demande, ce qui nous permet de mesurer qui apprend quoi) et le découplage (un agent n'est qu'une adresse ; passer à l'orchestrateur n'a demandé qu'un serveur de plus). Il laisse à l'application la façon de s'organiser (notre question), le vocabulaire métier (candidature, avis, objection), la mise en place de la sécurité et le coût réseau, chaque échange étant une requête HTTP."),
  P("Dans notre code, l'agent confie son message au client du SDK, qui l'envoie en HTTP au serveur A2A du destinataire (Starlette sous uvicorn, un port par agent). L'agent répond par son code, ou le code calcule les options et le modèle choisit. Chaque requête et réponse est inscrite dans un journal horodaté, le bus, qui alimente la trace, la page en direct et les mesures. Les agents ne s'appellent jamais directement en Python. Pour les tests, un transport en mémoire fabrique les mêmes objets A2A et vérifie les deux architectures en moins de deux minutes, sans réseau ni modèle."),
);

// 4. Problème -----------------------------------------------------------------------------------------------------
C.push(H1("4. Le problème : organiser des jurys de soutenance"),
  P("L'école fictive organise ses soutenances du lundi au mercredi, six créneaux d'une heure par jour (9 h, 10 h, 11 h, 14 h, 15 h, 16 h), trois salles, huit enseignants chacun représenté par son agent ; une session de mesure compte 18 soutenances. Une soutenance placée réunit au même créneau un premier juré expert du sujet (niveau 4 ou 5 sur 5), un second juré, le tuteur (qui assiste sans juger) et une salle libre, en respectant le maximum de jurys et les indisponibilités de chacun. Ce sont des règles dures : un planning qui en viole une est refusé. La difficulté est d'aligner trois agendas alors que certains experts sont rares : si un domaine a deux experts et que l'un est absent, tout repose sur l'autre, qui a peut-être atteint son maximum."),
  P("Chaque enseignant confie aussi à son seul agent des préférences, non obligatoires : « plutôt le matin », « pas le mercredi après-midi », « deux jurys par jour au plus », « enchaîner mes jurys », « j'aime juger les sujets d'IA ». Dans la démonstration, trois enseignants ont en plus confié à leur agent une note en langage libre, absente de l'agenda de l'école et invisible pour l'orchestrateur et le solveur : un conflit d'intérêts (Mme Martin et Inès Dubois, qu'elle connaît depuis l'enfance), un différend (Mme Durand et Léo Fournier), une absence non déclarée (M. Leroy, lundi 16 h, crèche)."),
  P("Trois imprévus surviennent dans chaque session, dans le même ordre pour toutes les méthodes : un enseignant malade une journée, une salle fermée une journée, une soutenance ajoutée au dernier moment. Après chacun, le planning doit redevenir valide."),
);

// 5. Système ------------------------------------------------------------------------------------------------------
C.push(H1("5. Le système et ses deux architectures"),
  P("Trois sortes d'agents, tous serveurs A2A : l'agent enseignant (un par enseignant, même classe et mêmes consignes dans les deux architectures), qui connaît le profil privé, se porte candidat, choisit un jury quand il est tuteur, accepte ou objecte ; le service des salles, sans modèle, qui tient les réservations ; et l'orchestrateur, seulement dans la seconde architecture, qui collecte, planifie et arbitre."),
  H2("5.1 Pair-à-pair : le Contract Net"),
  P("Sans chef, le tuteur organise la soutenance de son étudiant selon le Contract Net Protocol (R. G. Smith, 1980). Il demande au service des salles les créneaux libres, lance un appel à candidatures à ses sept collègues en parallèle ; chacun répond avec son modèle (créneaux qui l'arrangent et motif, ou refus). Le tuteur calcule les binômes possibles (créneau commun, au moins un expert), son modèle choisit le meilleur, il réserve la salle et envoie les attributions ; chaque juré revérifie son agenda et accepte, ou refuse s'il a été pris entre-temps. En cas d'échec, option suivante puis nouveau tour ; après trois tours, le cas est signalé à un humain. Tous les tuteurs négocient en même temps, donc les conflits sont réels, et chaque appel dévoile les créneaux libres du tuteur à sept collègues."),
  H2("5.2 Orchestrateur : collecte, planification, concertation"),
  P("L'orchestrateur demande à chaque enseignant ses disponibilités, expertises et préférences, et l'état des salles. Il planifie par lots de quatre soutenances, des plus contraintes aux moins contraintes ; pour chacune, son modèle choisit parmi des options calculées par le code. Chaque enseignant relit sa part avec son modèle et peut objecter en citant son profil ; l'orchestrateur replanifie les cas contestés, trois tours au plus, puis tranche, réserve toutes les salles en un message et diffuse le planning. Sa vue d'ensemble lui permet la réparation : déplacer une soutenance déjà placée pour libérer un juré. Les soutenances placées ainsi sont comptées à part."),
  H2("5.3 Garde-fous : le code vérifie, le modèle choisit"),
  P("Un modèle de huit milliards de paramètres se trompe parfois de format ou propose l'impossible. Le code calcule les options possibles (agendas, expertise, maximum, salle) ; le modèle choisit, et le schéma JSON imposé ne liste que les identifiants autorisés. Une réponse invalide est renvoyée avec l'erreur, deux fois au plus, puis le code applique une réponse par défaut, comptée comme repli. Un validateur indépendant revérifie tout le planning à chaque changement. Le modèle garde le vrai travail : quel créneau proposer, quel binôme, faut-il objecter, et pourquoi. La cohérence entre agents reste le travail de la coordination, donc ce que nous comparons. Aucun appel au modèle quand il n'y a pas de choix (aucune option, une seule, ou une attribution encore faisable à accepter)."),
  H2("5.4 Le modèle de langage"),
  P("Tous les agents utilisent `qwen3:8b`, servi en local par Ollama 0.21 sur le PC de démonstration (RTX 5070 Laptop 8 Go, 32 Go de mémoire). Le local garde les préférences sur la machine, rend gratuites des centaines d'exécutions et fixe température (0,2) et graine, donc la reproductibilité. Chaque décision est une requête `/api/chat` avec son schéma JSON dans `format`, quatre au plus en même temps. Nous avons choisi le modèle avec un test de 17 décisions typiques de nos agents, chacune avec une bonne réponse vérifiable par le code."),
  ...tableau("Le test du modèle sur le PC de démonstration (17 décisions, deux fois chacune en mode rapide)", ["", "qwen3:8b rapide", "qwen3:8b avec réflexion", "llama3.1:8b rapide"], [
    ["Réponses au bon format JSON", "100 %", "100 %", "100 %"],
    ["Bonnes décisions", "64,7 %", "82,4 %", "55,9 %"],
    ["Temps médian par décision", "3,85 s", "11,09 s", "5,04 s"],
    ["8 décisions lancées en même temps", "16,2 s", "non mesuré", "23,4 s"],
  ], [3026, 2000, 2000, 2000]),
  P("La réflexion améliore les décisions mais triple leur durée, et en planification elle a dépassé deux fois son plafond de 5 000 tokens : elle ne sert qu'à la relecture d'un planning (plafond 2 500), dans les deux architectures. Qwen3.5 et Gemma 4 n'ont pas pu être essayés (mise à jour d'Ollama de 2 Go, connexion à 0,1 Mo/s)."),
  P("**Comparaison équitable.** Seule l'organisation diffère : même modèle, température et graines, mêmes scénarios et imprévus au même moment, même agent enseignant et mêmes consignes, même règle de réflexion, mêmes mesures calculées par le même code. Deux références sans IA : un glouton, qui place les soutenances une par une, et un solveur exact (OR-Tools CP-SAT), qui donne l'optimum."),
  P("**Code (Python 3.12).** `domain/` (données, règles, validateur, mesures, générateur, glouton et solveur), `a2a_layer.py` (serveurs, cartes, transports HTTP et mémoire), `agents.py` (enseignant, salles, orchestrateur), `prompts.py` et `llm.py` (consignes, schémas, réponses par défaut, client Ollama, faux modèle), `bus.py` (journal), `runner.py` et `campagne.py` (exécutions et campagne avec reprise), `demande.py` et `ui/` (démonstration)."),
);

// 6. Démonstration ------------------------------------------------------------------------------------------------
C.push(H1("6. La démonstration"),
  P("Une interface à cinq onglets, trop chargée, a été remplacée le 7 décembre par une seule page : on tape en français la soutenance à organiser (le modèle en extrait étudiant, sujet, jour et tuteur), et les agents la négocient en direct dans les deux architectures. Les neuf soutenances déjà prévues sont placées au lancement par les agents avec les règles du code, sans modèle ; la demande arrive comme un imprévu, seule négociée avec le vrai modèle, pendant que le solveur calcule ce qu'il ferait avec le seul agenda officiel."),
  P("Chaque architecture a sa colonne : un schéma des messages A2A en direct (trait plein si le modèle décide, fin si c'est une règle ; un agent clignote quand il attend son modèle), un fil numéroté des messages traduits en phrases, et un tableau de bord (durée, messages, décisions du modèle, informations privées partagées, préférences respectées, soutenances déplacées) relié aux définitions et au code. Une case montre l'erreur qu'aurait faite le solveur. S'y ajoutent une fenêtre « Comment ça marche », la page « Les enseignants », deux secours (« Arrêter », et « LLM faux » où le code répond avec les mêmes messages A2A) et une trace complète dans `runs/` (messages, questions, réflexions et réponses du modèle)."),
  H2("6.1 Les trois demandes de base"),
  ...tableau("Chaque demande cache une information que seul un agent connaît", ["Demande", "Ce que seul un agent sait", "Ce que fait le solveur sans IA"], [
    ["Inès Dubois, cybersécurité, mardi", "Mme Martin la connaît depuis l'enfance", "met Mme Martin dans le jury"],
    ["Léo Fournier, IA, lundi", "Mme Durand ne serait pas impartiale", "met Mme Durand dans le jury"],
    ["Yanis Morel, cybersécurité, lundi", "M. Leroy part à 16 h le lundi (crèche)", "place Yanis lundi 16 h avec M. Leroy"],
  ], [2500, 3600, 2926], { gauche: true }),
  P("Les agents lisent la note avec leur modèle et écartent l'enseignant concerné sans dévoiler la raison. Lors de nos essais du 8 décembre, ils les ont respectées sur les quatre exemples de la page, dans les deux architectures, puisque ce sont les mêmes agents enseignants qui lisent les notes."),
  H2("6.2 Le cas difficile"),
  P("Pour Yanis, le lundi, M. Benali, expert en cybersécurité, est absent, et M. Lambert, l'autre expert, a atteint son maximum de trois jurys. Le pair-à-pair cherche trois tours puis signale le cas à un humain : personne ne voit la semaine entière pour libérer M. Lambert. L'orchestrateur retire M. Lambert d'une autre soutenance, puis place Yanis lundi à 15 h avec M. Lambert et Mme Durand."),
  ...tableau("Le cas difficile avec le vrai modèle (deux essais le 7 décembre, avant l'ajout des notes privées)", ["Mesure", "Pair-à-pair", "Orchestrateur", "Solveur sans IA"], [
    ["Soutenance organisée", "non", "lundi 15 h", "lundi 16 h, avec M. Leroy"],
    ["Durée de la négociation", "84 à 92 s", "102 à 107 s", "moins d'une seconde"],
    ["Messages A2A", "48", "34", "0"],
    ["Décisions du modèle", "15", "9", "0"],
    ["Informations privées partagées", "156", "0", "0"],
    ["Autres soutenances modifiées", "0", "1", "0"],
  ], [3026, 1900, 1900, 2200], { gras: ["0,2", "2,2", "3,2", "4,2"] }),
  P("L'orchestrateur ne partage ici aucune information privée car il a reçu tous les agendas en préparant la semaine. La note de M. Leroy ne change pas son résultat (15 h) ; le solveur, lui, choisit 16 h avec M. Leroy, qui sera parti. Une variante « échanges entre collègues », réservée au pair-à-pair, permet en dernier recours à un expert à son maximum de demander à un collègue de le remplacer dans un de ses jurys (le code vérifie, le modèle du collègue décide, le tuteur valide) : le pair-à-pair trouve alors lundi 14 h (87 s, 52 messages). Elle sort du cadre de la comparaison et n'a pas été mesurée sur la campagne."),
);

// 7. Mise au point ------------------------------------------------------------------------------------------------
C.push(H1("7. Mise au point"),
  P("Chaque essai laisse une trace complète. Les corrections, datées et justifiées dans `docs/DECISIONS.md` (conception : `docs/CONCEPTION.md` ; démonstration et secours : `docs/DEMO.md`), s'appliquent aux deux architectures sauf mention contraire."),
  ...puces([
    "**Ressources rares.** Une experte rare épuisait ses jurys comme seconde jurée : plus de bonus aux jurys à deux experts, capacité restante rappelée, options de l'orchestrateur diversifiées.",
    "**Planification centrale** (orchestrateur). Douze soutenances d'un coup donnaient six conflits sur douze : lots de quatre, des plus contraintes aux moins contraintes, jury d'origine maintenu sans alternative, réparation comptée à part.",
    "**Réflexion.** Trop longue en planification (118 s et 93 s par passe), passée en mode rapide. Ollama ne compte pas les tokens de réflexion sous format imposé : nous les estimons, la durée restant l'indicateur fiable.",
    "**Transport.** Sous Windows, une connexion réutilisée était fermée pendant une longue décision : une connexion neuve par message (moins d'1 ms) et reprise automatique des exécutions en panne.",
    "**Relecture après un imprévu.** L'orchestrateur ne fait plus relire que les journées qui changent (après la campagne, non mesuré).",
    "**Confidentialité.** Nous comptons aussi les copies, une par destinataire : envoyer à sept collègues pèse plus qu'à un seul agent.",
  ]),
);

// 8. Résultats ----------------------------------------------------------------------------------------------------
C.push(H1("8. Campagne de mesures et résultats"),
  P("Les scénarios sont figés (empreinte SHA-256 vérifiée par les tests) et générés à partir d'une solution complète cachée. 21 scénarios de test étaient prévus (7 faciles, 7 serrés, 7 très serrés ; 8 enseignants, 18 soutenances, 3 imprévus chacun), et 6 autres ont servi à la mise au point."),
  P("La campagne de nuit (6-7 décembre, vrai modèle) a été arrêtée par le système au huitième scénario, faute de mémoire, après 31 exécutions ; trois exécutions de l'orchestrateur ont échoué sur l'erreur réseau (partie 7) et le solveur n'a pas traité le dernier scénario. Nous ne l'avons pas relancée. Les moyennes portent sur les cinq scénarios joués par les quatre méthodes (deux faciles, un serré, deux très serrés), une fois chacun : des tendances, pas des écarts fins."),
  ...tableau("Moyennes par session sur les 5 scénarios complets (en couleur : la meilleure des deux architectures)", ["Mesure", "Pair-à-pair", "Orchestrateur", "Glouton", "Solveur exact"], [
    ["Soutenances placées", "93 %", "97 %", "97 %", "100 %"],
    ["Règles violées", "0", "0", "0", "0"],
    ["Préférences respectées", "84 %", "74 %", "68 %", "96 %"],
    ["Messages A2A", "547", "78", "0", "0"],
    ["Décisions du modèle", "155", "30", "0", "0"],
    ["Tokens", "118 987", "57 720", "0", "0"],
    ["Durée de planification", "6 min 24", "6 min 35", "2 s", "2 s"],
    ["Réponses remplacées par le code", "0", "0", "sans objet", "sans objet"],
    ["Copies d'informations privées", "2 019", "116", "0", "0"],
    ["Préférences confiées à un autre agent", "0", "13", "0", "0"],
    ["Imprévus après lesquels le planning est valide", "15 sur 15", "15 sur 15", "15 sur 15", "15 sur 15"],
    ["Temps moyen pour se remettre d'un imprévu", "11 s", "144 s", "1 s", "1 s"],
  ], [3426, 1400, 1500, 1300, 1400], { gras: ["0,2", "2,1", "3,2", "4,2", "5,2", "8,2", "9,1", "11,1"] }),
  P("Aucune règle dure violée sur les 31 exécutions, aucune réponse du modèle remplacée par le code."),
  P("**Placement.** Sur les scénarios faciles et serrés, toutes les méthodes placent les 18 soutenances. Sur les deux très serrés : 30 sur 36 pour le pair-à-pair, 33 sur 36 pour l'orchestrateur, dont quatre grâce à la réparation. Le glouton fait aussi bien que l'orchestrateur (87 sur 90) ; seul le solveur place tout."),
  P("**Préférences.** Moyenne, sur les enseignants, de la part de leurs préférences mesurables respectées. Le pair-à-pair fait mieux sur quatre scénarios sur cinq (84 % contre 74 %) ; glouton 68 %, solveur 96 %."),
  P("**Coût.** Le pair-à-pair échange sept fois plus de messages (547 contre 78), prend cinq fois plus de décisions (155 contre 30) mais seulement deux fois plus de tokens, les décisions de l'orchestrateur étant plus longues. Même durée, un peu plus de six minutes : beaucoup de petites décisions en parallèle contre peu de longues à la suite."),
  P("**Informations privées** (créneaux libres ou préférences envoyés à un autre agent, une fois par destinataire). En pair-à-pair, chaque appel dévoile les créneaux du tuteur à sept collègues : plus de deux mille copies, dix-sept fois plus qu'avec l'orchestrateur, mais aucune préférence ne sort ; l'orchestrateur reçoit seul les agendas mais apprend treize préférences par session. Les créneaux distincts dévoilés sont autant (une centaine) : le pair-à-pair les éparpille, l'orchestrateur les concentre."),
  P("**Imprévus.** Les quatre méthodes rendent un planning valide après les quinze imprévus, avec une part de l'optimum proche (94 % pour le pair-à-pair, 96 % pour l'orchestrateur) et une trentaine de messages. L'orchestrateur est bien plus lent, surtout quand un enseignant tombe malade : il replanifie toute la partie touchée puis la fait relire avec réflexion. La correction de la relecture devrait réduire ce temps ; nous n'avons pas pu le mesurer."),
);

// 9. Analyse ------------------------------------------------------------------------------------------------------
C.push(H1("9. Analyse"),
  P("**Placement.** L'orchestrateur place un peu plus (97 % contre 93 %) grâce à la réparation, comme pour Yanis dans la démonstration. Mais un glouton fait aussi bien, et seul le solveur place tout."),
  P("**Préférences.** Mieux respectées en pair-à-pair (84 % contre 74 %), probablement parce que chaque enseignant y propose lui-même ses créneaux, alors que l'orchestrateur arbitre pour tous. Hypothèse de départ confirmée."),
  P("**Coût.** L'orchestrateur est bien plus économe (sept fois moins de messages, cinq fois moins de décisions). Hypothèse confirmée pour les messages, pas pour la vitesse : même durée de planification, et plus lent face aux imprévus. Sur un réseau lent ou un modèle payant à l'usage, l'écart de messages compterait davantage."),
  P("**Confidentialité.** Aucune architecture n'est vraiment discrète : le pair-à-pair multiplie les copies de créneaux, l'orchestrateur sait tout sur tous et devient un point unique à protéger. Le pair-à-pair a un avantage net : aucune préférence ne quitte l'agent de son enseignant."),
  P("**Ce que la démonstration ajoute.** Dans la campagne, toutes les contraintes sont dans les agendas, que le solveur voit aussi : il bat nos deux systèmes. Dès qu'une information n'est connue que d'une personne (conflit d'intérêts, absence non déclarée), un planificateur central, aussi parfait soit-il, se trompe. Nos agents lisent cette information et la respectent sans la dévoiler, dans les deux architectures : c'est le rôle qu'un solveur ne peut pas tenir."),
  P("**En pratique :** l'orchestrateur pour un planning serré aux experts rares (il répare) ou un réseau lent et un modèle payant (sept fois moins de messages) ; le pair-à-pair si le respect des personnes prime (aucune préférence ne sort) ; des agents dès qu'une information privée est en jeu, un solveur classique si tout est dans l'agenda."),
);

// 10. Limites et ouverture ----------------------------------------------------------------------------------------
C.push(H1("10. Limites et perspectives"),
  P("**Limites.** Un seul modèle de 8 milliards de paramètres (un plus grand déciderait mieux ; l'écart entre architectures vient surtout de la coordination, non vérifié) ; école fictive (ni salles spécialisées ni jurés extérieurs) ; peu de sessions (8 scénarios joués une fois, 5 comparables) ; mesures du cas difficile antérieures aux notes privées ; une seconde campagne sur les mêmes 8 scénarios était en cours à la remise. La réparation n'existe que pour l'orchestrateur (comptée à part), les messages d'horloge (démarrage, annonce d'un imprévu) ne sont pas comptés, et les agents ne s'authentifient pas, alors qu'un déploiement réel devrait utiliser les schémas prévus par A2A."),
  P("**Pistes.** Modèle plus grand ou modèles différents selon les agents ; campagne complète (21 scénarios, deux répétitions) ; agents sur plusieurs machines ; architecture hybride où l'orchestrateur délègue la négociation fine. Les « échanges entre collègues » montrent qu'un pair-à-pair peut récupérer une part de la vue d'ensemble."),
  P("**Ouverture : une société de transport.** Un solveur y prépare les tournées, mais certaines informations n'y entreront jamais : un sous-traitant ne montre pas son planning à un concurrent, mais son agent peut répondre à un appel d'offres par A2A ; l'agent d'un chauffeur décline un trajet sans dire pourquoi ; « j'ai oublié ma carte carburant », dit à six heures, devient un détour ou un échange de trajet. Le solveur garde les tournées et le temps de conduite ; les agents savent, gardent le privé et négocient."),
);

// 11. Conclusion --------------------------------------------------------------------------------------------------
C.push(H1("11. Conclusion"),
  P("Aucune organisation ne gagne partout : l'orchestrateur place un peu plus et coûte sept fois moins de messages ; le pair-à-pair respecte mieux les préférences, ne les confie à personne et se remet plus vite d'un imprévu ; aucun n'est vraiment discret. Quand tout est dans les agendas, un solveur classique bat nos deux systèmes ; l'intérêt des agents est de comprendre une demande en français, négocier, expliquer, réagir aux imprévus et tenir compte d'informations que personne ne confierait à un outil central, ce que la démonstration a montré trois fois sur trois. A2A a tenu sa promesse : chaque agent est un vrai serveur avec sa carte, et le même agent enseignant a servi les deux architectures."),
);

// Annexes ---------------------------------------------------------------------------------------------------------
C.push(H1("Annexe. Résultats scénario par scénario et reproduction"),
  ...tableau("Planification initiale, campagne de nuit (18 soutenances par scénario, 8 enseignants)", ["Scénario", "Difficulté", "Placées P2P", "Placées orch.", "Glouton", "Solveur", "Préf. P2P", "Préf. orch.", "Msg P2P", "Msg orch."], [
    ["test_1000", "facile", "18", "18", "18", "18", "82 %", "70 %", "474", "80"],
    ["test_1001", "serré", "18", "18", "18", "18", "95 %", "80 %", "526", "82"],
    ["test_1002", "très serré", "15", "16", "17", "18", "85 %", "68 %", "522", "76"],
    ["test_1003", "facile", "18", "18", "18", "18", "81 %", "85 %", "650", "84"],
    ["test_1004", "serré", "16", "panne", "18", "18", "90 %", "panne", "488", "panne"],
    ["test_1005", "très serré", "15", "17", "16", "18", "75 %", "65 %", "564", "70"],
    ["test_1006", "facile", "18", "panne", "18", "18", "73 %", "panne", "512", "panne"],
    ["test_1007", "serré", "17", "panne", "18", "non joué", "90 %", "panne", "494", "panne"],
  ], [1050, 1000, 850, 850, 800, 850, 850, 850, 950, 976], { fin: true }),
    P("« panne » : orchestrateur interrompu par l'erreur réseau corrigée depuis ; « non joué » : campagne arrêtée avant le solveur ; données : `results/campagne/runs.jsonl`, commit `aa313db`. **Reproduire :** `uv sync`, `ollama pull qwen3:8b`, `uv run pytest` (sans modèle) ; démo : `python -m jurys_a2a.ui.server --scenario vitrine --ouvrir` ; campagne : `python -m jurys_a2a.campagne --pilote` puis `--split test`."),
);

// ---------------------------------------------------------------------------------------------------------------
const doc = new Document({
  creator: "Groupe projet métier IR5", title: "Jurys A2A : pair-à-pair ou orchestrateur ?",
  description: "Rapport du projet métier IR5",
  styles: {
    default: { document: { run: { font: "Calibri", size: 22 } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Calibri", size: 34, bold: true, color: BLEU }, paragraph: { spacing: { before: 240, after: 240 }, keepNext: true, outlineLevel: 0 } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Calibri", size: 26, bold: true, color: BLEU }, paragraph: { spacing: { before: 300, after: 120 }, keepNext: true, outlineLevel: 1 } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Calibri", size: 23, bold: true, color: ORANGE }, paragraph: { spacing: { before: 200, after: 80 }, keepNext: true, outlineLevel: 2 } },
    ],
  },
  numbering: { config: [{ reference: "puces", levels: [
    { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } },
  ] }] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1300, left: 1440, right: 1440 } },
      titlePage: true },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
      children: [new TextRun({ text: "Jurys A2A · Projet métier IR5", size: 16, color: "888888" })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: "777777" })] })] }) },
    children: C,
  }],
});
Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(SORTIE, buf); console.log("écrit :", SORTIE); });
