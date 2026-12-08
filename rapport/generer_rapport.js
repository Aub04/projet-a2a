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
const H1 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(t)], pageBreakBefore: true });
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
  new Paragraph({ spacing: { before: 2000 }, children: [] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "Projet métier IR5", size: 28, color: "555555" })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400, after: 120 },
    children: [new TextRun({ text: "Jurys A2A", size: 60, bold: true, color: BLEU })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 },
    children: [new TextRun({ text: "Des agents IA reliés par le protocole A2A : pair-à-pair ou orchestrateur ?", size: 32, color: BLEU })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 },
    children: [new TextRun({ text: "Comparaison expérimentale sur l'organisation des jurys de soutenance d'une école d'ingénieurs", size: 24, italics: true })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1800, after: 120 }, children: [new TextRun({ text: "Rapport de projet", size: 26 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 120 },
    children: [new TextRun({ text: "LE REUN Gaël, FINKELSTEIN Thomas, BEKKALI Mohamed, HERAULT Aubin, CHAABANE Mohamed Mehdi", size: 22 })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: "ESAIP, décembre 2026", size: 22, color: "555555" })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 160 }, children: [new TextRun({ text: "Dépôt du code : github.com/Aub04/projet-a2a", size: 20, color: "555555" })] }),
);

// Sommaire --------------------------------------------------------------------------------------------------------
C.push(new Paragraph({ pageBreakBefore: true, children: [new TextRun({ text: "Sommaire", bold: true, size: 34, color: BLEU })], spacing: { after: 200 } }),
  new TableOfContents("Sommaire", { hyperlink: true, headingStyleRange: "1-2" }));

// 1. Introduction -------------------------------------------------------------------------------------------------
C.push(H1("1. Introduction"),
  P("Les agents fondés sur des modèles de langage savent désormais rédiger, chercher ou planifier seuls. La question suivante est de les faire travailler ensemble. Pour cela, il faut d'abord qu'ils se comprennent : c'est l'objet du protocole A2A (Agent2Agent), publié par Google en avril 2025 puis confié à la Linux Foundation. A2A fixe la façon dont un agent se présente, reçoit un message et répond. Il ne dit rien, en revanche, de la façon dont un groupe d'agents doit s'organiser pour se mettre d'accord."),
  P("Deux organisations reviennent souvent. Dans la première, les agents négocient directement entre eux, sans chef : c'est le pair-à-pair. Dans la seconde, un agent central collecte les informations, construit une proposition et la soumet aux autres : c'est l'orchestrateur. On prête au pair-à-pair de la robustesse et de la discrétion, au prix de beaucoup d'échanges, et à l'orchestrateur de l'efficacité, au prix d'un point central par lequel tout passe. Ces idées sont rarement vérifiées sur un même problème, avec les mêmes agents."),
  P("Notre projet consistait à faire cette vérification. Nous avons construit deux versions d'un même système multi-agents, l'une en pair-à-pair et l'autre avec un orchestrateur, sur un problème concret : organiser les jurys de soutenance d'une école d'ingénieurs. Chaque enseignant est représenté par son propre agent, un vrai serveur A2A qui raisonne avec un modèle de langage local. Les deux versions ont été mesurées sur les mêmes scénarios et comparées à deux références sans IA, dont un solveur exact qui calcule le meilleur planning possible."),
  P("Nous avons posé quatre questions : combien de soutenances chaque organisation parvient à placer, si elle respecte les préférences des enseignants, ce qu'elle coûte en messages et en décisions du modèle, et qui finit par connaître les informations privées des autres."),
  P("Ce rapport présente d'abord le cahier des charges et la façon dont il a évolué (partie 2), puis le protocole A2A tel que nous l'avons utilisé (partie 3). Il décrit ensuite le problème (partie 4), le système et ses deux architectures (partie 5) et la démonstration (partie 6). Les parties 7 à 9 retracent la mise au point, présentent les mesures et les analysent. Les limites, une ouverture et la conclusion terminent le document."));

// 2. Cahier des charges -------------------------------------------------------------------------------------------
C.push(H1("2. Le cahier des charges et son évolution"),
  H2("2.1 Ce que prévoyait la spécification"),
  P("La spécification initiale proposait un cas tiré de notre quotidien d'alternants : chaque membre du groupe aurait un agent qui le représente, connaît ses compétences, ses disponibilités selon le rythme d'alternance et ses limites, et les agents se répartiraient les tâches du projet et caleraient les réunions. Des imprévus (un membre absent, une tâche urgente, une échéance avancée) testeraient leur capacité à s'adapter. Pour l'évaluation, une cinquantaine d'équipes fictives devaient compléter notre propre groupe."),
  P("La spécification fixait aussi le cadre technique, que nous avons respecté : Python, SDK officiel A2A, un serveur A2A par agent avec sa carte, le même modèle open source exécuté en local avec Ollama pour les deux architectures, des messages JSON vérifiables automatiquement, un nombre de tours de négociation limité et une interface web pour suivre les échanges en direct. Elle prévoyait enfin un algorithme sans IA comme point de comparaison, et une hypothèse de départ : l'orchestrateur serait plus rapide et plus économe en messages, le pair-à-pair respecterait mieux les préférences."),
  H2("2.2 Une première version, puis un changement de contexte"),
  P("Une première version a été réalisée du 17 au 20 novembre sur le thème prévu, la répartition des tâches de notre groupe (étiquette git `v1`). Elle a validé plusieurs choix repris ensuite : le SDK `a2a-sdk` 1.3.0, le principe selon lequel le code vérifie les règles pendant que le modèle choisit, un générateur de scénarios et une référence sans IA. Elle a aussi montré ses limites. Sur un ordinateur sans carte graphique, un appel au modèle prenait 11 secondes et une exécution pair-à-pair 31 minutes. L'orchestrateur retirait 5 tâches sur 15 faute de savoir faire tenir les heures de travail. Surtout, les profils des membres n'avaient pas pu être remplis à temps, ce qui retirait son sens à la mesure de satisfaction prévue."),
  P("Le 6 décembre, nous avons donc changé de contexte pour un problème du même type mais plus parlant : l'organisation des jurys de soutenance. Il garde tout ce que demandait la spécification (des agents qui représentent des personnes, des contraintes dures, des préférences privées, des imprévus) et ajoute une vraie difficulté de coordination, puisque trois personnes et une salle doivent être libres en même temps. C'est aussi un exercice que le jury qui nous évalue connaît bien."),
  ...tableau("Ce qui a changé par rapport à la spécification, et pourquoi", ["Prévu", "Réalisé", "Raison"], [
    ["Répartition des tâches de notre groupe", "Jurys de soutenance d'une école fictive", "profils réels impossibles à réunir à temps ; problème plus riche"],
    ["Une cinquantaine d'équipes générées", "21 scénarios figés, 8 joués", "campagne de nuit interrompue faute de mémoire (partie 8)"],
    ["Note de satisfaction de 1 à 5", "Part des préférences respectées, calculée", "pas de profils réels ; une mesure objective et reproductible"],
    ["Algorithme simple sans IA", "Glouton et solveur exact (OR-Tools)", "le solveur donne l'optimum, donc une échelle"],
    ["Interface de suivi en direct", "Page de démonstration et page des enseignants", "une seule page lisible pour un public qui découvre le sujet"],
  ], [2700, 2900, 3426], { gauche: true, fin: true }),
);

