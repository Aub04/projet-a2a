"use strict";
/* Démonstration « demande de soutenance ».
   On tape une demande (étudiant, sujet, jour) ; le serveur la comprend (modèle ou règles), puis lance une ou deux
   architectures. Chaque architecture envoie ses événements en direct (Server-Sent Events) : on les traduit en un fil
   de quelques phrases, puis en un résultat ; à la fin, un tableau de bord réunit les mesures importantes.
   Le choix « LLM faux » (ou ?llm=faux dans l'adresse) essaie sans le modèle : réponses du code, instantanées.
   « Arrêter » annule la négociation en cours côté serveur. */

const $ = (s, r = document) => r.querySelector(s);
let llm = new URLSearchParams(location.search).get("llm") === "faux" ? "faux" : "reel";

const ARCH = {
  p2p: { titre: "Pair-à-pair", desc: "Le tuteur négocie lui-même avec ses collègues." },
  orchestrateur: { titre: "Orchestrateur", desc: "Un responsable propose, chacun relit et valide." },
};
const EXEMPLES = ["Inès Dubois, cybersécurité, mardi", "Yanis Morel, cybersécurité, lundi", "Léo Fournier, IA, mardi"]; // si le serveur n’en donne pas
const ICONE_GROUPE = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><circle cx="16.5" cy="9.5" r="2.4"/><path d="M15.8 14.5c2.3.1 4 1.5 4.6 4"/></g></svg>';
const JOURS = { lun: "lundi", mar: "mardi", mer: "mercredi", jeu: "jeudi", ven: "vendredi" };

let contexte = null;
let archs = ["p2p", "orchestrateur"];
let session = null;
let essai = 0; // numéro de la demande en cours : une demande arrêtée ne doit plus rien lancer ni afficher

// --- petits outils ---------------------------------------------------------------------------------------------
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const civilites = new Set(["M.", "Mme", "Mlle", "Dr"]);
function initiales(nom) {
  const mots = String(nom).split(/\s+/).filter((m) => !civilites.has(m));
  return ((mots[0] || "?")[0] + (mots.length > 1 ? mots[mots.length - 1][0] : "")).toUpperCase();
}
function court(nom) { // « Mme Claire Martin » -> « Mme Martin »
  const mots = String(nom).split(/\s+/);
  return civilites.has(mots[0]) && mots.length > 2 ? `${mots[0]} ${mots[mots.length - 1]}` : nom;
}
function liste(noms) {
  if (noms.length <= 1) return noms.join("");
  return `${noms.slice(0, -1).join(", ")} et ${noms[noms.length - 1]}`;
}
function creneau(slot) { // « mar-11 » -> « mardi 11 h »
  if (!slot) return "?";
  const [j, h] = slot.split("-");
  return `${JOURS[j] || j} ${h} h`;
}
const majuscule = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const nombre = (v) => (typeof v === "number" ? v.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : v);
async function post(url, data) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  return r.json();
}

// --- une architecture : fil en direct et résultat ----------------------------------------------------------------
class Carte {
  constructor(arch, rid, demande) {
    this.arch = arch;
    this.rid = rid;
    this.demande = demande;
    this.noms = { orchestrateur: "Orchestrateur", salles: "Service des salles" };
    this.actif = false;
    this.fini = false;
    this.groupes = new Map();
    this.recus = 0;
    this.prepa = 0;
    this.debut = null;
    this.el = document.createElement("article");
    this.el.className = `arch ${arch}`;
    this.el.innerHTML = `
      <header><h2>${ARCH[arch].titre}</h2><p class="desc">${ARCH[arch].desc}</p>
        <div class="statut"><span class="point"></span><span class="txt"></span></div></header>
      <ol class="fil" data-vide="Les agents organisent d’abord la semaine…"></ol>
      <div class="issue attente">Résultat à venir</div>`;
    this.$fil = $(".fil", this.el);
    this.suivre = true;
    this.$fil.addEventListener("scroll", () => {
      this.suivre = this.$fil.scrollHeight - this.$fil.scrollTop - this.$fil.clientHeight < 80;
    });
    this.$issue = $(".issue", this.el);
    this.statut("Préparation de la semaine", "vivant");
    this.minuteur = setInterval(() => this.tic(), 500);
    this.ecouter();
  }

  ecouter() {
    this.es = new EventSource(`/api/demande/${this.rid}/flux?depuis=${this.recus}`);
    this.es.onmessage = (e) => this.recevoir(JSON.parse(e.data));
    this.es.onerror = () => { // coupure : on reprend là où on en était (sans rejouer le début)
      this.es.close();
      if (!this.fini) setTimeout(() => this.ecouter(), 800);
    };
  }

  statut(txt, etat) {
    const s = $(".statut", this.el);
    s.className = `statut ${etat || ""}`;
    $(".txt", s).textContent = txt;
  }

  tic() {
    if (this.fini || this.res) return;
    if (this.actif) this.statut(`Négociation en cours · ${Math.round((Date.now() - this.debut) / 1000)} s`, "vivant");
    else if (this.prepa) this.statut(`Préparation de la semaine · ${this.prepa} messages`, "vivant");
  }

  nom(id) { return court(this.noms[id] || id); }

  // l'IA cite les soutenances par leur code (E04) : on affiche le nom de l'étudiant
  lisible(t) { return String(t).replace(/\bE\d{2,}\b/g, (c) => this.etudiants?.[c] || c); }

  // une ligne du fil : avatar, nom, phrase (et éventuellement citation, détail dépliable)
  ligne({ qui = null, nom = null, av = null, tag = null, quoi = "", citation = null, alerte = false }) {
    const li = document.createElement("li");
    li.className = `ligne${alerte ? " alerte" : ""}`;
    const n = nom || (qui ? this.nom(qui) : "");
    const chef = qui === "orchestrateur" || qui === this.demande.tuteur;
    const avatar = av === "groupe" ? `<span class="av groupe">${ICONE_GROUPE}</span>`
      : `<span class="av${chef ? " chef" : ""}">${esc(qui === "orchestrateur" ? "OR" : initiales(this.noms[qui] || n))}</span>`;
    li.innerHTML = `${avatar}<div class="corps"><p class="qui">${esc(n)}${tag ? ` <span class="tag">${esc(tag)}</span>` : ""}</p>
      <p class="quoi"></p>${citation ? `<p class="citation">« ${esc(this.lisible(citation))} »</p>` : ""}</div>`;
    $(".quoi", li).textContent = quoi;
    this.ajouter(li);
    const api = {
      li,
      set: (t) => { $(".quoi", li).textContent = t; this.defiler(); },
      detail: (html) => {
        let d = $(".detail", li);
        if (!d) { d = document.createElement("div"); d.className = "detail"; $(".corps", li).append(d); }
        d.innerHTML = html;
        this.defiler();
      },
    };
    return api;
  }

