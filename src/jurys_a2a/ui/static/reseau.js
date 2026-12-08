"use strict";
/* Schéma des agents, en direct, à côté du fil des messages.
   Les collègues forment un cercle. Le tuteur de l'étudiant est sorti du cercle, à gauche (sa place reste vide), avec le
   service des salles en dessous. L'orchestrateur, quand il existe, est au centre.
   Chaque message A2A est un point qui va de l'expéditeur au destinataire : trait épais de la couleur de l'architecture
   quand son contenu a été décidé par le modèle (IA), trait fin gris quand c'est le code qui a décidé. Un agent qui attend
   la réponse du modèle porte l'étiquette « IA » et clignote ; un agent qui répond par une règle du code affiche « code »
   un court instant. Entre deux agents qui se sont parlé, un trait léger reste : à la fin, on voit qui a parlé à qui. */

const SVG_NS = "http://www.w3.org/2000/svg";
const MOUVEMENT = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const ETATS = ["candidat", "decline", "jure", "objecte", "accord"];

function svgEl(tag, attrs = {}, parent = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.append(el);
  return el;
}

class Reseau {
  constructor(cadre) {
    this.cadre = cadre;
    this.svg = svgEl("svg", { role: "img", "aria-label": "Schéma des agents : chaque point est un message envoyé par un agent à un autre" }, cadre);
    this.gTraces = svgEl("g", { class: "traces" }, this.svg);
    this.gFleches = svgEl("g", { class: "fleches" }, this.svg);
    this.gNoeuds = svgEl("g", { class: "noeuds" }, this.svg);
    this.noeuds = {};
    this.collegues = [];
    this.traces = new Map();
    this.paquets = [];
    this.anim = null;
    this.ro = new ResizeObserver(() => this.disposer());
    this.ro.observe(cadre);
  }

  // agents : [{id, role: tuteur|prof|orch|salles, ini, nom, sous}]
  construire(agents) {
    this.gNoeuds.innerHTML = "";
    this.noeuds = {};
    agents.forEach((a) => this.creer(a));
    this.tuteur = agents.find((a) => a.role === "tuteur")?.id;
    this.collegues = agents.filter((a) => a.role === "prof").map((a) => a.id);
    this.disposer();
  }

  creer({ id, role, ini, nom, sous = "" }) {
    const g = svgEl("g", { class: `n ${role}` }, this.gNoeuds);
    const halo = svgEl("circle", { class: "halo" }, g);
    const forme = svgEl(role === "salles" ? "rect" : "circle", { class: "forme" }, g);
    const tIni = svgEl("text", { class: "ini" }, g);
    tIni.textContent = ini;
    const tNom = svgEl("text", { class: "nom" }, g);
    tNom.textContent = nom;
    const tSous = svgEl("text", { class: "sous" }, g);
    tSous.textContent = sous;
    const badge = svgEl("g", { class: "badge" }, g);
    const bFond = svgEl("rect", { height: 15 }, badge);
    const bTxt = svgEl("text", { y: 11 }, badge);
    this.noeuds[id] = { id, role, g, halo, forme, tIni, tNom, tSous, badge, bFond, bTxt, sous0: sous, x: 0, y: 0, r: 18, pensees: 0 };
  }

  // positions recalculées à la taille réelle du cadre : 1 unité = 1 pixel, les textes gardent leur taille
  disposer() {
    const w = Math.max(280, this.cadre.clientWidth);
    const h = Math.max(220, this.cadre.clientHeight);
    this.svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const r = Math.max(14, Math.min(20, Math.min(w, h) / 15));
    const gauche = Math.max(100, Math.min(150, w * 0.25)); // la colonne du tuteur et des salles
    const cx = gauche + (w - gauche) / 2;
    const cy = h / 2 - 4;
    const rx = Math.max(50, (w - gauche) / 2 - r - 42); // place pour l'étiquette à droite
    const ry = Math.max(40, h / 2 - r - 34);
    // une place par enseignant sur le cercle ; celle de gauche reste vide : le tuteur en est sorti
    const places = this.collegues.length + 1;
    this.collegues.forEach((id, i) => {
      const a = Math.PI + ((i + 1) * 2 * Math.PI) / places;
      this.placer(id, cx + rx * Math.cos(a), cy + ry * Math.sin(a), r, Math.sin(a) < -0.01);
    });
    const xg = gauche / 2;
    this.placer(this.tuteur, xg, cy, r * 1.25);
    this.placer("orchestrateur", cx, cy, r * 1.4);
    this.placer("salles", xg, Math.min(h - 34, cy + ry * 0.85 + 14), r);
    for (const t of this.traces.values()) this.tracer(t);
  }

  // haut : agent de la moitié haute du cercle, nom écrit au-dessus (les traits venus du centre ne le barrent pas)
  placer(id, x, y, r, haut = false) {
    const n = this.noeuds[id];
    if (!n) return;
    Object.assign(n, { x, y, r });
    n.g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    let bas = r;
    if (n.role === "salles") {
      const lw = Math.max(50, r * 2.9), lh = r * 1.5;
      n.r = lw / 2.4; // pour arrêter les traits au bord du rectangle (à peu près)
      Object.entries({ x: -lw / 2, y: -lh / 2, width: lw, height: lh }).forEach(([k, v]) => n.forme.setAttribute(k, v.toFixed(1)));
      bas = lh / 2;
    } else {
      n.forme.setAttribute("r", r.toFixed(1));
      n.halo.setAttribute("r", (r + 5).toFixed(1));
    }
    n.tNom.setAttribute("y", (haut ? -bas - 19 : bas + 13).toFixed(1));
    n.tSous.setAttribute("y", (haut ? -bas - 7 : bas + 25).toFixed(1));
    const droite = n.role === "salles" ? Number(n.forme.getAttribute("width")) / 2 : r;
    n.badge.setAttribute("transform", `translate(${(droite + 4).toFixed(1)} -7.5)`);
  }