// 3. A2A ----------------------------------------------------------------------------------------------------------
C.push(H1("3. Le protocole A2A"),
  H2("3.1 À quoi sert A2A"),
  P("A2A est un standard ouvert pour que des agents écrits par des équipes différentes, avec des outils différents, puissent se découvrir, se parler et se confier du travail. Il a été lancé par Google en avril 2025 et confié à la Linux Foundation en juin 2025. Des SDK officiels existent en Python, JavaScript, Java, Go et .NET ; nous avons utilisé le SDK Python `a2a-sdk` 1.3.0, qui suit la version 1.0 de la spécification."),
  P("Deux idées structurent le protocole. La première est l'opacité : un agent annonce ce qu'il sait faire, jamais comment il le fait. Son modèle, ses outils et sa mémoire restent chez lui. C'est exactement ce dont nous avions besoin, puisque le profil et les notes privées d'un enseignant ne doivent pas quitter son agent. La seconde est la complémentarité avec MCP (Model Context Protocol), plus connu : MCP relie un agent à ses outils et à ses données, A2A relie des agents entre eux, d'égal à égal. Nos agents n'utilisent que A2A."),
  H2("3.2 Découvrir : la carte d'agent"),
  P("Chaque agent A2A publie une carte, toujours à la même adresse : `/.well-known/agent-card.json`. Elle indique qui il est (nom, description), ce qu'il sait faire (ses compétences, appelées *skills*), les formats qu'il accepte et surtout comment lui parler : son adresse, le protocole de transport et la version. Le client du SDK ne connaît que l'adresse de base d'un agent ; il lit sa carte avant le premier envoi, puis choisit le transport qu'elle annonce. Voici la carte publiée par l'agent de Mme Ndiaye pendant la démonstration, capturée sur le réseau (deux champs abrégés) :"),
  ...code([
    "GET http://127.0.0.1:9405/.well-known/agent-card.json",
    "{\"name\": \"Mme Ndiaye\",",
    " \"description\": \"Agent de Mme Ndiaye, enseignant(e).\",",
    " \"version\": \"2.0.0\",",
    " \"supportedInterfaces\": [{\"url\": \"http://127.0.0.1:9405\",",
    "                          \"protocolBinding\": \"JSONRPC\", \"protocolVersion\": \"1.0\"}],",
    " \"capabilities\": {\"streaming\": false, \"pushNotifications\": false},",
    " \"defaultInputModes\": [\"application/json\"],",
    " \"skills\": [{\"id\": \"planifier_jurys\", \"name\": \"Planification des jurys\", ...}]}",
  ]),
  P("La carte peut aussi déclarer un mode d'authentification (`securitySchemes`). Tout tournant sur une seule machine, nous ne l'avons pas utilisé ; c'est l'une des limites de l'étude."),
  H2("3.3 Échanger : messages et parts"),
  P("Un échange A2A est une requête JSON-RPC 2.0 envoyée en HTTP POST. La méthode `SendMessage` transporte un message, et un identifiant relie la réponse à la question. Un message est composé de parts, qui portent chacune du texte, un fichier ou des données. Nous envoyons une seule part de données JSON, avec notre propre enveloppe de quatre champs : `type` (ce que l'agent doit faire), `de`, `a` et `contenu`. Ci-dessous, un échange réel : Mme Martin, tutrice de la soutenance E01, demande à Mme Ndiaye si elle veut être jurée."),
  ...code([
    "POST http://127.0.0.1:9405/",
    "{\"jsonrpc\": \"2.0\", \"id\": \"4dc562aa-...\", \"method\": \"SendMessage\",",
    " \"params\": {\"message\": {\"role\": \"ROLE_USER\", \"messageId\": \"ab9088a0-...\",",
    "   \"parts\": [{\"data\": {\"type\": \"appel_candidatures\", \"de\": \"martin\", \"a\": \"ndiaye\",",
    "                       \"contenu\": {\"soutenance\": \"E01\", ...}}}]}}}",
    "",
    "réponse :",
    "{\"jsonrpc\": \"2.0\", \"id\": \"4dc562aa-...\",",
    " \"result\": {\"message\": {\"role\": \"ROLE_AGENT\",",
    "   \"parts\": [{\"data\": {\"type\": \"candidature\", \"de\": \"ndiaye\", \"a\": \"martin\",",
    "     \"contenu\": {\"soutenance\": \"E01\", \"creneaux\": [\"mer-14\", \"mar-10\", \"mar-11\"],",
    "                 \"motif\": \"Préférence pour les sujets de data et éviter le lundi matin.\"}}}]}}}",
  ]),
  P("La réponse revient dans la même requête HTTP. Son motif a été rédigé par le modèle de Mme Ndiaye à partir de ses préférences. Notre code ne manipule que des dictionnaires Python : le SDK s'occupe de la sérialisation et du transport."),
  H2("3.4 Suivre : messages courts et tâches longues"),
  P("A2A prévoit deux manières de répondre. Pour un échange court, l'agent répond directement par un message. Pour un travail long, comme rédiger un rapport ou attendre la validation d'un humain, il crée une tâche, qui a un identifiant et un état : reçue (`submitted`), en cours (`working`), en attente d'une précision du client (`input-required`), puis terminée (`completed`), en échec ou annulée. Le client peut relire la tâche, l'annuler, suivre ses mises à jour en direct par *streaming* (Server-Sent Events) ou se faire rappeler par une notification *push* sur une adresse qu'il fournit."),
  P("Nos décisions durent quelques secondes. Nous n'avons donc utilisé ni les tâches, ni le streaming, ni les notifications : chaque agent répond directement par un message. Ce choix simplifie le code et garde les deux architectures comparables, puisqu'elles reposent exactement sur le même mécanisme."),
  H2("3.5 Ce que le protocole apporte à notre projet"),
  P("Le premier apport est l'interopérabilité. N'importe quel agent A2A, écrit dans un autre langage ou avec un autre modèle, pourrait remplacer l'un de nos enseignants : il lui suffirait de publier une carte et de comprendre nos types de messages. Le second est la confidentialité par construction. Un agent n'envoie que ce que la négociation demande ; c'est ce qui nous a permis de mesurer précisément qui apprend quoi. Le troisième est le découplage. Un agent n'est qu'une adresse : il pourrait tourner sur une autre machine, être relancé ou remplacé sans que les autres le sachent. Les deux architectures utilisent exactement les mêmes agents enseignants, et passer à l'orchestrateur n'a demandé qu'un serveur de plus."),
  P("A2A laisse en revanche plusieurs questions à l'application. Il transporte les messages mais ne dit pas qui décide ni comment s'organiser, et c'est précisément la question de notre projet. Le vocabulaire métier (candidature, avis, objection) est à définir. La sécurité est prévue par la carte mais doit être mise en place. Enfin, chaque échange est une requête HTTP : plus il y a d'agents et de messages, plus le coût réseau compte."),
  H2("3.6 Le trajet d'un message dans notre code"),
  P("La figure 1 suit un message de bout en bout. L'agent de la tutrice confie son message au client du SDK, qui l'envoie en HTTP au serveur A2A de sa collègue (une application Starlette lancée par uvicorn, sur son propre port). Ce serveur passe le message à l'agent, qui le traite selon son type : il répond avec son code, ou bien le code calcule les options possibles et le modèle choisit parmi elles. La réponse revient aussitôt. Au passage, chaque requête et chaque réponse est inscrite dans un journal horodaté, le bus, qui alimente à la fois le fichier de trace, la page de démonstration en direct et le calcul des mesures."),
  ...figure("trajet.png", "Le trajet d'un message A2A, de l'agent de la tutrice à celui d'une collègue, et son enregistrement dans le journal."),
  P("Les agents ne s'appellent jamais directement en Python : tout passe par HTTP et JSON-RPC, comme s'ils tournaient sur des machines différentes. Pour les tests, le même code tourne avec un transport en mémoire qui fabrique exactement les mêmes objets A2A, ce qui permet de vérifier les deux architectures en moins de deux minutes, sans réseau ni modèle."),
);