  note(txt) {
    const li = document.createElement("li");
    li.className = "note";
    li.textContent = txt;
    this.ajouter(li);
  }

  ajouter(li) {
    this.$fil.append(li);
    this.defiler();
  }

  defiler() {
    if (this.suivre) requestAnimationFrame(() => { this.$fil.scrollTop = this.$fil.scrollHeight; });
  }

  groupe(cle, creer) {
    if (!this.groupes.has(cle)) this.groupes.set(cle, Object.assign(creer(), { oui: [], non: [], n: 0 }));
    return this.groupes.get(cle);
  }

  recevoir(ev) {
    this.recus += 1;
    switch (ev.kind) {
      case "run_start":
        (ev.scenario?.profs || []).forEach((p) => { this.noms[p.id] = p.nom; });
        this.etudiants = Object.fromEntries((ev.scenario?.soutenances || []).map((x) => [x.id, x.etudiant]));
        this.nbCollegues = (ev.scenario?.profs || []).length - 1;
        break;
      case "phase": this.phase(ev); break;
      case "message":
        if (!this.actif) { if (ev.compte !== false) this.prepa += 1; break; }
        if (ev.compte !== false) this.message(ev);
        break;
      case "llm": if (this.actif) this.decision(ev); break;
      case "planning": if (this.actif) this.planning(ev); break;
      case "demande_resultat": this.resultat(ev); break;
      case "run_end": if (ev.resultat?.erreur && !this.res) this.erreur(ev.resultat.erreur); break;
      case "fin_flux": this.terminer(); break;
      default: break;
    }
  }

  phase(ev) {
    if (ev.nom === "demande") {
      this.actif = true;
      this.sidDemande = ev.soutenance;
      if (this.etudiants) this.etudiants[ev.soutenance] = this.demande.etudiant;
      this.debut = Date.now();
      this.$fil.dataset.vide = "Les agents commencent…";
      this.tic();
      return;
    }
    if (!this.actif) return;
    if (ev.nom === "assouplissement") {
      this.ligne({ qui: ev.prof, tag: "IA", quoi: `Relit ses notes privées et se libère exceptionnellement : ${(ev.creneaux || []).map(creneau).join(", ")}.`, citation: ev.motif || null });
      return;
    }
    if (ev.nom === "dernier recours") { this.note("Aucun jury possible avec les agendas officiels : l’orchestrateur demande qui peut se libérer."); return; }
    if (ev.nom === "escalade") this.ligne({ qui: ev.par, quoi: "Aucun jury complet trouvé : le cas est signalé à un humain.", alerte: true });
    else if (ev.nom === "maintien") this.note("Objection notée, mais aucune autre solution : le jury est maintenu.");
    else if (ev.nom === "réparation") this.note("Plus de place : l’orchestrateur déplace une autre soutenance pour libérer un juré.");
    else if (ev.nom === "correction") this.note("Conflit détecté : l’orchestrateur replanifie.");
    else if (ev.nom === "erreur") this.erreur(ev.detail);
  }

  message(m) {
    const c = m.contenu || {};
    const etudiant = this.demande.etudiant.split(/\s+/)[0];
    switch (m.type) {
      case "appel_candidatures": {
        const tour = c.tour || 1;
        this.tour = tour;
        const g = this.groupe(`appel${tour}`, () => this.ligne({ qui: m.de }));
        g.n += 1;
        const nb = (c.creneaux_envisages || []).length;
        g.set(`${tour > 1 ? "Relance : demande" : "Demande"} à ses ${g.n} collègues qui peut juger ${etudiant}, parmi ${nb} créneau${nb > 1 ? "x" : ""} possible${nb > 1 ? "s" : ""}.`);
        this.groupe(`rep${tour}`, () => this.ligne({ av: "groupe", nom: "Ses collègues", quoi: "Consultent leur agenda et leurs préférences avec leur IA…" }));
        break;
      }
      case "candidature":
      case "declin": {
        const g = this.groupes.get(`rep${this.tour || 1}`);
        if (!g) break;
        (m.type === "candidature" ? g.oui : g.non).push({ de: m.de, c });
        const o = g.oui.length, n = g.non.length;
        g.set(`${o} se propose${o > 1 ? "nt" : ""}, ${n} décline${n > 1 ? "nt" : ""}.`);
        const props = g.oui.map((x) => `<b>${esc(this.nom(x.de))}</b> : ${esc((x.c.creneaux || []).map(creneau).join(", "))}${x.c.motif ? ` <i>« ${esc(x.c.motif)} »</i>` : ""}`);
        const decl = g.non.map((x) => `<b>${esc(this.nom(x.de))}</b> : ${esc(x.c.motif || "")}`);
        const noms = g.oui.map((x) => this.nom(x.de));
        g.detail(`${noms.length ? `Se proposent : ${esc(liste(noms))}.` : ""}<details><summary class="detail-bouton">Voir leurs réponses</summary>${[...props, ...decl].join("<br>")}</details>`);
        break;
      }
      case "attribution": {
        const g = this.groupe(`attr${c.soutenance}${c.slot}`, () => this.ligne({ qui: m.de }));
        g.oui.push(this.nom(m.a));
        g.set(`Propose le jury à ${liste(g.oui)}, ${creneau(c.slot)}.`);
        break;
      }
      case "acceptation": {
        const g = this.groupe(`acc${c.slot}`, () => this.ligne({ av: "groupe", nom: "Jurés", quoi: "" }));
        g.oui.push(this.nom(m.de));
        g.set(`${liste(g.oui)} ${g.oui.length > 1 ? "acceptent" : "accepte"}.`);
        break;
      }
      case "refus": this.ligne({ qui: m.de, quoi: `Refuse : ${c.motif || "plus disponible"}.`, alerte: true }); break;
      case "salle_reservee": this.note(`Salle réservée : ${c.nom_salle || c.salle}.`); break;
      case "salle_indisponible": this.note("Plus de salle libre à ce créneau : il faut en chercher un autre."); break;
      case "signalement_imprevu": this.ligne({ qui: m.de, quoi: "Transmet la demande à l’orchestrateur." }); break;
      case "proposition": {
        const tour = c.tour || 1;
        this.tourAvis = tour;
        const g = this.groupe(`prop${tour}`, () => this.ligne({ qui: m.de }));
        g.n += 1;
        g.set(`Envoie sa proposition ${g.n > 1 ? `aux ${g.n} enseignants concernés` : "à l’enseignant concerné"}, pour relecture.`);
        this.groupe(`avis${tour}`, () => this.ligne({ av: "groupe", nom: "Enseignants concernés", quoi: "Relisent avec leur IA…" }));
        break;
      }
      case "avis": {
        const g = this.groupes.get(`avis${this.tourAvis || 1}`);
        if (!g) break;
        if (c.accepte) g.oui.push(this.nom(m.de));
        else {
          g.non.push(this.nom(m.de));
          const motifs = (c.objections || []).map((o) => o.motif).filter(Boolean).join(" ; ");
          this.ligne({ qui: m.de, quoi: "Objecte.", citation: motifs || null, alerte: true });
        }
        g.set(`${g.oui.length ? `${liste(g.oui)} ${g.oui.length > 1 ? "acceptent" : "accepte"}` : "Personne n’accepte"}${g.non.length ? `, ${g.non.length} objection${g.non.length > 1 ? "s" : ""}` : ""}.`);
        break;
      }
      case "planning_final": {
        const g = this.groupe("final", () => this.ligne({ qui: m.de }));
        g.n += 1;
        g.set(`Confirme le planning ${g.n > 1 ? `aux ${g.n} enseignants concernés` : "à l’enseignant concerné"}.`);
        break;
      }
      case "salles_reservees": this.note("Salle réservée."); break;
      default: break; // créneaux libres, accusés de réception, annulations… : détails techniques
    }
  }

