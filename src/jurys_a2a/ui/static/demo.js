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
  return `${JOURS[j] || j} ${Number(h)} h`;
}
const majuscule = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const nombre = (v) => (typeof v === "number" ? v.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : v);
async function post(url, data) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  return r.json();
}

// --- une architecture : schéma des agents et fil des messages, en direct, puis le résultat ---------------------------
const PAS = 150; // ms entre deux messages affichés : une rafale (7 appels envoyés d'un coup) se lit un par un
const commeDe = (nom) => (/^[aeiouàâéèêëîïôöûüh]/i.test(nom) ? `d’${nom}` : `de ${nom}`);
const dernier = (nom) => String(nom).split(/\s+/).pop();
const secondes = (s) => `${nombre(s < 10 ? Math.round(s * 10) / 10 : Math.round(s))} s`;
function heures(slots = [], ordre = false) { // [mar-10, mar-11] -> « mardi 10 h et 11 h » (ordre : « mardi 10 h, puis 11 h »)
  let jour = null;
  const morceaux = slots.map((s) => {
    const [j, h] = String(s).split("-");
    const t = j === jour ? `${Number(h)} h` : `${JOURS[j] || j} ${Number(h)} h`;
    jour = j;
    return t;
  });
  return ordre ? morceaux.join(", puis ") : liste(morceaux);
}