// 4. Problème -----------------------------------------------------------------------------------------------------
C.push(H1("4. Le problème : organiser des jurys de soutenance"),
  H2("4.1 Les règles"),
  P("Notre école fictive organise ses soutenances sur trois jours, du lundi au mercredi, avec six créneaux d'une heure par jour (9 h, 10 h, 11 h, 14 h, 15 h et 16 h) et trois salles. Huit enseignants y participent, chacun représenté par son propre agent. Une session de mesure compte 18 soutenances."),
  P("Pour qu'une soutenance soit placée, quatre éléments doivent être réunis au même créneau. Il faut un premier juré expert du sujet (niveau 4 ou 5 sur 5 dans le domaine), un second juré, le tuteur de l'étudiant, qui assiste mais ne juge pas, et une salle libre. Chaque enseignant a en outre un nombre maximal de jurys sur la semaine et ses indisponibilités. Ce sont des règles dures : un planning qui en viole une seule est refusé."),
  P("La difficulté vient de l'alignement de trois agendas, alors que certains experts sont rares et ont déjà beaucoup de jurys. Lorsqu'un domaine ne compte que deux experts et que l'un est absent ce jour-là, tout repose sur le second, qui a peut-être déjà atteint son maximum."),
  H2("4.2 Les préférences privées"),
  P("Chaque enseignant a aussi des préférences, qu'il ne confie qu'à son propre agent : « plutôt le matin », « pas le mercredi après-midi », « deux jurys par jour au plus », « enchaîner mes jurys sur une même journée », « j'aime juger les sujets d'IA ». Le planning devrait les respecter autant que possible, sans qu'elles soient obligatoires."),
  P("Dans la démonstration, trois enseignants ont en plus confié à leur agent une information absente de l'agenda de l'école. Mme Martin ne peut pas juger Inès Dubois, qu'elle connaît depuis l'enfance. Mme Durand ne serait pas impartiale avec Léo Fournier, après un différend l'an dernier. M. Leroy part à 16 h le lundi pour aller chercher son fils à la crèche. Ces notes sont écrites en langage libre ; seul l'agent concerné les lit, avec son modèle. Ni l'orchestrateur ni le solveur ne les voient."),
  H2("4.3 Les imprévus"),
  P("Pendant chaque session, trois imprévus surviennent dans le même ordre pour toutes les méthodes : un enseignant tombe malade pour une journée, une salle ferme pour une journée, puis une soutenance est ajoutée au dernier moment. Après chacun, le planning doit redevenir valide."),
  ...figure("enseignants.png", "La page « Les enseignants » de la démonstration : expertises, maximum de jurys, grille de la semaine, préférences et note confiée au seul agent.", 13.5),
);