  decision(ev) {
    const r = ev.reponse || {};
    if (ev.repli) this.note("Réponse de l’IA inutilisable : le code applique sa réponse par défaut.");
    if (ev.decision === "choix_jury") {
      this.ligne({ qui: ev.agent, tag: "IA", quoi: "Choisit le jury avec son IA.", citation: r.motif || null });
    } else if (ev.decision === "planifier") {
      const motif = (r.affectations || []).map((a) => a.motif).find(Boolean);
      this.ligne({ qui: ev.agent, tag: "IA", quoi: "Cherche le meilleur créneau et le meilleur jury avec son IA.", citation: motif || null });
    }
  }

  planning(ev) {
    const a = ev.affectation || {};
    if (ev.par !== "orchestrateur" || a.soutenance !== this.sid()) return;
    const cle = `plan${a.slot}${(a.jury || []).join()}`;
    if (this.groupes.has(cle)) return;
    this.groupe(cle, () => this.ligne({ qui: "orchestrateur", quoi: `Propose ${liste((a.jury || []).map((j) => this.nom(j)))}, ${creneau(a.slot)}.` }));
  }

  sid() { return this.res?.soutenance?.id || this.sidDemande; }

  resultat(r) {
    this.res = r;
    const s = this.$issue;
    s.classList.remove("attente");
    if (r.placee) {
      const jury = (r.jury || []).map((j) => `${court(j.nom)}${j.expert ? " (expert)" : ""}`);
      const prefs = r.preferences_total
        ? `Préférences des jurés : ${r.preferences_respectees} sur ${r.preferences_total} respectée${r.preferences_respectees > 1 ? "s" : ""}.`
        : "Les jurés n’avaient pas de préférence sur ce créneau.";
      const lib = (r.deblocages || []).map((x) => ` ${court(x.nom)} s’est libéré${x.nom.startsWith("Mme") ? "e" : ""} grâce à sa note privée.`).join("");
      const depl = r.deplacees?.length ? ` ${r.deplacees.length} autre${r.deplacees.length > 1 ? "s" : ""} soutenance${r.deplacees.length > 1 ? "s" : ""} déplacée${r.deplacees.length > 1 ? "s" : ""} pour faire de la place.` : "";
      s.className = "issue ok";
      s.innerHTML = `<p class="label">Soutenance organisée</p><p class="quand">${esc(majuscule(creneau(r.slot)))}</p>
        <p class="ou">${esc(r.salle || "")}</p><p class="jury">Jury : ${esc(liste(jury))}. ${esc(prefs)}${esc(depl)}${esc(lib)}</p>`;
      this.statut(`Terminé en ${nombre(r.duree_s)} s`, "fini");
    } else {
      s.className = "issue ko";
      s.innerHTML = `<p class="label">Pas de solution</p><p class="quand">Signalée à un humain</p><p class="jury">${esc(this.explication(r.diagnostic))}</p>`;
      this.statut(`Terminé en ${nombre(r.duree_s)} s, sans solution`, "echec");
    }
    session?.resultat(this.arch, r);
  }

  explication(d) {
    if (!d) return "";
    const jour = this.demande.jour ? this.demande.jour_label : "ces jours-là";
    if (d.existait) return `Une solution existait, mais les agents ne l’ont pas trouvée en 3 tours.`;
    const raisons = (d.experts || []).filter((e) => e.raison !== "disponible").map((e) => `${court(e.nom)} ${e.raison}`);
    const debut = `Aucun jury possible ${this.demande.jour ? jour : ""}`.trim();
    const pourquoi = raisons.length ? ` : ${raisons.join(", ")}.` : ".";
    const autres = d.jours_possibles?.length ? ` Possible ${liste(d.jours_possibles)}.` : "";
    return `${debut}${pourquoi}${d.tuteur_libre ? "" : " Le tuteur n’est pas libre ce jour-là."}${autres}`;
  }