class Carte {
  constructor(arch, rid, demande) {
    this.arch = arch;
    this.rid = rid;
    this.demande = demande;
    this.noms = { orchestrateur: "Orchestrateur", salles: "Service des salles" };
    this.actif = false;
    this.fini = false;
    this.recus = 0;
    this.prepa = 0;
    this.nb = 0; // messages de la négociation, numérotés dans le fil
    this.debut = null;
    this.file = []; // événements reçus, pas encore affichés
    this.ia = {}; // agent -> décision du modèle pas encore transmise par un message
    this.choix = {}; // tuteur -> jury choisi par le modèle, valable jusqu'à un refus
    this.plan = null; // orchestrateur : sa dernière planification vient-elle du modèle ?
    this.attente = new Map(); // appels au modèle en cours -> agent
    this.parts = {}; // orchestrateur : la dernière proposition reçue par chaque enseignant (toute sa semaine)
    this.el = document.createElement("article");
    this.el.className = `arch ${arch}`;
    this.el.innerHTML = `
      <header><h2>${ARCH[arch].titre}</h2><p class="desc">${ARCH[arch].desc}</p>
        <div class="statut"><span class="txt"></span></div></header>
      <div class="scene">
        <figure class="graphe">
          <div class="cadre"></div>
          <figcaption class="legende-graphe">
            <span><i class="k ia"></i><b class="decide ia">IA</b> décidé par le modèle</span>
            <span><i class="k code"></i><b class="decide code">code</b> décidé par le code</span>
            <span>un agent qui clignote attend le modèle</span>
            <span class="faux" hidden>LLM faux : les réponses « IA » sont écrites dans le code</span>
          </figcaption>
        </figure>
        <ol class="fil" data-vide="Les agents organisent d’abord la semaine…"></ol>
      </div>
      <div class="issue attente">Résultat à venir</div>`;
    this.reseau = new Reseau($(".cadre", this.el));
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
      if (!this.fini && !this.finRecue) setTimeout(() => this.ecouter(), 800);
    };
  }

  statut(txt, etat) {
    const s = $(".statut", this.el);
    s.className = `statut ${etat || ""}`;
    $(".txt", s).textContent = txt;
  }

  tic() {
    if (this.fini || this.res) return;
    if (this.actif) {
      const qui = [...new Set(this.attente.values())].map((a) => this.nom(a));
      const ia = qui.length ? ` · le modèle réfléchit pour ${qui.length > 2 ? `${qui.length} agents` : liste(qui)}` : "";
      this.statut(`Négociation en cours · ${Math.round((Date.now() - this.debut) / 1000)} s · ${pluriel(this.nb, "message")}${ia}`, "vivant");
    } else if (this.prepa) this.statut(`Préparation de la semaine · ${this.prepa} messages`, "vivant");
  }

  nom(id) { return court(this.noms[id] || id); }

  // l'IA cite les soutenances par leur code (E04) : on affiche le nom de l'étudiant
  lisible(t) { return String(t).replace(/\bE\d{2,}\b/g, (c) => this.etudiants?.[c] || c); }

  prenom(sid) { return String(this.etudiants?.[sid] || sid || "").split(/\s+/)[0]; }

  // une ligne du fil qui n'est pas un message (dernier recours, cas signalé à un humain)
  ligne({ qui = null, ia = false, quoi = "", citation = null, alerte = false }) {
    const li = document.createElement("li");
    li.className = `ligne${alerte ? " alerte" : ""}`;
    li.innerHTML = `<p class="entete"><b>${esc(qui ? this.nom(qui) : "")}</b>${ia ? '<span class="decide ia">IA</span>' : ""}</p>
      <p class="quoi"></p>${citation ? `<p class="citation">« ${esc(this.lisible(citation))} »</p>` : ""}`;
    $(".quoi", li).textContent = quoi;
    this.ajouter(li);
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

  recevoir(ev) {
    if (ev.kind === "fin_flux") this.finRecue = true;
    else this.recus += 1;
    this.file.push(ev);
    if (!this.minuterie) this.vider();
  }

  // les événements passent un par un, dans l'ordre ; après chaque message dessiné, une courte pause
  vider() {
    this.minuterie = null;
    while (this.file.length && !this.ferme) {
      const anime = this.traiter(this.file.shift());
      if (anime && this.file.length) {
        this.minuterie = setTimeout(() => this.vider(), this.file.length > 25 ? 50 : PAS);
        return;
      }
    }
  }

  traiter(ev) {
    switch (ev.kind) {
      case "run_start": this.debuter(ev); break;
      case "phase": this.phase(ev); break;
      case "message":
        if (ev.compte === false) break;
        if (!this.actif) { this.prepa += 1; break; }
        return this.message(ev);
      case "llm_start": if (this.actif) this.reflechit(ev, true); break;
      case "llm": if (this.actif) this.reflechit(ev, false); break;
      case "demande_resultat": this.resultat(ev); break;
      case "run_end": if (ev.resultat?.erreur && !this.res) this.erreur(ev.resultat.erreur); break;
      case "fin_flux": this.terminer(); break;
      default: break;
    }
    return false;
  }

  // les agents du schéma : les enseignants (le tuteur à part), l'orchestrateur s'il existe, le service des salles
  debuter(ev) {
    const profs = ev.scenario?.profs || [];
    profs.forEach((p) => { this.noms[p.id] = p.nom; });
    this.etudiants = Object.fromEntries((ev.scenario?.soutenances || []).map((x) => [x.id, x.etudiant]));
    if (ev.mode === "faux") $(".faux", this.el).hidden = false;
    const agents = profs.map((p) => {
      const tuteur = p.id === this.demande.tuteur;
      return { id: p.id, role: tuteur ? "tuteur" : "prof", ini: initiales(p.nom), nom: dernier(p.nom), sous: tuteur ? "tuteur" : "" };
    });
    if (this.arch === "orchestrateur") agents.push({ id: "orchestrateur", role: "orch", ini: "Orch.", nom: "Orchestrateur" });
    agents.push({ id: "salles", role: "salles", ini: "Salles", nom: "Service des salles" });
    this.reseau.construire(agents);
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
      this.ligne({ qui: ev.prof, ia: true, quoi: `Relit ses notes privées et se libère exceptionnellement : ${heures(ev.creneaux || [])}.`, citation: ev.motif || null });
      return;
    }
    if (ev.nom === "relais") {
      this.note(`${this.nom(ev.prof)} est expert et libre, mais a déjà son maximum de jurys : il demande directement à ses collègues de le remplacer dans un de ses jurys.`);
      return;
    }
    if (ev.nom === "dernier recours") { this.note("Aucun jury possible avec les agendas officiels : l’orchestrateur demande qui peut se libérer."); return; }
    if (ev.nom === "escalade") this.ligne({ qui: ev.par, quoi: "Aucun jury complet trouvé : le cas est signalé à un humain.", alerte: true });
    else if (ev.nom === "maintien") this.note("Objection notée, mais aucune autre solution : le jury est maintenu.");
    else if (ev.nom === "réparation") {
      this.plan = { ia: false }; // le déplacement est calculé par le code, sans le modèle
      this.note("Plus de place : le code de l’orchestrateur déplace une autre soutenance pour libérer un juré.");
    } else if (ev.nom === "correction") this.note("Conflit détecté : l’orchestrateur replanifie.");
    else if (ev.nom === "erreur") this.erreur(ev.detail);
  }

  // un agent interroge le modèle (début), puis reçoit sa réponse (fin) : elle partira dans son prochain message
  reflechit(ev, debut) {
    this.reseau.pense(ev.agent, debut ? 1 : -1);
    if (debut) { this.attente.set(ev.id, ev.agent); this.tic(); return; }
    this.attente.delete(ev.id);
    this.tic();
    const r = ev.reponse || {};
    if (ev.repli) {
      this.note(`Réponse du modèle inutilisable pour ${this.nom(ev.agent)} : le code applique sa propre réponse.`);
      return;
    }
    if (ev.decision === "choix_jury") this.choix[ev.agent] = { duree: ev.duree_s, motif: r.motif || null };
    else if (ev.decision === "planifier") {
      this.plan = { ia: true, duree: ev.duree_s, motif: r.motif || (r.affectations || []).map((a) => a.motif).find(Boolean) || null };
    } else {
      const p = this.ia[ev.agent] || { duree: 0 };
      p.duree += ev.duree_s || 0;
      this.ia[ev.agent] = p;
    }
  }

  // qui a décidé du contenu de ce message : le modèle (et en combien de temps) ou le code ?
  decideur(m) {
    if (["candidature", "declin", "avis", "assouplissement", "relais_accepte", "relais_refuse"].includes(m.type)) {
      const p = this.ia[m.de];
      delete this.ia[m.de];
      return p ? { ia: true, duree: p.duree } : { ia: false };
    }
    const d = m.type === "attribution" ? this.choix[m.de] : m.type === "proposition" ? this.plan : null;
    if (!d || d.ia === false) return { ia: false };
    const premier = !d.montre; // la raison et la durée ne sont écrites qu'une fois
    d.montre = true;
    return { ia: true, duree: premier ? d.duree : null, motif: premier ? d.motif : null };
  }

  // un message réel, tel qu'il circule : une ligne dans le fil, un point sur le schéma
  message(m) {
    const dec = this.decideur(m);
    if (m.type === "appel_candidatures") delete this.choix[m.de]; // nouveau tour : le choix précédent ne vaut plus
    if (m.type === "refus") delete this.choix[m.a]; // option suivante : prise par le code, dans l'ordre
    if (m.type === "proposition") this.parts[m.a] = m.contenu?.part || [];
    this.nb += 1;
    const { quoi, detail = null, citation = null, alerte = false } = this.dire(m, dec);
    const li = document.createElement("li");
    li.className = `msg${m.type === "ack" ? " ack" : ""}${alerte ? " alerte" : ""}`;
    const tag = dec.ia ? `IA${dec.duree ? ` · ${secondes(dec.duree)}` : ""}` : "code";
    const aide = dec.ia ? "Le contenu de ce message a été décidé par le modèle d’IA" : "Le contenu de ce message a été décidé par le code, sans le modèle";
    li.innerHTML = `<p class="entete"><b>${esc(this.nom(m.de))}</b><span class="vers">→</span><b>${esc(this.nom(m.a))}</b>
      <span class="decide ${dec.ia ? "ia" : "code"}" title="${aide}">${esc(tag)}</span><span class="num" title="Message n° ${this.nb}">${this.nb}</span></p>
      <p class="quoi"></p>`;
    $(".quoi", li).textContent = quoi;
    if (detail) {
      const p = document.createElement("p");
      p.className = "detail";
      p.textContent = detail;
      li.append(p);
    }
    const cit = dec.motif || citation;
    if (cit) {
      const p = document.createElement("p");
      p.className = "citation";
      p.textContent = `« ${this.lisible(cit)} »`;
      li.append(p);
    }
    this.ajouter(li);
    this.reseau.message(m.de, m.a, dec.ia);
    this.reseau.marque(m.de, dec.ia ? "ia" : "code");
    this.etatSchema(m);
    this.tic();
    return true;
  }

  // ce que dit un message, en une phrase, du point de vue de l'expéditeur
  dire(m, dec) {
    const c = m.contenu || {};
    const sid = typeof c.soutenance === "object" ? c.soutenance?.id : c.soutenance;
    const d = commeDe(this.prenom(sid));
    switch (m.type) {
      case "creneaux_libres": return { quoi: "Quels créneaux ont encore une salle libre ?" };
      case "salles_libres": {
        const n = (c.creneaux || []).length;
        return { quoi: `${n} créneau${n > 1 ? "x ont" : " a"} encore une salle libre.` };
      }
      case "appel_candidatures":
        return { quoi: `${(c.tour || 1) > 1 ? `Relance, tour ${c.tour} : qui` : "Qui"} peut être juré ${d} ? Créneaux possibles : ${heures(c.creneaux_envisages)}.` };
      case "candidature": return { quoi: `Je me propose : ${heures(c.creneaux, true)}.`, citation: c.motif };
      case "declin": return dec.ia ? { quoi: "Je ne me propose pas.", citation: c.motif } : { quoi: `Je ne me propose pas : ${c.motif || "pas disponible"}.` };
      case "reservation_salle": return { quoi: `Une salle pour ${this.prenom(sid)}, ${creneau(c.slot)}, s’il vous plaît.` };
      case "salle_reservee": return { quoi: `C’est réservé : ${c.nom_salle || c.salle}.` };
      case "salle_indisponible": return { quoi: "Plus aucune salle libre à ce créneau.", alerte: true };
      case "liberation_salle": return { quoi: `Je libère la salle ${d}.` };
      case "attribution": return { quoi: `Tu es juré ${d}, ${creneau(c.slot)}, avec ${this.nom(c.co_jure)}.` };
      case "acceptation": return { quoi: `J’accepte : ${creneau(c.slot)}.` };
      case "refus": return { quoi: `Je refuse : ${c.motif || "plus disponible"}.`, alerte: true };
      case "annulation": return { quoi: `J’annule ton jury ${d}.` };
      case "ack": return { quoi: "Bien reçu." };
      case "signalement_imprevu":
        if (c.type === "soutenance_ajoutee") return { quoi: `Nouvelle soutenance à organiser : ${this.demande.etudiant}${this.demande.jour ? `, ${this.demande.jour_label}` : ""}.` };
        return { quoi: c.detail || m.resume };
      case "proposition": { // l'orchestrateur envoie à chacun sa part du planning : les journées qui changent
        const { principal, reste } = this.part(c.part);
        return { quoi: `${(c.tour || 1) > 1 ? "Nouvelle proposition" : "Proposition"} à relire : ${principal}.`,
          detail: !reste.length ? null : c.jours?.length
            ? `Le reste du ${liste(c.jours.map((j) => JOURS[j] || j))} de ${this.nom(m.a)} est aussi à relire : ${reste.join(", ")}.`
            : `Toute la semaine de ${this.nom(m.a)} est à relire, y compris ce qui était déjà prévu : ${reste.join(", ")}.` };
      }
      case "avis": {
        if (c.accepte) return { quoi: "D’accord." };
        const part = this.parts[m.de] || [];
        const quoi = (c.objections || []).map((o) => {
          const x = part.find((y) => y.slot === o.creneau && y.role === "jure");
          if (!x) return creneau(o.creneau);
          const deja = x.soutenance !== this.sid() ? ", soutenance déjà prévue" : "";
          return `${creneau(o.creneau)} (juré ${commeDe(this.prenom(x.soutenance))}${deja})`;
        });
        return { quoi: `Je ne suis pas d’accord pour ${liste(quoi) || "un de mes jurys"}.`,
          citation: (c.objections || []).map((x) => x.motif).filter(Boolean).join(" ; ") || null, alerte: true };
      }
      case "planning_final": return { quoi: `Planning définitif : ${this.part(c.part).principal}.` };
      case "reservation_lot": return { quoi: `Je réserve les salles de ${pluriel((c.affectations || []).length, "soutenance")}.` };
      case "salles_reservees": {
        const n = Object.values(c.salles || {}).filter(Boolean).length;
        return { quoi: `${n} salle${n > 1 ? "s" : ""} réservée${n > 1 ? "s" : ""}.` };
      }
      case "demande_relais":
        return { quoi: `J’ai déjà mon maximum de jurys. Peux-tu me remplacer comme juré ${d}, ${creneau(c.slot)} ? Je pourrais alors être l’expert ${commeDe(this.prenom(this.sid()))}.` };
      case "relais_accepte": return { quoi: `Oui, je te remplace comme juré ${d}, ${creneau(c.slot)}.`, citation: c.motif };
      case "relais_refuse":
        return dec.ia ? { quoi: "Non, je ne peux pas te remplacer.", citation: c.motif } : { quoi: `Non : ${c.motif || "pas possible"}.` };
      case "changement_jure": return { quoi: `${this.nom(c.entrant)} me remplace comme juré ${d}, ${creneau(c.slot)}. C’est bon pour toi ?` };
      case "changement_accepte": return { quoi: `C’est noté : ${this.nom(c.entrant)} remplace ${this.nom(c.sortant)} comme juré ${d}.` };
      case "changement_refuse": return { quoi: `Pas possible : ${c.motif || "le jury a changé"}.`, alerte: true };
      case "demande_assouplissement": return { quoi: `Aucun jury possible : peux-tu te libérer ${heures(c.creneaux)} ?` };
      case "assouplissement":
        return (c.creneaux || []).length ? { quoi: `Oui, je me libère : ${heures(c.creneaux)}.` } : { quoi: "Non, je ne peux pas me libérer." };
      default: return { quoi: m.resume || m.type };
    }
  }

  // la part d'un enseignant dans une proposition ou un planning : ce qui touche la nouvelle soutenance
  // principal : ce qui touche la nouvelle soutenance ; reste : le reste de sa semaine (déjà prévu, ou déplacé)
  part(part = []) {
    const sid = this.sid();
    const role = (x) => `${x.role === "tuteur" ? "tuteur" : "juré"} ${commeDe(this.prenom(x.soutenance))}`;
    const mien = part.filter((x) => x.soutenance === sid);
    const reste = part.filter((x) => x.soutenance !== sid).sort((a, b) => a.slot.localeCompare(b.slot)).map((x) => `${role(x)} ${creneau(x.slot)}`);
    const principal = mien.length ? mien.map((x) => `tu es ${x.role === "tuteur" ? "le tuteur" : "juré"} ${commeDe(this.prenom(sid))}, ${creneau(x.slot)}`).join(" ; ")
      : part.length ? "ton planning change (une autre soutenance est déplacée)" : "tu n’as plus de jury";
    return { principal, reste };
  }

  // sous le nom de chaque agent du schéma : ce qu'il vient de répondre
  etatSchema(m) {
    const R = this.reseau, c = m.contenu || {};
    switch (m.type) {
      case "appel_candidatures": R.etat(m.a, "", null); break;
      case "candidature": R.etat(m.de, "se propose", "candidat"); break;
      case "declin": R.etat(m.de, "décline", "decline"); break;
      case "acceptation": R.etat(m.de, "accepte", "candidat"); break;
      case "refus": R.etat(m.de, "refuse", "objecte"); break;
      case "proposition": R.etat(m.a, "relit", null); break;
      case "demande_relais": R.etat(m.a, "", null); break;
      case "relais_accepte": R.etat(m.de, "peut remplacer", "candidat"); break;
      case "relais_refuse": R.etat(m.de, "ne peut pas", "decline"); break;
      case "avis": R.etat(m.de, c.accepte ? "d’accord" : "objecte", c.accepte ? "accord" : "objecte"); break;
      case "salle_reservee": R.etat("salles", c.nom_salle || c.salle || "", null); break;
      default: break;
    }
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
      const depl = r.deplacees?.length ? ` ${r.deplacees.length} autre${r.deplacees.length > 1 ? "s" : ""} soutenance${r.deplacees.length > 1 ? "s" : ""} modifiée${r.deplacees.length > 1 ? "s" : ""} pour faire de la place.` : "";
      s.className = "issue ok";
      s.innerHTML = `<p class="label">Soutenance organisée</p><p class="quand">${esc(majuscule(creneau(r.slot)))}</p>
        <p class="ou">${esc(r.salle || "")}</p><p class="jury">Jury : ${esc(liste(jury))}. ${esc(prefs)}${esc(depl)}${esc(lib)}</p>`;
      this.statut(`Terminé en ${nombre(r.duree_s)} s · ${pluriel(this.nb, "message")}`, "fini");
      (r.jury || []).forEach((j) => this.reseau.etat(j.id, "juré", "jure"));
      if (r.salle) this.reseau.etat("salles", r.salle, null);
    } else {
      s.className = "issue ko";
      s.innerHTML = `<p class="label">Pas de solution</p><p class="quand">Signalée à un humain</p><p class="jury">${esc(this.explication(r.diagnostic))}</p>`;
      this.statut(`Terminé en ${nombre(r.duree_s)} s, sans solution`, "echec");
    }
    this.reseau.finir();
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
    this.reseau.calme();
    session?.resultat(this.arch, null, "erreur");
  }

  terminer() {
    this.fini = true;
    clearInterval(this.minuteur);
    this.es?.close();
    if (!this.res && !this.$issue.classList.contains("ko")) this.erreur("L’exécution s’est arrêtée sans résultat.");
  }

  fermer() {
    this.fini = true;
    this.ferme = true;
    clearInterval(this.minuteur);
    clearTimeout(this.minuterie);
    this.file = [];
    this.es?.close();
    this.reseau.arreter();
  }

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
  { cle: "deplacees", titre: "Autres soutenances modifiées", fmt: (r) => nombre(r.deplacees.length), val: (r) => r.deplacees.length, mieux: "bas",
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
    b.innerHTML = `<h2>Bilan de la demande</h2><p class="phrase">${esc(this.phrase())}</p>
      ${ok.length ? this.sansIA() : ""}${legende}
      <div class="tuiles">${tuiles.join("")}</div>
      ${ok.length ? this.tableau() : ""}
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

  // ce qu'aurait fait un solveur exact sans IA, avec le seul agenda officiel, face à ce qu'ont trouvé les agents
  sansIA() {
    const r = this.reference;
    if (!r || r.erreur) return "";
    if (!r.placee) {
      return `<div class="sans-ia"><h2>Et un solveur, sans IA ?</h2><p>Avec le seul agenda officiel de l’école, un solveur exact (OR-Tools) ne trouve aucune solution.</p></div>`;
    }
    const jury = liste((r.jury || []).map((j) => court(j.nom)));
    const choix = `<p>Un solveur exact (OR-Tools) ne connaît que l’agenda officiel de l’école. En moins d’une seconde, il aurait choisi <b>${esc(creneau(r.slot))}</b>, avec ${esc(jury)}.</p>`;
    const v = r.notes_violees || [];
    if (!v.length) {
      const fin = r.notes_concernees?.length
        ? "Par chance, ce choix respecte aussi les notes privées des enseignants."
        : "Ici, aucun enseignant n’a confié d’information privée qui touche cette soutenance : l’agenda officiel suffit, et le solveur fait aussi bien, plus vite. Les agents font la différence quand un enseignant sait quelque chose que l’agenda ne dit pas.";
      return `<div class="sans-ia"><h2>Et un solveur, sans IA ?</h2>${choix}<p>${fin}</p></div>`;
    }
    const raisons = v.map((x) => `<li><b>${esc(court(x.nom))}</b> l’avait confié à son seul agent : <i>« ${esc(x.note)} »</i></li>`).join("");
    const agents = this.ok.filter((a) => this.res[a].placee);
    const ignorent = agents.filter((a) => (this.res[a].notes_violees || []).length);
    const cette = v.length > 1 ? "ces notes" : "cette note";
    let suite = "";
    if (agents.length && !ignorent.length) {
      const qui = agents.length > 1 ? "Les deux solutions trouvées par les agents respectent" : `La solution trouvée avec ${NOM[agents[0]]} respecte`;
      suite = `<p class="ok">${qui} ${cette} : l’agent de l’enseignant la lit avec son modèle d’IA et refuse ce qu’elle interdit, sans la dévoiler à personne.</p>`;
    } else if (ignorent.length) {
      suite = `<p>Attention : ${liste(ignorent.map((a) => NOM[a]))} ${ignorent.length > 1 ? "l’ont" : "l’a"} ignorée aussi (voir le tableau ci-dessous).</p>`;
    }
    return `<div class="sans-ia faux"><h2>Un solveur sans IA se serait trompé</h2>${choix}
      <p class="ko">Impossible en réalité :</p><ul>${raisons}</ul>${suite}</div>`;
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

async function soumettre(texte, { relais = false } = {}) {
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
    const remarques = [...(d.remarques || []), ...(relais ? ["pair-à-pair : échanges entre collègues autorisés"] : [])];
    $("#compris").innerHTML = `${morceaux.join('<span class="sep">·</span>')}${remarques.length ? `<span class="remarque">${esc(remarques.join(" ; "))}</span>` : ""}`;
    const r = await post("/api/demande/lancer", { demande: d, archs, llm, relais });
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
  $("#exemples").innerHTML = items.map((e) => {
    const x = typeof e === "string" ? { texte: e } : e;
    const relais = x.relais ? ' data-relais="1" title="Pair-à-pair avec échanges entre collègues : un expert qui a son maximum de jurys peut demander à un collègue de le remplacer"' : "";
    return `<button type="button" class="exemple" data-texte="${esc(x.texte)}"${relais}>${esc(x.libelle || x.texte)}</button>`;
  }).join("");
}

async function init() {
  afficherExemples(EXEMPLES);
  $("#exemples").addEventListener("click", (e) => {
    const b = e.target.closest(".exemple");
    if (b) { $("#texte").value = b.dataset.texte; soumettre(b.dataset.texte, { relais: b.dataset.relais === "1" }); }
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
  $("#ouvrir-comment").addEventListener("click", () => ouvrir("#comment"));
  $("#voile").addEventListener("click", fermerFeuilles);
  document.querySelectorAll("[data-fermer]").forEach((b) => b.addEventListener("click", fermerFeuilles));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") fermerFeuilles(); });
  try {
    contexte = await (await fetch("/api/demande/contexte")).json();
    $("#contexte").textContent = `Cette semaine : ${contexte.nb_soutenances} soutenances déjà prévues, ${contexte.profs.length} enseignants, ${contexte.salles.length} salles, du lundi au mercredi.`;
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