// 5. Système ------------------------------------------------------------------------------------------------------
C.push(H1("5. Le système et ses deux architectures"),
  H2("5.1 Les agents"),
  P("Le système compte trois sortes d'agents, tous serveurs A2A. L'agent enseignant, un par enseignant, connaît le profil privé de son enseignant ; il se porte candidat, choisit un jury quand il est tuteur, accepte ou objecte. C'est la même classe, avec les mêmes consignes, dans les deux architectures. Le service des salles tient le registre des réservations ; il n'utilise pas de modèle. L'orchestrateur, présent seulement dans la seconde architecture, collecte, planifie et arbitre."),
  ...figure("architectures.png", "Qui parle à qui. En pair-à-pair, chaque tuteur interroge ses collègues ; avec l'orchestrateur, tout passe par le responsable des soutenances."),
  H2("5.2 Pair-à-pair : le protocole Contract Net"),
  P("Sans chef, c'est l'agent du tuteur qui organise la soutenance de son étudiant, selon le Contract Net Protocol, un protocole classique des systèmes multi-agents décrit par R. G. Smith en 1980. Le tuteur demande au service des salles les créneaux où une salle est libre, puis lance un appel à candidatures à ses sept collègues en parallèle. Chacun répond avec son modèle : les créneaux qui l'arrangent et un motif, ou un refus. Le tuteur calcule les binômes possibles (un créneau commun, au moins un expert), fait choisir le meilleur par son modèle, réserve la salle et envoie les attributions. Chaque juré revérifie son agenda et accepte, ou refuse s'il a été pris entre-temps par un autre tuteur. En cas d'échec, le tuteur essaie l'option suivante, puis relance un tour ; après trois tours, le cas est signalé à un humain."),
  ...figure("sequence_p2p.png", "Pair-à-pair : la négociation d'une soutenance par la tutrice. Les étiquettes IA marquent les décisions prises par un modèle. En cas de refus, la tutrice essaie l'option suivante ; après trois tours, le cas est signalé à un humain."),
  P("Tous les tuteurs négocient en même temps. Les conflits sont donc réels : deux tuteurs peuvent viser le même collègue au même créneau. En contrepartie, chaque appel dévoile les créneaux libres du tuteur à ses sept collègues."),
  H2("5.3 Orchestrateur : collecte, planification, concertation"),
  P("L'orchestrateur demande d'abord à chaque enseignant ses disponibilités, ses expertises et ses préférences, et au service des salles leur état. Il construit ensuite le planning par lots de quatre soutenances, en commençant par les plus contraintes, c'est-à-dire celles qui ont le moins d'options possibles ; pour chacune, son modèle choisit parmi des options calculées par le code. Il envoie ensuite à chaque enseignant la part qui le concerne. Chacun la relit avec son modèle et peut objecter en citant son profil. L'orchestrateur replanifie les cas contestés, trois tours au plus, puis tranche, réserve toutes les salles en un seul message et diffuse le planning final."),
  ...figure("sequence_orch.png", "Orchestrateur : collecte, planification par lots, relecture par les enseignants et décision. Après trois tours, l'orchestrateur tranche ; grâce à sa vue d'ensemble, il peut déplacer une soutenance déjà placée pour en caser une autre."),
  P("Sa vue d'ensemble lui donne une capacité que le pair-à-pair n'a pas : la réparation. Quand une soutenance est bloquée, il peut en déplacer une autre déjà placée pour libérer un juré. Nous comptons à part les soutenances placées de cette façon, pour que l'effet soit visible dans les mesures."),
  H2("5.4 Les garde-fous : le code vérifie, le modèle choisit"),
  P("Un modèle de huit milliards de paramètres se trompe parfois de format ou propose l'impossible. Nous avons donc séparé les rôles (figure 6). Le code calcule les options possibles : agendas, expertise, maximum de jurys, salle libre. Le modèle choisit parmi elles, et le schéma JSON imposé à sa réponse ne liste que les identifiants autorisés, si bien qu'il ne peut pas inventer un créneau. Une réponse invalide lui est renvoyée avec le message d'erreur, deux fois au plus ; ensuite, le code applique une réponse par défaut, comptée comme repli. Enfin, un validateur indépendant revérifie le planning complet à chaque changement."),
  ...figure("garde_fous.png", "Les garde-fous autour de chaque décision du modèle."),
  P("Le modèle garde le vrai travail de décision : quel créneau proposer, quel binôme retenir, faut-il objecter, et comment le justifier au regard du profil de l'enseignant. La cohérence d'ensemble, elle, n'est pas garantie par ces garde-fous : deux tuteurs qui veulent le même enseignant au même moment, c'est le travail de la coordination, donc ce que nous comparons. Il n'y a pas d'appel au modèle quand il n'y a pas de choix à faire (aucune option, une seule, ou une attribution encore faisable à accepter)."),
  H2("5.5 Le modèle de langage"),
  P("Tous les agents utilisent le même modèle, `qwen3:8b`, servi en local par Ollama 0.21 sur la carte graphique du PC de démonstration (RTX 5070 Laptop, 8 Go, avec 32 Go de mémoire vive). Le local garde les préférences sur la machine, rend gratuites des centaines d'exécutions et permet de fixer la température (0,2) et la graine, donc de reproduire les résultats. Chaque décision part en une requête `/api/chat` avec le schéma JSON de la décision dans le champ `format` ; quatre requêtes au plus sont envoyées en même temps, puisqu'il n'y a qu'une carte graphique."),
  P("Plutôt que de choisir le modèle sur sa réputation, nous avons écrit un test de 17 décisions typiques de nos agents (se porter candidat, choisir un binôme, relire un planning, planifier, remplacer un juré, échanger un créneau), chacune avec une bonne réponse vérifiable par le code."),
  ...figure("modele.png", "Part de bonnes décisions selon le modèle et le mode (17 décisions, chacune posée deux fois en mode rapide)."),
  ...tableau("Le test du modèle sur le PC de démonstration", ["", "qwen3:8b rapide", "qwen3:8b avec réflexion", "llama3.1:8b rapide"], [
    ["Réponses au bon format JSON", "100 %", "100 %", "100 %"],
    ["Bonnes décisions", "64,7 %", "82,4 %", "55,9 %"],
    ["Temps médian par décision", "3,85 s", "11,09 s", "5,04 s"],
    ["8 décisions lancées en même temps", "16,2 s", "non mesuré", "23,4 s"],
  ], [3026, 2000, 2000, 2000]),
  P("Nous avons retenu `qwen3:8b`. La réflexion (le modèle raisonne avant de répondre) améliore nettement les décisions mais triple leur durée. Nous l'avons d'abord activée pour construire et pour relire un planning ; dès le premier essai réel, la planification avec réflexion a dépassé deux fois son plafond de 5 000 tokens sans conclure. Elle ne sert donc qu'à la relecture d'un planning, plafonnée à 2 500 tokens, avec la même règle dans les deux architectures. Les modèles plus récents (Qwen3.5, Gemma 4) n'ont pas pu être essayés : ils demandaient une mise à jour d'Ollama de 2 Go et notre connexion ne dépassait pas 0,1 Mo/s."),
  H2("5.6 Une comparaison équitable"),
  P("Pour que l'écart entre les deux architectures ne vienne que de leur organisation, tout le reste est identique : le même modèle, la même température et les mêmes graines ; les mêmes scénarios et les mêmes imprévus au même moment ; la même classe d'agent enseignant avec les mêmes consignes ; la même règle de réflexion pour un même type de décision ; et les mêmes mesures, calculées par le même code. Deux références sans IA complètent la comparaison : un algorithme glouton, qui place les soutenances une par une, et un solveur exact (OR-Tools CP-SAT), qui donne l'optimum."),
  H2("5.7 Organisation du code"),
  ...tableau("Les principaux modules (Python 3.12)", ["Module", "Rôle"], [
    ["`domain/`", "modèle de données, règles dures, validateur, mesures, générateur de scénarios, glouton et solveur exact"],
    ["`a2a_layer.py`", "serveurs A2A (un par agent), cartes d'agent, transports HTTP et mémoire"],
    ["`agents.py`", "agent enseignant (commun aux deux architectures), service des salles, orchestrateur"],
    ["`prompts.py`", "consignes données au modèle, schémas JSON, réponses par défaut"],
    ["`llm.py`", "client Ollama : réflexion plafonnée, relances, repli ; faux modèle pour les tests"],
    ["`bus.py`", "journal horodaté de chaque message et de chaque appel au modèle"],
    ["`runner.py`, `campagne.py`", "une exécution complète, puis une campagne de mesures avec reprise"],
    ["`demande.py`, `ui/`", "la démonstration : lecture de la demande, négociation en direct, pages web"],
  ], [2700, 6326], { gauche: true }),
);