  // l'étiquette au-dessus d'un agent : « IA » (il attend le modèle, ou transmet sa décision) ou « code »
  etiquette(n, quoi) {
    n.g.classList.toggle("b-ia", quoi === "ia");
    n.g.classList.toggle("b-code", quoi === "code");
    if (!quoi) return;
    const lw = quoi === "ia" ? 22 : 34;
    n.bTxt.textContent = quoi === "ia" ? "IA" : "code";
    n.bFond.setAttribute("width", lw);
    n.bTxt.setAttribute("x", lw / 2);
  }

  pense(id, delta) {
    const n = this.noeuds[id];
    if (!n) return;
    n.pensees = Math.max(0, n.pensees + delta);
    const oui = n.pensees > 0;
    n.g.classList.toggle("pense", oui);
    clearTimeout(n.tBadge);
    if (oui) this.etiquette(n, "ia");
    else n.tBadge = setTimeout(() => this.etiquette(n, null), 1500);
  }

  marque(id, quoi) {
    const n = this.noeuds[id];
    if (!n || n.pensees > 0) return; // il attend encore le modèle : l'étiquette « IA » reste
    clearTimeout(n.tBadge);
    this.etiquette(n, quoi);
    n.tBadge = setTimeout(() => this.etiquette(n, null), quoi === "ia" ? 1500 : 1100);
  }

  calme() {
    Object.values(this.noeuds).forEach((n) => { n.pensees = 0; n.g.classList.remove("pense"); this.etiquette(n, null); });
  }

  // ce que l'agent a répondu (se propose, décline, juré…), écrit sous son nom
  etat(id, sous, classe = null) {
    const n = this.noeuds[id];
    if (!n) return;
    if (n.role === "prof" || n.role === "salles") n.tSous.textContent = sous || "";
    ETATS.forEach((c) => n.g.classList.toggle(c, c === classe));
  }

  // fin de la négociation : les agents qui n'ont pas de rôle dans le résultat s'effacent un peu
  finir() { this.svg.classList.add("fini"); this.calme(); }

  message(de, a, ia) {
    const A = this.noeuds[de], B = this.noeuds[a];
    if (!A || !B) return;
    this.trace(de, a);
    A.g.classList.add("parle");
    clearTimeout(A.tParle);
    A.tParle = setTimeout(() => A.g.classList.remove("parle"), 500);
    if (this.paquets.length > 60) return;
    const p = {
      A, B, t0: performance.now(), duree: MOUVEMENT ? 700 : 0,
      ligne: svgEl("line", { class: `fleche ${ia ? "ia" : "code"}` }, this.gFleches),
      point: svgEl("circle", { class: `paquet ${ia ? "ia" : "code"}`, r: ia ? 4.5 : 3.5 }, this.gFleches),
    };
    this.paquets.push(p);
    if (!this.anim) this.anim = requestAnimationFrame((t) => this.image(t));
  }

  bouts(A, B) {
    const dx = B.x - A.x, dy = B.y - A.y;
    const L = Math.hypot(dx, dy) || 1;
    const ux = dx / L, uy = dy / L;
    return [A.x + ux * (A.r + 3), A.y + uy * (A.r + 3), B.x - ux * (B.r + 4), B.y - uy * (B.r + 4)];
  }

  image(t) {
    this.anim = null;
    this.paquets = this.paquets.filter((p) => {
      const [x1, y1, x2, y2] = this.bouts(p.A, p.B);
      const f = p.duree ? Math.min(1, Math.max(0, (t - p.t0) / p.duree)) : 1;
      const e = f < 0.5 ? 2 * f * f : 1 - ((-2 * f + 2) ** 2) / 2;
      const x = x1 + (x2 - x1) * e, y = y1 + (y2 - y1) * e;
      Object.entries({ x1, y1, x2: x, y2: y }).forEach(([k, v]) => p.ligne.setAttribute(k, v.toFixed(1)));
      p.point.setAttribute("cx", x.toFixed(1));
      p.point.setAttribute("cy", y.toFixed(1));
      if (f < 1) return true;
      p.point.remove();
      p.ligne.classList.add("efface");
      setTimeout(() => p.ligne.remove(), 1000);
      p.B.g.classList.add("recoit");
      clearTimeout(p.B.tRecoit);
      p.B.tRecoit = setTimeout(() => p.B.g.classList.remove("recoit"), 400);
      return false;
    });
    if (this.paquets.length) this.anim = requestAnimationFrame((t2) => this.image(t2));
  }

  trace(a, b) {
    const cle = [a, b].sort().join("|");
    let t = this.traces.get(cle);
    if (!t) {
      t = { a, b, n: 0, el: svgEl("line", { class: "trace" }, this.gTraces) };
      this.traces.set(cle, t);
    }
    t.n += 1;
    this.tracer(t);
  }

  tracer(t) {
    const A = this.noeuds[t.a], B = this.noeuds[t.b];
    if (!A || !B) return;
    const [x1, y1, x2, y2] = this.bouts(A, B);
    Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => t.el.setAttribute(k, v.toFixed(1)));
    t.el.setAttribute("stroke-width", Math.min(4, 0.8 + t.n * 0.4).toFixed(1));
  }

  // arrêt (fin, arrêt demandé, nouvelle demande) : plus d'animation ; le schéma reste affiché
  arreter() {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = null;
    this.paquets.forEach((p) => { p.point.remove(); p.ligne.remove(); });
    this.paquets = [];
    this.calme();
  }
}