  erreur(msg) {
    if (this.res) return;
    this.$issue.className = "issue ko";
    this.$issue.innerHTML = `<p class="label">Erreur</p><p class="jury">${esc(msg)}</p>`;
    this.statut("Interrompu", "echec");
    session?.resultat(this.arch, null, "erreur");
  }

  terminer() {
    this.fini = true;
    clearInterval(this.minuteur);
    this.es?.close();
    if (!this.res && !this.$issue.classList.contains("ko")) this.erreur("L’exécution s’est arrêtée sans résultat.");
  }

  fermer() { this.fini = true; clearInterval(this.minuteur); this.es?.close(); }

  arreter() {
    if (this.fini || this.res) return;
    this.fermer();
    this.$issue.className = "issue ko";
    this.$issue.innerHTML = `<p class="label">Arrêtée</p><p class="jury">Négociation arrêtée avant la fin, à votre demande.</p>`;
    this.statut(this.debut ? `Arrêtée après ${Math.round((Date.now() - this.debut) / 1000)} s` : "Arrêtée", "echec");
    session?.resultat(this.arch, null, "arretee"); // si l'autre architecture a fini, ses mesures s'affichent quand même
  }
}

// --- une demande : une ou deux cartes, puis le tableau de bord -------------------------------------------------------
const NOM = { p2p: "le pair-à-pair", orchestrateur: "l’orchestrateur" };
const fois = (x) => nombre(Math.round(x * 10) / 10);
const pluriel = (n, mot) => `${nombre(n)} ${mot}${n > 1 ? "s" : ""}`;

// Toutes les mesures (tableau complet). « tuile » : celles qui ont leur case dans le tableau de bord ;
// « gagne » : la phrase sous la case quand une architecture fait mieux (x = combien de fois mieux, Infinity si zéro).
const MESURES = [
  { cle: "duree_s", titre: "Durée de la négociation", fmt: (r) => `${nombre(r.duree_s)} s`, val: (r) => r.duree_s, mieux: "bas", ecart: 1,
    tuile: "barres", gagne: (a, x) => `<b>${ARCH[a].titre}</b> ${x >= 1.5 && x !== Infinity ? `${fois(x)} fois plus rapide` : "plus rapide"}.`,
    aide: ["Temps écoulé entre l’arrivée de la demande et la fin de la négociation, mesuré par le programme.",
      "La préparation de la semaine (quelques secondes, sans le modèle) n’est pas comptée. Le modèle d’IA tourne sur ce PC : chaque décision prend quelques secondes.",
      "src/jurys_a2a/demande.py"] },
  { cle: "messages", titre: "Messages échangés entre agents", fmt: (r) => nombre(r.messages), val: (r) => r.messages, mieux: "bas",
    tuile: "barres", gagne: (a, x) => `<b>${ARCH[a].titre}</b> : ${x >= 1.5 && x !== Infinity ? `${fois(x)} fois moins de messages` : "un peu moins de messages"}.`,
    aide: ["Chaque requête ou réponse A2A entre deux agents compte pour un message : ce sont de vrais messages JSON-RPC envoyés au serveur de l’agent destinataire.",
      "Les messages qui pilotent la démonstration (démarrer, transmettre la demande au tuteur) ne sont pas comptés.",
      "src/jurys_a2a/bus.py"] },
  { cle: "infos_privees", titre: "Informations privées dévoilées", fmt: (r) => nombre(r.infos_privees), val: (r) => r.infos_privees, mieux: "bas",
    tuile: "barres", gagne: (a, x) => (x === Infinity
      ? `<b>${ARCH[a].titre}</b> : aucune pendant la demande${a === "orchestrateur" ? ", car il a déjà reçu l’agenda de tous" : ""}.`
      : `<b>${ARCH[a].titre}</b> : ${x >= 1.5 ? `${fois(x)} fois moins` : "un peu moins"}${a === "orchestrateur" ? ", car il a déjà reçu l’agenda de tous pendant la préparation" : ""}.`),
    aide: ["Chaque créneau libre ou préférence qu’un agent envoie à un autre agent, compté une fois par destinataire.",
      "En pair-à-pair, le tuteur et les candidats dévoilent leurs créneaux à leurs collègues. L’orchestrateur, lui, a collecté les agendas de tous une fois pour la semaine pendant la préparation : la demande ne lui en coûte presque plus, mais il sait tout sur tout le monde.",
      "src/jurys_a2a/bus.py (fonction reveler)"] },
  { cle: "prefs", titre: "Préférences des jurés respectées",
    fmt: (r) => (!r.placee ? "—" : r.preferences_total ? `${r.preferences_respectees} / ${r.preferences_total}` : "aucune en jeu"),
    val: (r) => (r.placee && r.preferences_total ? r.preferences_respectees / r.preferences_total : null), mieux: "haut",
    tuile: "ratio", gagne: (a) => `<b>${ARCH[a].titre}</b> : préférences mieux respectées.`,
    egal: (v) => (v === 1 ? "Les deux respectent toutes les préférences." : "Égalité."),
    aide: ["Pour chacun des deux jurés, ses préférences mesurables (plutôt le matin, une demi-journée à éviter, un nombre maximal de jurys par jour, regrouper ses jurys) vérifiées sur le créneau retenu.",
      "Ces préférences sont privées : chaque enseignant ne les confie qu’à son propre agent.",
      "src/jurys_a2a/demande.py (fonction preferences_jure)"] },
  { cle: "notes", titre: "Notes privées respectées",
    fmt: (r) => (!r.placee ? "—" : r.notes_violees?.length ? `non (${r.notes_violees.length} ignorée${r.notes_violees.length > 1 ? "s" : ""})` : r.notes_en_jeu ? "oui" : "aucune en jeu"),
    val: (r) => (r.placee && r.notes_en_jeu ? -(r.notes_violees?.length || 0) : null), mieux: "haut",
    tuile: "notes", gagne: (a) => `<b>${ARCH[a].titre}</b> respecte mieux les notes privées.`,
    egal: (v) => (v === 0 ? "Les deux respectent toutes les notes privées." : "Égalité."),
    aide: ["Certains enseignants ont confié à leur seul agent des informations absentes de l’agenda officiel : un conflit d’intérêts, une absence non déclarée, un créneau qu’ils peuvent libérer en dernier recours. Ni l’orchestrateur ni un solveur ne les voient.",
      "Le programme vérifie après coup, avec la version codée de ces notes (cachée aux agents), si le jury retenu en ignore une. Un solveur qui n’a que l’agenda officiel ne peut pas les respecter, sauf par hasard.",
      "src/jurys_a2a/domain/notes.py (fonction violations_notes)"] },
  { cle: "deplacees", titre: "Autres soutenances déplacées", fmt: (r) => nombre(r.deplacees.length), val: (r) => r.deplacees.length, mieux: "bas",
    tuile: "barres", gagne: (a, x) => (x === Infinity ? `<b>${ARCH[a].titre}</b> ne déplace personne.` : `<b>${ARCH[a].titre}</b> en déplace moins.`),
    aide: ["Soutenances déjà prévues dont le créneau ou le jury a changé pour faire de la place à la nouvelle.",
      "Seul l’orchestrateur, qui voit tout le planning, peut déplacer une soutenance existante.",
      "src/jurys_a2a/agents.py (réparation de l’orchestrateur)"] },
  { cle: "appels_llm", titre: "Décisions prises par l’IA", fmt: (r) => nombre(r.appels_llm), val: (r) => r.appels_llm, mieux: "bas",
    aide: ["Nombre d’appels au modèle d’IA (celui de config.toml) : se porter candidat, choisir un jury, planifier, relire une proposition, se libérer en dernier recours.",
      "Le code calcule d’abord les options possibles ; il n’interroge pas l’IA quand il n’y a pas de choix à faire.",
      "src/jurys_a2a/llm.py"] },
];