// 6. Démonstration ------------------------------------------------------------------------------------------------
C.push(H1("6. La démonstration"),
  H2("6.1 Une seule page"),
  P("Nous avions d'abord construit une interface d'analyse complète, à cinq onglets. Elle s'est révélée trop chargée pour un public qui découvre le sujet, et nous l'avons remplacée le 7 décembre par une seule page : on tape la soutenance à organiser, en français, et les agents la négocient en direct dans les deux architectures en même temps."),
  ...figure("accueil.png", "L'accueil de la démonstration : une phrase à taper, quatre exemples, le choix de l'architecture et du modèle (vrai ou faux).", 12),
  P("La démonstration se déroule en quatre temps (figure 9). Le modèle lit d'abord la phrase et en extrait l'étudiant, le sujet, le jour et le tuteur. La semaine compte déjà neuf soutenances, placées au lancement par les agents eux-mêmes, avec les règles du code et sans le modèle. La soutenance tapée arrive ensuite comme un imprévu, « une soutenance s'ajoute », et c'est elle, et elle seule, que les agents négocient avec le vrai modèle. Pendant ce temps, le solveur exact calcule ce qu'il aurait fait avec le seul agenda officiel."),
  ...figure("demo.png", "Le déroulé d'une demande dans la démonstration."),
  H2("6.2 Ce que l'on voit à l'écran"),
  P("Chaque architecture a sa colonne. Un schéma montre chaque message A2A en direct, d'un agent à l'autre : trait plein quand le modèle a décidé, trait fin quand c'est une règle du code, et un agent qui clignote attend la réponse de son modèle. À côté, le fil des messages les traduit en phrases, numérotées : leur nombre est exactement la mesure « messages ». En bas, un tableau de bord compare les deux architectures (durée, messages, décisions du modèle, informations privées partagées, préférences respectées, soutenances déplacées) ; chaque chiffre a un lien vers sa définition et le fichier du code qui le calcule. Une case indique, le cas échéant, ce que le solveur sans IA aurait fait de travers."),
  ...figure("demo_yanis.png", "La page à la fin du cas difficile (« Yanis Morel, cybersécurité, lundi », vrai modèle, 7 décembre) : à gauche le pair-à-pair, sans solution ; à droite l'orchestrateur, qui place Yanis lundi à 15 h."),
  P("Une fenêtre « Comment ça marche » résume les deux architectures pour le public, et une page « Les enseignants » présente chaque enseignant tel que l'école le connaît, avec la note qu'il a confiée à son seul agent (figure 2). Deux boutons servent de plan de secours : « Arrêter » annule une négociation en cours, et « LLM faux » fait répondre le code à la place du modèle, avec les mêmes agents et les mêmes messages A2A. Enfin, chaque démonstration laisse sa trace complète dans `runs/` : chaque message A2A et chaque appel au modèle, avec sa question, sa réflexion et sa réponse."),
  ...figure("comment.png", "La fenêtre « Comment ça marche », ouverte depuis la page de démonstration.", 13),
  H2("6.3 Les trois demandes de base"),
  P("La démonstration propose trois exemples sur la semaine « vitrine ». Chacun cache une information que seul un agent connaît, et le solveur exact, qui ne voit que l'agenda officiel, choisit chaque fois un jury impossible en réalité."),
  ...tableau("Les trois demandes de base et ce que seul un agent sait", ["Demande", "Ce que seul un agent sait", "Ce que fait le solveur sans IA"], [
    ["Inès Dubois, cybersécurité, mardi", "Mme Martin la connaît depuis l'enfance (conflit d'intérêts)", "met Mme Martin dans le jury"],
    ["Léo Fournier, IA, lundi", "Mme Durand ne serait pas impartiale (différend l'an dernier)", "met Mme Durand dans le jury"],
    ["Yanis Morel, cybersécurité, lundi", "M. Leroy part à 16 h le lundi (crèche)", "place Yanis lundi 16 h avec M. Leroy"],
  ], [2500, 3600, 2926], { gauche: true }),
  P("Les agents, eux, lisent la note avec leur modèle et écartent l'enseignant concerné, sans dévoiler la raison. Lors de nos essais du 8 décembre, après l'ajout des notes, les agents les ont respectées sur les quatre exemples de la page. Le constat vaut pour les deux architectures, puisque ce sont les mêmes agents enseignants qui lisent les notes."),
  H2("6.4 Le cas difficile"),
  P("La demande « Yanis Morel, cybersécurité, lundi » est la plus intéressante. Le lundi, M. Benali, expert en cybersécurité, est absent, et M. Lambert, l'autre expert, a déjà atteint son maximum de trois jurys. Le pair-à-pair cherche pendant trois tours, puis signale le cas à un humain : aucun agent ne voit la semaine entière, donc personne ne peut libérer M. Lambert. L'orchestrateur, lui, retire M. Lambert du jury d'une autre soutenance, puis place Yanis lundi à 15 h avec M. Lambert et Mme Durand."),
  ...tableau("Le cas difficile avec le vrai modèle (deux essais le 7 décembre, PC branché, avant l'ajout des notes privées)", ["Mesure", "Pair-à-pair", "Orchestrateur", "Solveur sans IA"], [
    ["Soutenance organisée", "non", "lundi 15 h", "lundi 16 h, avec M. Leroy"],
    ["Durée de la négociation", "84 à 92 s", "102 à 107 s", "moins d'une seconde"],
    ["Messages A2A", "48", "34", "0"],
    ["Décisions du modèle", "15", "9", "0"],
    ["Informations privées partagées", "156", "0", "0"],
    ["Autres soutenances modifiées", "0", "1", "0"],
  ], [3026, 1900, 1900, 2200], { gras: ["0,2", "2,2", "3,2", "4,2"] }),
  P("L'orchestrateur ne partage ici aucune information privée parce qu'il avait déjà reçu tous les agendas en préparant la semaine. La note de M. Leroy, ajoutée ensuite, ne change pas ce résultat puisque l'orchestrateur place Yanis à 15 h. Le solveur, lui, choisit lundi 16 h avec M. Leroy, qui sera parti chercher son fils."),
  P("La page propose aussi une variante de ce cas, « échanges entre collègues », réservée au pair-à-pair. En dernier recours, un expert qui a atteint son maximum demande directement à ses collègues de le remplacer dans l'un de ses jurys ; le code vérifie que c'est possible, le modèle du collègue décide et le tuteur de ce jury valide. Avec cette option, le pair-à-pair a trouvé un jury lundi à 14 h (87 s, 52 messages). Elle sort du cadre de la comparaison, puisque l'orchestrateur n'en a pas besoin, et nous ne l'avons pas mesurée sur la campagne."),
);