class Session {
  constructor(demande, runs, reference) {
    this.demande = demande;
    this.reference = reference || null;
    this.archs = runs.map((r) => r.arch);
    this.res = {};
    this.etat = {}; // « fini », « arretee » ou « erreur »
    this.cartes = runs.map(({ arch, run_id }) => new Carte(arch, run_id, demande));
    const col = $("#colonnes");
    col.innerHTML = "";
    this.cartes.forEach((c) => col.append(c.el));
  }

  resultat(arch, r, etat = "fini") {
    this.res[arch] = r;
    this.etat[arch] = etat;
    if (this.archs.every((a) => a in this.res)) { $("#arreter").hidden = true; this.bilan(); }
  }

  // les architectures qui ont des mesures (pas arrêtées, pas en erreur)
  get ok() { return this.archs.filter((a) => this.res[a]); }

  bilan() {
    const ok = this.ok;
    const b = $("#bilan");
    const deux = this.archs.length === 2;
    const legende = deux ? `<ul class="legende">${this.archs.map((a) => `<li class="c-${a}"><span class="pastille"></span>${ARCH[a].titre}</li>`).join("")}</ul>` : "";
    const tuiles = [this.tuileResultat()];
    if (ok.length) {
      const place = ok.some((a) => this.res[a].placee);
      for (const m of MESURES.filter((x) => x.tuile)) {
        if (m.cle === "prefs" && !ok.some((a) => this.res[a].placee && this.res[a].preferences_total)) continue;
        if (m.cle === "notes" && !ok.some((a) => this.res[a].placee && this.res[a].notes_en_jeu)) continue;
        if (m.cle === "deplacees" && !ok.some((a) => this.res[a].deplacees?.length)) continue;
        if ((m.cle === "prefs" || m.cle === "notes") && !place) continue;
        tuiles.push(this.tuile(m));
      }
    }
    const pied = !ok.length ? "" : deux
      ? "Une seule demande ne suffit pas pour conclure : nous avons aussi comparé les deux architectures sur des semaines complètes (voir le rapport)."
      : "Lancez « Comparer les deux » pour voir les mêmes mesures côte à côte.";
    b.innerHTML = `<h2>Bilan de la demande</h2><p class="phrase">${esc(this.phrase())}</p>${legende}
      <div class="tuiles">${tuiles.join("")}</div>
      ${ok.length ? this.sansIA() : ""}${ok.length ? this.tableau() : ""}
      ${pied ? `<p class="pied">${esc(pied)}</p>` : ""}`;
    b.hidden = false;
    $("#actions").hidden = false;
    setTimeout(() => b.scrollIntoView({ behavior: "smooth", block: "start" }), 400);
    b.querySelectorAll("[data-aide]").forEach((x) => x.addEventListener("click", () => aide(x.dataset.aide, this)));
  }

  // première case : la soutenance a-t-elle été organisée, et quand ?
  tuileResultat() {
    const etat = (a) => {
      const r = this.res[a];
      if (r?.placee) return { txt: "Oui", detail: [majuscule(creneau(r.slot)), r.salle].filter(Boolean).join(" · "), cl: "" };
      if (r) return { txt: "Non", detail: "Pas de jury possible : signalée à un humain", cl: "ko" };
      if (this.etat[a] === "arretee") return { txt: "Arrêtée", detail: "Négociation arrêtée avant la fin", cl: "neutre" };
      return { txt: "Erreur", detail: "Négociation interrompue", cl: "ko" };
    };
    const titre = `<p class="titre"><span>Soutenance organisée</span></p>`;
    if (this.archs.length === 1) {
      const e = etat(this.archs[0]);
      return `<section class="tuile">${titre}<p class="grand ${e.cl}">${esc(e.txt)}</p><p class="precision">${esc(e.detail)}</p></section>`;
    }
    const rangs = this.archs.map((a) => {
      const e = etat(a);
      return `<li class="rang c-${a}"><span class="nom"><span class="pastille"></span>${ARCH[a].titre}</span>
        <p class="texte ${e.cl}">${esc(e.txt)}<small>${esc(e.detail)}</small></p></li>`;
    }).join("");
    return `<section class="tuile">${titre}<ul class="rangs">${rangs}</ul></section>`;
  }

  // une case de mesure : un grand chiffre s'il n'y a qu'une architecture, sinon une barre par architecture
  tuile(m) {
    const ok = this.ok;
    const titre = `<p class="titre"><span>${esc(m.titre)}</span><button type="button" class="info" data-aide="${m.cle}" title="D’où vient ce chiffre ?">source</button></p>`;
    const applicable = (r) => r.placee || m.tuile === "barres";
    if (this.archs.length === 1) { // une seule architecture demandée : un grand chiffre
      const r = this.res[ok[0]];
      let grand = m.fmt(r), cl = "", precision = "";
      if (m.tuile === "notes") {
        const v = r.notes_violees || [];
        grand = v.length ? "Non" : "Oui";
        cl = v.length ? "ko" : "";
        precision = v.length ? v.map((x) => `${court(x.nom)} : ${x.probleme}`).join(" ; ") : "Aucune note privée ignorée par le jury choisi.";
      } else if (m.cle === "prefs" && r.placee) precision = r.preferences_total ? `Sur le créneau retenu, pour les ${r.jury?.length || 2} jurés.` : "";
      else if (m.cle === "duree_s") precision = `${pluriel(r.appels_llm, "décision")} de l’IA.`;
      if (!applicable(r)) { grand = "—"; cl = "neutre"; precision = "Pas de solution trouvée."; }
      return `<section class="tuile">${titre}<p class="grand ${cl}">${esc(grand)}</p>${precision ? `<p class="precision">${esc(precision)}</p>` : ""}</section>`;
    }
    const vals = ok.map((a) => (applicable(this.res[a]) ? m.val(this.res[a]) : null));
    const max = Math.max(0, ...vals.filter((v) => v !== null && v > 0));
    const rangs = this.archs.map((a) => {
      const nom = `<span class="nom"><span class="pastille"></span>${ARCH[a].titre}</span>`;
      const r = this.res[a];
      if (!r) return `<li class="rang c-${a}">${nom}<p class="texte neutre">${this.etat[a] === "arretee" ? "arrêtée" : "erreur"} : pas de mesure</p></li>`;
      if (!applicable(r)) return `<li class="rang c-${a}">${nom}<p class="texte neutre">pas de solution</p></li>`;
      const v = m.val(r);
      if (m.tuile === "notes") {
        const viol = r.notes_violees || [];
        return `<li class="rang c-${a}">${nom}<p class="texte ${viol.length ? "ko" : ""}">${viol.length ? `Non, ${viol.length} ignorée${viol.length > 1 ? "s" : ""}` : "Oui"}${viol.length ? `<small>${esc(viol.map((x) => `${court(x.nom)} : ${x.probleme}`).join(" ; "))}</small>` : ""}</p></li>`;
      }
      if (m.tuile === "ratio") {
        if (v === null) return `<li class="rang c-${a}">${nom}<p class="texte neutre">aucune en jeu</p></li>`;
        return `<li class="rang c-${a}" title="${esc(`${ARCH[a].titre} : ${m.fmt(r)}`)}">${nom}<div class="piste"><span class="jauge"><span class="barre${v ? "" : " vide"}" style="--f:${v}"></span></span><span class="val">${esc(m.fmt(r))}</span></div></li>`;
      }
      const f = max ? v / max : 0;
      return `<li class="rang c-${a}" title="${esc(`${ARCH[a].titre} : ${m.fmt(r)}`)}">${nom}<div class="piste"><span class="barre${v ? "" : " vide"}" style="--f:${f}"></span><span class="val">${esc(m.fmt(r))}</span></div></li>`;
    }).join("");
    return `<section class="tuile">${titre}<ul class="rangs">${rangs}</ul>${this.verdict(m)}</section>`;
  }

  // la phrase sous une case : qui fait mieux, et de combien (seulement si les deux ont trouvé une solution)
  verdict(m) {
    if (this.ok.length !== 2 || !this.ok.every((a) => this.res[a].placee)) return "";
    const [a, b] = this.ok;
    const va = m.val(this.res[a]), vb = m.val(this.res[b]);
    if (va === null || vb === null) return "";
    if (Math.abs(va - vb) <= (m.ecart || 0)) return `<p class="verdict">${esc(m.egal ? m.egal(va) : "Égalité.")}</p>`;
    const aGagne = m.mieux === "bas" ? va < vb : va > vb;
    const [g, vg, vp] = aGagne ? [a, va, vb] : [b, vb, va];
    const x = m.mieux === "bas" ? (vg === 0 ? Infinity : vp / vg) : (vp <= 0 ? Infinity : vg / vp);
    return `<p class="verdict">${m.gagne(g, x)}</p>`;
  }

  // le tableau complet, replié : pour qui veut toutes les mesures
  tableau() {
    const ok = this.ok;
    const tete = ok.map((a) => `<th>${ARCH[a].titre}</th>`).join("");
    const lignes = [`<tr><td>Soutenance organisée</td>${ok.map((a) => `<td>${this.res[a].placee ? "oui" : "non"}</td>`).join("")}</tr>`];
    for (const m of MESURES) {
      const vals = ok.map((a) => m.val(this.res[a]));
      const comparables = ok.length === 2 && ok.every((a) => this.res[a].placee) && vals.every((v) => v !== null) && Math.abs(vals[0] - vals[1]) > (m.ecart || 0);
      const meilleur = comparables ? (m.mieux === "bas" ? Math.min(...vals) : Math.max(...vals)) : null;
      lignes.push(`<tr><td>${esc(m.titre)}<button type="button" class="info" data-aide="${m.cle}" title="D’où vient ce chiffre ?">source</button></td>${ok.map((a, i) => `<td class="${meilleur !== null && vals[i] === meilleur ? "mieux" : ""}">${esc(m.fmt(this.res[a]))}</td>`).join("")}</tr>`);
    }
    return `<details class="tout"><summary>Voir toutes les mesures en tableau</summary>
      <table><thead><tr><th></th>${tete}</tr></thead><tbody>${lignes.join("")}</tbody></table></details>`;
  }