// 7. Mise au point ------------------------------------------------------------------------------------------------
C.push(H1("7. Mise au point : ce que les essais nous ont appris"),
  P("Chaque essai laisse une trace complète, ce qui permet de comprendre après coup pourquoi un agent a fait un choix. Les corrections ci-dessous sont toutes datées et justifiées dans `docs/DECISIONS.md`. Sauf mention contraire, elles s'appliquent aux deux architectures."),
  H3("Les ressources rares"),
  P("Lors d'un premier essai, une experte rare épuisait ses trois jurys comme seconde jurée dans d'autres domaines, et une soutenance de son domaine se retrouvait sans expert. Le classement des options ne favorise plus les jurys à deux experts, puisqu'un seul suffit, et la consigne de candidature rappelle la capacité restante. Les options proposées à l'orchestrateur ont été diversifiées pour éviter qu'elles utilisent toutes les mêmes jurés."),
  H3("La planification centrale"),
  P("En planifiant douze soutenances d'un coup, le modèle de l'orchestrateur choisissait des options qui se gênaient (six conflits sur douze), et une objection pouvait retirer une soutenance même sans autre solution. L'orchestrateur planifie désormais par lots de quatre, des plus contraintes aux moins contraintes, maintient le jury d'origine quand une objection n'a pas d'alternative et peut réparer en déplaçant une soutenance. Ces trois changements reposent sur sa vue d'ensemble et ne concernent que lui ; les réparations sont comptées à part."),
  H3("La réflexion du modèle"),
  P("La planification avec réflexion dépassait son plafond sans conclure (118 s et 93 s par passe) : elle est passée en mode rapide. Nous avons aussi constaté qu'Ollama ne compte pas les tokens de réflexion quand un format est imposé ; nous les estimons à partir de la longueur du texte, et la durée mesurée reste l'indicateur de coût le plus fiable."),
  H3("Le transport"),
  P("Pendant la campagne, quelques messages ont échoué sous Windows parce qu'une connexion HTTP réutilisée avait été fermée par le serveur pendant une longue décision du modèle. Le transport ouvre désormais une connexion neuve par message, ce qui coûte moins d'une milliseconde en local, et la campagne refait automatiquement une exécution tombée en panne."),
  H3("La relecture après un imprévu"),
  P("Après un imprévu, l'orchestrateur faisait relire toute la semaine à chaque enseignant, si bien qu'une enseignante pouvait objecter sur un vieux jury du lundi pour une demande du mardi. Il n'envoie plus que les journées qui changent. Cette correction est postérieure à la campagne : elle n'est pas prise en compte dans les mesures de la partie 8."),
  H3("La confidentialité"),
  P("Compter les informations révélées ne suffisait pas : une information envoyée à sept collègues n'a pas le même poids qu'une information envoyée à un seul agent. Nous comptons donc aussi les copies, une par destinataire."),
);