  // ce qu'aurait fait un solveur exact sans IA, avec le seul agenda officiel
  sansIA() {
    const r = this.reference;
    if (!r || r.erreur) return "";
    let corps;
    if (!r.placee) corps = "Avec le seul agenda officiel, le solveur exact ne trouve aucune solution.";
    else {
      const jury = liste((r.jury || []).map((j) => court(j.nom)));
      corps = `Un solveur exact (OR-Tools), qui ne connaît que l’agenda officiel, aurait choisi : <b>${esc(creneau(r.slot))}</b>, avec ${esc(jury)}.`;
      if (r.notes_violees?.length) {
        corps += ` <span class="ko">Impossible en réalité :</span><ul>${r.notes_violees.map((v) => `<li>${esc(court(v.nom))}, ${esc(v.probleme)} : <i>« ${esc(v.note)} »</i></li>`).join("")}</ul>`;
      } else if (r.notes_concernees?.length) {
        corps += " Par chance, ce choix respecte aussi les notes privées.";
      } else {
        corps += " Aucune note privée n’est en jeu ici : l’agenda officiel suffit, et un solveur fait aussi bien que les agents, sans IA.";
      }
    }
    return `<div class="sans-ia"><h2>Et sans IA ?</h2><p>${corps}</p></div>`;
  }

  // la phrase en tête du tableau de bord, pour tous les cas : une ou deux architectures, solution ou non, arrêt, erreur
  phrase() {
    const ok = this.ok;
    const manque = this.archs.filter((a) => !this.res[a]);
    if (!ok.length) {
      const arret = manque.every((a) => this.etat[a] === "arretee");
      return arret ? "Négociation arrêtée avant la fin : il n’y a pas de mesure à afficher."
        : "La négociation s’est interrompue sur une erreur : il n’y a pas de mesure à afficher.";
    }
    const avant = manque.map((a) => `${majuscule(NOM[a])} ${this.etat[a] === "arretee" ? "a été arrêté avant la fin" : "s’est interrompu sur une erreur"}. `).join("");
    if (ok.length === 1) {
      const a = ok[0], r = this.res[a];
      return avant + (r.placee
        ? `${majuscule(NOM[a])} a organisé la soutenance en ${nombre(r.duree_s)} s, avec ${pluriel(r.messages, "message")} et ${pluriel(r.appels_llm, "décision")} de l’IA.`
        : `${majuscule(NOM[a])} n’a pas trouvé de solution : le cas est remonté à un humain.`);
    }
    const p = this.res.p2p, o = this.res.orchestrateur;
    if (p.placee !== o.placee) {
      const gagnant = p.placee ? "le pair-à-pair" : "l’orchestrateur";
      const n = o.placee ? (o.deplacees?.length || 0) : 0;
      const depl = n ? ` Il a pu déplacer ${n > 1 ? `${n} autres soutenances` : "une autre soutenance"} pour faire de la place, grâce à sa vue d’ensemble du planning.` : "";
      return `Seul ${gagnant} a trouvé une solution.${depl}`;
    }
    if (!p.placee) return "Aucune des deux architectures n’a trouvé de solution : le cas est remonté à un humain.";
    const morceaux = [];
    if (o.messages && p.messages > o.messages) {
      const x = p.messages / o.messages;
      morceaux.push(x >= 1.5 ? `l’orchestrateur a eu besoin de ${fois(x)} fois moins de messages` : "l’orchestrateur a échangé un peu moins de messages");
    } else if (p.messages && o.messages > p.messages) {
      const x = o.messages / p.messages;
      morceaux.push(x >= 1.5 ? `le pair-à-pair a eu besoin de ${fois(x)} fois moins de messages` : "le pair-à-pair a échangé un peu moins de messages");
    }
    if (p.infos_privees > o.infos_privees) morceaux.push(`le pair-à-pair a dû dévoiler ${p.infos_privees} informations privées à ses collègues`);
    if (Math.abs(p.duree_s - o.duree_s) > 3) morceaux.push(`${p.duree_s < o.duree_s ? "le pair-à-pair" : "l’orchestrateur"} a été plus rapide`);
    const pp = p.preferences_total ? p.preferences_respectees / p.preferences_total : null;
    const po = o.preferences_total ? o.preferences_respectees / o.preferences_total : null;
    const np = p.notes_violees?.length || 0, no = o.notes_violees?.length || 0;
    if (np !== no) morceaux.push(`${np < no ? "le pair-à-pair" : "l’orchestrateur"} a mieux respecté les notes privées`);
    if (pp !== null && po !== null && pp !== po) morceaux.push(`${pp > po ? "le pair-à-pair" : "l’orchestrateur"} a mieux respecté les préférences des jurés`);
    return morceaux.length ? `Les deux ont organisé la soutenance ; ${liste(morceaux)}.` : "Les deux architectures arrivent au même résultat, au même coût.";
  }

  fermer() { this.cartes.forEach((c) => c.fermer()); }
  arreter() { this.cartes.forEach((c) => c.arreter()); }
}

// --- feuilles latérales et fenêtre « Comment ça marche » ------------------------------------------------------------
let avantOuverture = null; // l'élément qui avait le focus, pour y revenir à la fermeture
function ouvrir(id) {
  avantOuverture = document.activeElement;
  $("#voile").hidden = false;
  $(id).hidden = false;
  document.body.classList.add("fige");
  $(`${id} .fermer`)?.focus();
}
function fermerFeuilles() {
  if ($("#voile").hidden) return;
  $("#voile").hidden = true;
  document.querySelectorAll(".feuille, .fenetre").forEach((f) => { f.hidden = true; });
  document.body.classList.remove("fige");
  avantOuverture?.focus?.();
}

function aide(cle, s) {
  const m = MESURES.find((x) => x.cle === cle);
  if (!m) return;
  const valeurs = s.archs.filter((a) => s.res[a]).map((a) => `${ARCH[a].titre} : ${m.fmt(s.res[a])}`).join(" · ");
  $("#titre-aide").textContent = m.titre;
  $("#aide-corps").innerHTML = `<p>${esc(m.aide[0])}</p><p>${esc(m.aide[1])}</p><p class="calc">${esc(valeurs)}</p><p class="src">Calculé dans ${esc(m.aide[2])}</p>`;
  ouvrir("#aide");
}