// 8. Résultats ----------------------------------------------------------------------------------------------------
C.push(H1("8. Campagne de mesures et résultats"),
  H2("8.1 Le protocole de mesure"),
  P("Les scénarios de mesure ont été générés une fois pour toutes puis figés : leur empreinte SHA-256 est vérifiée par les tests. Le générateur part d'une solution complète cachée, si bien qu'un planning complet existe toujours avant les imprévus. Vingt et un scénarios de test étaient prévus, sept par niveau de difficulté (facile, serré, très serré), chacun avec 8 enseignants, 18 soutenances et 3 imprévus. Six autres scénarios ont servi à la mise au point, pour ne jamais régler le système sur ceux de l'évaluation."),
  P("La campagne a tourné la nuit du 6 au 7 décembre avec le vrai modèle. Le système l'a arrêtée au huitième scénario, faute de mémoire, après 31 exécutions. Trois exécutions de l'orchestrateur ont échoué sur l'erreur réseau décrite plus haut, et le solveur n'a pas eu le temps de traiter le dernier scénario. Le groupe a décidé de ne pas relancer la campagne et de le dire tel quel. Pour comparer à armes égales, toutes les moyennes ci-dessous portent sur les cinq scénarios joués par les quatre méthodes : deux faciles, un serré et deux très serrés. Chaque scénario n'a été joué qu'une fois ; ce sont des tendances, pas des écarts fins."),
  H2("8.2 Vue d'ensemble"),
  ...tableau("Moyennes par session sur les 5 scénarios complets (planification initiale, puis imprévus)", ["Mesure", "Pair-à-pair", "Orchestrateur", "Glouton", "Solveur exact"], [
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
  P("En couleur, la meilleure des deux architectures sur chaque ligne. Aucune règle dure n'a été violée sur les 31 exécutions, et aucune réponse du modèle n'a dû être remplacée par le code."),
  H2("8.3 Soutenances placées"),
  ...figure("placement.png", "Soutenances placées sur 18, par scénario et par méthode."),
  P("Sur les scénarios faciles et serrés, toutes les méthodes placent les 18 soutenances. La différence se fait sur les deux scénarios très serrés : 30 sur 36 pour le pair-à-pair, 33 sur 36 pour l'orchestrateur, dont quatre placées grâce à la réparation. L'algorithme glouton, sans IA, fait aussi bien que l'orchestrateur sur l'ensemble (87 sur 90), et seul le solveur place tout."),
  H2("8.4 Préférences respectées"),
  ...figure("preferences.png", "Part des préférences mesurables respectées, par scénario et par méthode."),
  P("Pour chaque enseignant, nous calculons la part de ses préférences mesurables qui sont respectées, puis la moyenne sur les enseignants. Le pair-à-pair fait mieux que l'orchestrateur sur quatre scénarios sur cinq (84 % contre 74 % en moyenne). Le glouton fait 68 % et le solveur 96 %, ce qui laisse de la marge aux deux architectures."),
  H2("8.5 Coût de la coordination"),
  ...figure("cout.png", "Coût moyen d'une session : messages A2A, décisions du modèle et tokens traités."),
  P("Le pair-à-pair échange sept fois plus de messages que l'orchestrateur (547 contre 78) et prend cinq fois plus de décisions du modèle (155 contre 30). En volume de texte traité par le modèle, l'écart n'est que du simple au double, parce que les décisions de l'orchestrateur sont plus longues. Le temps de planification est pourtant le même, un peu plus de six minutes : le pair-à-pair prend beaucoup de petites décisions en parallèle, l'orchestrateur peu de décisions longues, l'une après l'autre."),
  H2("8.6 Informations privées"),
  ...figure("confidentialite.png", "Informations privées transmises à d'autres agents, en moyenne par session."),
  P("Nous comptons chaque créneau libre ou préférence qu'un agent envoie à un autre, une fois par destinataire. En pair-à-pair, chaque appel à candidatures dévoile les créneaux libres du tuteur à ses sept collègues : plus de deux mille copies par session, dix-sept fois plus qu'avec l'orchestrateur. Aucune préférence ne sort, en revanche. Avec l'orchestrateur, les agendas ne vont qu'à lui, mais il apprend aussi les préférences de chacun, treize par session. Le nombre de créneaux distincts dévoilés est d'ailleurs le même dans les deux cas, autour de cent : le pair-à-pair les éparpille, l'orchestrateur les concentre."),
  H2("8.7 Réaction aux imprévus"),
  ...figure("imprevus.png", "Temps moyen pour se remettre d'un imprévu, selon son type."),
  P("Les deux architectures, comme les deux références, rendent un planning valide après chacun des quinze imprévus, avec une part de l'optimum proche (94 % pour le pair-à-pair, 96 % pour l'orchestrateur). Elles s'en remettent avec une trentaine de messages. L'orchestrateur est en revanche bien plus lent, surtout quand un enseignant tombe malade : il replanifie toute la partie touchée puis la fait relire avec réflexion. La correction de la relecture (partie 7), arrivée après la campagne, devrait réduire ce temps ; nous n'avons pas pu le mesurer."),
);

// 9. Analyse ------------------------------------------------------------------------------------------------------
C.push(H1("9. Analyse"),
  H2("9.1 Réponses aux quatre questions"),
  P("**Combien de soutenances sont placées ?** L'orchestrateur place un peu plus que le pair-à-pair (97 % contre 93 %), grâce à sa vue d'ensemble, qui lui permet de réparer. Le cas de Yanis dans la démonstration l'illustre : quand le seul expert disponible a atteint son maximum, aucun agent du pair-à-pair ne peut le libérer, alors que l'orchestrateur déplace une autre soutenance. Mais restons modestes : sur le placement pur, un algorithme glouton fait aussi bien, et seul le solveur place tout."),
  P("**Les préférences sont-elles respectées ?** Mieux en pair-à-pair (84 % contre 74 %). L'explication la plus probable est que chaque enseignant y propose lui-même les créneaux qui l'arrangent, alors que l'orchestrateur, qui connaît pourtant les préférences, arbitre pour tout le monde à la fois. Notre hypothèse de départ sur ce point est confirmée."),
  P("**Combien cela coûte-t-il ?** L'orchestrateur est nettement plus économe : sept fois moins de messages et cinq fois moins de décisions du modèle. Notre hypothèse est confirmée pour les messages, mais pas pour la vitesse : le temps de planification est le même, et face aux imprévus l'orchestrateur est plus lent. Sur un réseau lent ou avec un modèle payant à l'usage, l'écart de messages compterait davantage que sur notre PC."),
  P("**Qui apprend les informations privées des autres ?** Aucune des deux architectures n'est vraiment discrète. Le pair-à-pair fait circuler beaucoup de copies de créneaux ; l'orchestrateur sait tout sur tout le monde, ce qui en fait un point unique à protéger. Le pair-à-pair a toutefois un avantage net : aucune préférence ne quitte l'agent de son enseignant."),
  H2("9.2 Ce que la démonstration ajoute"),
  P("Les mesures de la campagne portent sur des contraintes inscrites dans les agendas, que le solveur voit aussi. C'est pourquoi il y bat nos deux systèmes. La démonstration montre l'autre face du problème. Dès qu'une information n'est connue que d'une personne (un conflit d'intérêts, une absence non déclarée), un planificateur central, aussi parfait soit-il, se trompe, parce qu'il travaille sur un agenda incomplet. Nos agents, eux, lisent cette information avec leur modèle et la respectent sans la dévoiler, dans les deux architectures. C'est là que des agents IA ont un rôle qu'un solveur ne peut pas tenir."),
  H2("9.3 Quand choisir quelle architecture"),
  ...puces([
    "Pour un planning serré, avec des experts rares, l'orchestrateur : sa vue d'ensemble lui permet de réparer.",
    "Si le respect des personnes compte avant tout, le pair-à-pair : chacun défend ses propres préférences, et aucune ne sort de son agent.",
    "Sur un réseau lent ou avec un modèle payant, l'orchestrateur, qui échange sept fois moins de messages.",
    "Dès qu'une information privée est en jeu, des agents qui la gardent ; si tout est dans l'agenda, un solveur classique suffit.",
  ]),
);

// 10. Limites et ouverture ----------------------------------------------------------------------------------------
C.push(H1("10. Limites et perspectives"),
  H2("10.1 Limites de l'étude"),
  P("Nos résultats reposent sur un seul modèle, de huit milliards de paramètres. Un modèle plus grand prendrait de meilleures décisions ; l'écart entre architectures, lui, vient surtout de la coordination, mais nous ne l'avons pas vérifié. L'école est fictive : une école réelle aurait d'autres contraintes, comme des salles spécialisées ou des jurés extérieurs. La campagne compte peu de sessions (huit scénarios joués une fois, cinq comparables) et les mesures du cas difficile datent d'avant l'ajout des notes privées. Une seconde campagne, lancée le 8 décembre sur les mêmes huit scénarios, était en cours au moment de la remise."),
  P("D'autres choix limitent la portée des chiffres. La réparation n'existe que pour l'orchestrateur, puisqu'elle demande la vue d'ensemble ; elle est comptée à part. Les messages qui servent d'horloge à la simulation (démarrage, annonce d'un imprévu) ne sont pas comptés. Enfin, les agents ne s'authentifient pas entre eux : tout tourne en local, alors qu'A2A prévoit des schémas d'authentification qu'un déploiement réel devrait utiliser."),
  H2("10.2 Pistes"),
  P("Plusieurs suites seraient naturelles : un modèle plus grand ou des modèles différents selon les agents, la campagne complète sur les 21 scénarios avec deux répétitions pour mesurer la stabilité, des agents répartis sur plusieurs machines, et une architecture hybride où l'orchestrateur délègue la négociation fine aux agents. L'option « échanges entre collègues » montre aussi qu'un pair-à-pair peut récupérer une partie de ce que donne la vue d'ensemble, à condition d'ajouter un mécanisme dédié."),
  H2("10.3 Une ouverture : une société de transport"),
  P("Notre approche se transpose à d'autres métiers. Dans une société de transport, un solveur prépare très bien les tournées de la semaine, mais une partie de l'information n'y entrera jamais. Les sous-traitants sont d'autres entreprises, qui ne montreront pas leur planning à un concurrent ; leurs agents peuvent en revanche répondre à un appel d'offres par A2A. Un chauffeur a parfois un rendez-vous qu'il ne veut pas déclarer : son agent décline le trajet sans dire pourquoi, comme nos enseignants. Et l'imprévu arrive souvent à voix haute, « j'ai oublié ma carte carburant », à six heures du matin ; un agent comprend la phrase et prévoit le détour ou échange le trajet avec un collègue. Le solveur garde le calcul des tournées et le respect du temps de conduite ; les agents savent, gardent le privé et négocient."),
);

// 11. Conclusion --------------------------------------------------------------------------------------------------
C.push(H1("11. Conclusion"),
  P("Nous voulions savoir s'il vaut mieux laisser des agents IA négocier entre eux ou leur donner un chef d'orchestre. Sur l'organisation de jurys de soutenance, aucune des deux organisations ne gagne partout. L'orchestrateur place un peu plus de soutenances grâce à sa vue d'ensemble et coûte sept fois moins de messages ; le pair-à-pair respecte mieux les préférences, ne confie celles de personne à un tiers et se remet plus vite d'un imprévu. Ni l'un ni l'autre n'est vraiment discret. Le choix dépend donc de ce qui compte : la vue d'ensemble et l'économie, ou le respect des personnes."),
  P("Le projet nous a aussi appris à rester modestes. Pour placer des soutenances quand tout est écrit dans les agendas, un solveur classique bat nos deux systèmes d'agents. L'intérêt des agents est ailleurs : comprendre une demande en français, négocier, expliquer leurs choix, réagir aux imprévus et, surtout, tenir compte d'informations que personne ne confierait à un outil central. La démonstration l'a montré trois fois sur trois."),
  P("Côté technique, A2A a tenu sa promesse. Chaque agent est un vrai serveur qui publie sa carte et échange des messages standard, et le même code d'agent enseignant a servi les deux architectures, seuls les échanges changeant. Le protocole ne dit pas comment s'organiser, et c'est justement cette question que notre banc d'essai permet de mesurer."),
);

// Annexes ---------------------------------------------------------------------------------------------------------
C.push(H1("Annexe A. Résultats scénario par scénario"),
  ...tableau("Planification initiale, campagne de nuit (18 soutenances par scénario, 8 enseignants)", ["Scénario", "Difficulté", "Placées P2P", "Placées orch.", "Glouton", "Solveur", "Préf. P2P", "Préf. orch.", "Msg P2P", "Msg orch."], [
    ["test_1000", "facile", "18", "18", "18", "18", "82 %", "70 %", "474", "80"],
    ["test_1001", "serré", "18", "18", "18", "18", "95 %", "80 %", "526", "82"],
    ["test_1002", "très serré", "15", "16", "17", "18", "85 %", "68 %", "522", "76"],
    ["test_1003", "facile", "18", "18", "18", "18", "81 %", "85 %", "650", "84"],
    ["test_1004", "serré", "16", "panne", "18", "18", "90 %", "panne", "488", "panne"],
    ["test_1005", "très serré", "15", "17", "16", "18", "75 %", "65 %", "564", "70"],
    ["test_1006", "facile", "18", "panne", "18", "18", "73 %", "panne", "512", "panne"],
    ["test_1007", "serré", "17", "panne", "18", "non joué", "90 %", "panne", "494", "panne"],
  ], [1050, 1000, 850, 850, 800, 850, 850, 850, 950, 976]),
  P("« panne » : exécution de l'orchestrateur interrompue par l'erreur réseau corrigée depuis. « non joué » : campagne arrêtée avant le solveur. Données : `results/campagne/runs.jsonl` au commit `aa313db`."),
  H1("Annexe B. Reproduire les résultats"),
  ...code([
    "git clone https://github.com/Aub04/projet-a2a.git",
    "cd projet-a2a",
    "uv sync                                     # environnement Python, versions épinglées",
    "ollama pull qwen3:8b                        # le modèle local (environ 5 Go)",
    "uv run pytest                               # les tests, sans modèle",
    "uv run python -m jurys_a2a.ui.server --scenario vitrine --ouvrir   # la démonstration",
    "uv run python -m jurys_a2a.campagne --pilote                       # essai pilote",
    "uv run python -m jurys_a2a.campagne --split test                   # la campagne",
  ]),
  P("Chaque décision, avec sa date et sa raison, figure dans `docs/DECISIONS.md` ; la conception détaillée dans `docs/CONCEPTION.md` ; le déroulé de la démonstration et ses plans de secours dans `docs/DEMO.md`."),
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