function remplirEquipe() {
  $("#equipe-intro").textContent = `La semaine compte déjà ${contexte.nb_soutenances} soutenances, du lundi au mercredi, dans ${contexte.salles.length} salles. Une soutenance n’est possible que si un expert du sujet est libre au même moment que le tuteur.`;
  $("#equipe-liste").innerHTML = contexte.profs.map((p) => `<li><div class="nom">${esc(p.nom)}</div>
    <div class="exp">Expert : ${esc(p.expertises.join(", ") || "aucun domaine")} · au plus ${p.max_jurys} jurys</div>
    ${p.preferences.length ? `<div class="pref">Préférences privées : ${esc(p.preferences.join(" ; "))}</div>` : ""}
    ${(p.notes || []).map((n) => `<div class="pref note-privee">Note privée (seul son agent la lit) : « ${esc(n)} »</div>`).join("")}</li>`).join("");
}

// --- formulaire ----------------------------------------------------------------------------------------------------
function verrouiller(oui) {
  $("#texte").disabled = oui;
  $("#envoyer").disabled = oui;
  document.querySelectorAll(".segments button").forEach((b) => { b.disabled = oui; });
}

async function arreter() {
  essai += 1; // la demande en cours ne lancera plus rien
  $("#arreter").disabled = true;
  $("#arreter").textContent = "Arrêt…";
  session?.arreter();
  try { await post("/api/demande/arreter", {}); } catch { /* serveur injoignable : rien à arrêter */ }
  $("#arreter").hidden = true;
  if (!session) $("#compris").innerHTML = "Demande arrêtée.";
  $("#actions").hidden = false;
}

function choisirLLM(valeur) {
  llm = valeur === "faux" ? "faux" : "reel";
  document.querySelectorAll("#choix-llm button").forEach((x) => x.setAttribute("aria-checked", String(x.dataset.llm === llm)));
  const url = new URL(location.href); // garde le choix si on recharge la page
  if (llm === "faux") url.searchParams.set("llm", "faux"); else url.searchParams.delete("llm");
  history.replaceState(null, "", url);
}

async function soumettre(texte) {
  texte = texte.trim();
  if (!texte) return;
  session?.fermer();
  session = null;
  const moi = ++essai;
  verrouiller(true);
  document.body.classList.add("actif");
  $("#arreter").hidden = false;
  $("#arreter").disabled = false;
  $("#arreter").textContent = "Arrêter";
  $("#resultats").hidden = false;
  $("#bilan").hidden = true;
  $("#actions").hidden = true;
  $("#colonnes").innerHTML = "";
  $("#compris").innerHTML = "Lecture de la demande…";
  window.scrollTo({ top: 0 });
  try {
    const d = await post("/api/demande/interpreter", { texte, llm });
    if (moi !== essai) return; // arrêtée pendant la lecture de la demande
    if (d.erreur) throw new Error(d.erreur);
    const morceaux = [`<strong>${esc(d.etudiant)}</strong>`, esc(`« ${d.sujet} »`), esc(majuscule(d.domaine_label)),
      esc(majuscule(d.jour_label)), esc(`tuteur : ${court(d.tuteur_nom)}`)];
    $("#compris").innerHTML = `${morceaux.join('<span class="sep">·</span>')}${d.remarques?.length ? `<span class="remarque">${esc(d.remarques.join(" ; "))}</span>` : ""}`;
    const r = await post("/api/demande/lancer", { demande: d, archs, llm });
    if (moi !== essai) { post("/api/demande/arreter", {}); return; } // arrêtée pendant le lancement
    if (r.erreur) throw new Error(r.erreur);
    session = new Session(r.demande, r.runs, r.reference);
  } catch (e) {
    if (moi !== essai) return;
    $("#compris").innerHTML = `<span style="color:var(--rouge)">${esc(e.message || e)}</span>`;
    $("#arreter").hidden = true;
    $("#actions").hidden = false;
  }
}

function nouvelle() {
  essai += 1;
  session?.fermer();
  session = null;
  $("#arreter").hidden = true;
  document.body.classList.remove("actif");
  $("#resultats").hidden = true;
  verrouiller(false);
  $("#texte").value = "";
  $("#texte").focus();
}

function afficherExemples(items) {
  $("#exemples").innerHTML = items.map((e) => `<button type="button" class="exemple">${esc(e)}</button>`).join("");
}

async function init() {
  afficherExemples(EXEMPLES);
  $("#exemples").addEventListener("click", (e) => {
    const b = e.target.closest(".exemple");
    if (b) { $("#texte").value = b.textContent; soumettre(b.textContent); }
  });
  $("#form").addEventListener("submit", (e) => { e.preventDefault(); soumettre($("#texte").value); });
  document.querySelectorAll("#choix-archs button").forEach((b) => b.addEventListener("click", () => {
    document.querySelectorAll("#choix-archs button").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    archs = b.dataset.archs.split(",");
  }));
  document.querySelectorAll("#choix-llm button").forEach((b) => b.addEventListener("click", () => choisirLLM(b.dataset.llm)));
  choisirLLM(llm);
  $("#arreter").addEventListener("click", arreter);
  $("#nouvelle").addEventListener("click", nouvelle);
  $("#ouvrir-equipe").addEventListener("click", () => ouvrir("#equipe"));
  $("#ouvrir-comment").addEventListener("click", () => ouvrir("#comment"));
  $("#voile").addEventListener("click", fermerFeuilles);
  document.querySelectorAll("[data-fermer]").forEach((b) => b.addEventListener("click", fermerFeuilles));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") fermerFeuilles(); });
  try {
    contexte = await (await fetch("/api/demande/contexte")).json();
    $("#contexte").textContent = `Cette semaine : ${contexte.nb_soutenances} soutenances déjà prévues, ${contexte.profs.length} enseignants, ${contexte.salles.length} salles, du lundi au mercredi.`;
    remplirEquipe();
    if (contexte.exemples?.length) afficherExemples(contexte.exemples);
    if (contexte.modele) {
      $("#modele").textContent = contexte.modele;
      $('#choix-llm [data-llm="reel"]').title = `Le vrai modèle d’IA (${contexte.modele}), sur la carte graphique de ce PC`;
    }
    if (contexte.notes) $("#intro").textContent += " Certains ont aussi confié à leur agent des informations privées, absentes de l’agenda officiel.";
  } catch { /* la page reste utilisable sans le contexte */ }
  $("#texte").focus();
}

init();
