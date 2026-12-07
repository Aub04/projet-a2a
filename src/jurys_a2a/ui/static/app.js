/* Labo des jurys A2A : interface (vanilla JS + SVG, aucune bibliothèque externe).
 *
 * Organisation :
 *   - RunView  : rendu d'une exécution à partir de ses événements (cercle des agents, mesures, planning, journal) ;
 *   - Player   : rejoue des traces enregistrées en respectant le temps (replay et duel) ;
 *   - Direct, Comparer, Campagne : contrôleurs des onglets.
 * Les événements viennent du flux SSE (direct) ou de /api/runs/<id>/trace (replay). Même rendu dans les deux cas.
 */
'use strict';

/* ================================ utilitaires ================================ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SVGNS = 'http://www.w3.org/2000/svg';
// petite flèche au trait (remplace le caractère « → » : aucune icône Unicode dans l'interface)
const FLECHE = '<svg class="ico-fleche" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 8h11M9 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function nf(x, d = 0) {
  if (x === null || x === undefined || Number.isNaN(Number(x))) return 'n/d';
  return Number(x).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function duree(s) {
  if (s === null || s === undefined) return 'n/d';
  if (s < 60) return `${nf(s, 1)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
}
function pct(x) { return x === null || x === undefined ? 'n/d' : `${nf(100 * x, 0)} %`; }
function svg(tag, attrs = {}, parent = null) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.appendChild(el);
  return el;
}
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  let data = null;
  try { data = await r.json(); } catch (e) { data = null; }
  if (!r.ok) throw new Error((data && data.erreur) || `erreur HTTP ${r.status}`);
  return data;
}
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = '0'; }, 4200);
  setTimeout(() => t.remove(), 4700);
}
function throttle(fn, ms) {
  let pending = false;
  return (...args) => {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; fn(...args); }, ms);
  };
}

/* ================================ vocabulaire ================================ */
const META = {
  domaines: { ia: 'IA', data: 'data', cyber: 'cybersécurité', reseaux: 'réseaux', web: 'développement web',
    embarque: 'systèmes embarqués', logiciel: 'génie logiciel', systemes: 'systèmes et cloud' },
  jours: { lun: 'lundi', mar: 'mardi', mer: 'mercredi', jeu: 'jeudi', ven: 'vendredi' },
  expert_min: 4,
};
const COULEUR_DOMAINE = { ia: '#f472b6', data: '#38bdf8', cyber: '#f87171', reseaux: '#fbbf24', web: '#34d399',
  embarque: '#fb923c', logiciel: '#a78bfa', systemes: '#22d3ee' };
const ARCH_LABEL = { p2p: 'Pair-à-pair', orchestrateur: 'Orchestrateur', glouton: 'Glouton (sans IA)', solveur: 'Solveur exact (sans IA)' };
const DECISION_LABEL = { candidature: 'Candidater à un jury', choix_jury: 'Choisir le binôme du jury',
  revue_planning: 'Relire sa partie du planning', planifier: 'Construire le planning' };
const SPLIT_LABEL = { demo: 'Démo (vitrine)', dev: 'Mise au point (dev)', test: 'Test (figés, campagne)' };

const FAMILLES = [
  { id: 'appel', label: 'Appels et candidatures', hex: '#38bdf8',
    desc: 'Un tuteur cherche des jurés et les collègues se proposent ; ou l\'orchestrateur collecte les informations.',
    types: ['appel_candidatures', 'candidature', 'declin', 'demande_infos', 'infos', 'creneaux_libres'] },
  { id: 'accord', label: 'Attributions et accords', hex: '#34d399',
    desc: 'Un jury est attribué et confirmé, ou le planning final est envoyé.',
    types: ['attribution', 'acceptation', 'planning_final', 'ack'] },
  { id: 'refus', label: 'Refus et annulations', hex: '#f87171',
    desc: 'Un juré refuse (pris entre-temps), une attribution est annulée, un enseignant se désiste.',
    types: ['refus', 'annulation', 'desistement', 'erreur'] },
  { id: 'prop', label: 'Propositions et avis', hex: '#a78bfa',
    desc: 'L\'orchestrateur propose une partie du planning ; l\'agent accepte ou objecte.',
    types: ['proposition', 'avis', 'signalement_imprevu'] },
  { id: 'salles', label: 'Service des salles', hex: '#fbbf24',
    desc: 'Réservation et libération des salles.',
    types: ['reservation_salle', 'salle_reservee', 'salle_indisponible', 'liberation_salle', 'salle_annulee',
      'salles_libres', 'etat_salles', 'salles_etat', 'reservation_lot', 'salles_reservees'] },
  { id: 'systeme', label: 'Système', hex: '#94a3b8',
    desc: 'Messages de l\'horloge de la simulation et annonces d\'imprévus (non comptés dans le coût).',
    types: ['imprevu', 'demarrer'] },
];
const TYPE_FAMILLE = {};
FAMILLES.forEach((f) => f.types.forEach((t) => { TYPE_FAMILLE[t] = f; }));
const famille = (type) => TYPE_FAMILLE[type] || FAMILLES[FAMILLES.length - 1];

const MESURES = [
  { k: 'placees', titre: 'Soutenances placées', span2: true,
    aide: 'Soutenances qui ont un jury, un créneau et une salle. Le trait jaune marque l\'optimum : le maximum possible, calculé par le solveur exact.' },
  { k: 'violations', titre: 'Règles violées',
    aide: 'Règles dures non respectées (jury sans expert, enseignant à deux endroits, salle double...). Le code les empêche : 0 attendu.' },
  { k: 'prefs', titre: 'Préférences respectées',
    aide: 'Pour chaque enseignant qui a des préférences mesurables (matin, demi-journée évitée, maximum par jour, enchaîner), part de ses jurys qui les respectent ; moyenne sur les enseignants.' },
  { k: 'charge', titre: 'Équilibre de charge',
    aide: 'Écart-type du taux de charge (jurys / maximum) entre enseignants. Plus c\'est bas, plus le travail est réparti équitablement.' },
  { k: 'messages', titre: 'Messages A2A',
    aide: 'Messages échangés entre agents par le protocole A2A (requêtes et réponses). Les messages du système ne sont pas comptés. C\'est le coût de coordination.' },
  { k: 'llm', titre: 'Appels au LLM',
    aide: 'Décisions prises par le modèle qwen3:8b, et tokens traités (entrée + sortie). C\'est le coût de calcul.' },
  { k: 'temps', titre: 'Temps écoulé', aide: 'Durée réelle de l\'exécution depuis le lancement.' },
  { k: 'revele', titre: 'Infos privées révélées', span2: true,
    aide: "Créneaux libres et préférences qu’un agent a dû dévoiler à d’autres agents (informations distinctes), et copies reçues par d’autres agents : une information envoyée à 7 collègues compte 7 fois. Mesure de confidentialité : moins, c’est mieux." },
];

function nomCourt(nom) {
  const mots = String(nom || '').split(/\s+/).filter((m) => !['Mme', 'M.', 'Mlle', 'Dr', 'Pr'].includes(m));
  if (mots.length < 2) return mots.join(' ') || nom;
  return `${mots[0][0]}. ${mots.slice(1).join(' ')}`;
}
function initiales(nom) {
  const mots = String(nom || '?').split(/\s+/).filter((m) => !['Mme', 'M.', 'Mlle', 'Dr', 'Pr'].includes(m));
  return (mots.map((m) => m[0]).join('').slice(0, 2) || '?').toUpperCase();
}
function slotLabel(sid) {
  if (!sid) return 'n/d';
  const [j, h] = String(sid).split('-');
  return `${META.jours[j] || j} ${parseInt(h, 10)}h`;
}
function djLabel(dj) {
  const [j, p] = String(dj).split('-');
  return `${META.jours[j] || j} ${p === 'am' ? 'matin' : 'après-midi'}`;
}
function prefsTextes(p) {
  const out = [];
  if (!p) return out;
  if (p.matin) out.push('préfère les créneaux du matin');
  (p.eviter || []).forEach((dj) => out.push(`évite le ${djLabel(dj)}`));
  if (p.max_par_jour) out.push(`préfère ne pas faire plus de ${p.max_par_jour} jurys dans la même journée`);
  if (p.enchainer) out.push('préfère enchaîner ses jurys sur une même journée');
  if (p.domaines_aimes && p.domaines_aimes.length) out.push(`aime juger les sujets de ${p.domaines_aimes.map((d) => META.domaines[d] || d).join(', ')}`);
  return out;
}

/* ================================ infobulles ================================ */
(function initTooltips() {
  const tip = $('#tooltip');
  let cible = null;
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el || el === cible) return;
    cible = el;
    tip.textContent = el.getAttribute('data-tip');
    tip.classList.remove('hidden');
    const r = el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let x = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
    let y = r.bottom + 8;
    if (y + h > window.innerHeight - 8) y = r.top - h - 8;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  });
  document.addEventListener('mouseout', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el && !el.contains(e.relatedTarget)) { cible = null; tip.classList.add('hidden'); }
  });
})();

/* ================================ fenêtre de détail ================================ */
function showModal(titre, html) {
  $('#modal-titre').textContent = titre;
  $('#modal-corps').innerHTML = html;
  $('#modal').classList.remove('hidden');
}
$('#modal-fermer').addEventListener('click', () => $('#modal').classList.add('hidden'));
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') $('#modal').classList.add('hidden'); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('#modal').classList.add('hidden'); Drawer.close(); }
});
const jsonPre = (o) => `<pre>${esc(JSON.stringify(o, null, 2))}</pre>`;

/* ================================ boucle d'animation ================================ */
const ARENAS = new Set();
function boucle(now) {
  ARENAS.forEach((a) => a.tick(now));
  requestAnimationFrame(boucle);
}
requestAnimationFrame(boucle);

/* ================================ cercle des agents ================================ */
const W = 800;
const H = 520;
const MAX_PARTICULES = 70;

class Arena {
  constructor(svgEl, view) {
    this.svg = svgEl;
    this.view = view;
    this.gRing = svg('g', {}, svgEl);
    this.gTrails = svg('g', {}, svgEl);
    this.gNodes = svg('g', {}, svgEl);
    this.gParts = svg('g', {}, svgEl);
    this.parts = [];
    this.nodes = {};
    this.vitesse = 1;
    ARENAS.add(this);
  }

  reset() {
    for (const g of [this.gRing, this.gTrails, this.gNodes, this.gParts]) g.innerHTML = '';
    this.parts = [];
    this.nodes = {};
  }

  setAgents(agents, arch) {
    this.reset();
    const profs = agents.filter((a) => a.role === 'prof');
    const cx = W / 2;
    const cy = H / 2 - 4;
    const R = Math.min(188, 115 + profs.length * 10);
    svg('circle', { cx, cy, r: R, class: 'ring' }, this.gRing);
    profs.forEach((a, i) => {
      const ang = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, profs.length);
      this.creerNoeud(a, cx + R * Math.cos(ang), cy + R * Math.sin(ang), 'prof');
    });
    const orch = agents.find((a) => a.role === 'orchestrateur');
    if (orch) this.creerNoeud(orch, cx, cy, 'orch');
    const salles = agents.find((a) => a.role === 'salles');
    if (salles) this.creerNoeud(salles, W - 70, 58, 'svc');
    if (arch === 'p2p' || arch === 'orchestrateur') this.creerNoeud({ id: 'systeme', nom: 'Système', role: 'systeme' }, 70, 58, 'sys');
    this.view.majCharges();
  }

  creerNoeud(agent, x, y, kind) {
    const g = svg('g', { class: `node ${kind}`, transform: `translate(${x.toFixed(1)},${y.toFixed(1)})` }, this.gNodes);
    const big = kind === 'orch';
    const r = big ? 38 : kind === 'prof' ? 30 : 24;
    svg('circle', { r: r + 9, class: 'halo' }, g);
    let gauge = null;
    if (kind === 'prof') {
      svg('circle', { r: r + 6, class: 'gauge-bg' }, g);
      gauge = svg('circle', { r: r + 6, class: 'gauge', transform: 'rotate(-90)', 'stroke-dasharray': `0 ${2 * Math.PI * (r + 6)}` }, g);
    }
    const disc = svg('circle', { r, class: 'disc' }, g);
    const ini = svg('text', { class: 'ini' }, g);
    ini.textContent = kind === 'orch' ? 'ORCH' : kind === 'svc' ? 'SAL' : kind === 'sys' ? 'SYS' : initiales(agent.nom);
    if (kind === 'orch') ini.style.fontSize = '13px';
    const nom = svg('text', { class: 'nom', y: r + 21 }, g);
    nom.textContent = kind === 'prof' ? nomCourt(agent.nom) : agent.nom || agent.id;
    const sous = svg('text', { class: 'sous', y: r + 35 }, g);
    sous.textContent = kind === 'orch' ? 'coordonne' : kind === 'svc' ? 'réservations' : kind === 'sys' ? 'horloge, imprévus' : '';
    const bulle = svg('g', { class: 'bulle', transform: `translate(0,${-r - 20})` }, g);
    svg('rect', { x: -48, y: -11, width: 96, height: 22, rx: 11 }, bulle);
    const bt = svg('text', {}, bulle);
    bt.textContent = 'réfléchit...';
    g.addEventListener('click', () => Drawer.open(this.view, agent.id));
    this.nodes[agent.id] = { g, x, y, r, disc, gauge, sous, bt, kind, pens: 0, agent };
    return this.nodes[agent.id];
  }

  noeud(id) {
    if (this.nodes[id]) return this.nodes[id];
    if (id === 'systeme') return this.creerNoeud({ id, nom: 'Système', role: 'systeme' }, 70, 58, 'sys');
    if (id === 'salles') return this.creerNoeud({ id, nom: 'Service des salles', role: 'salles' }, W - 70, 58, 'svc');
    if (id === 'orchestrateur') return this.creerNoeud({ id, nom: 'Orchestrateur', role: 'orchestrateur' }, W / 2, H / 2 - 4, 'orch');
    return null;
  }

  setCharge(id, n, max) {
    const nd = this.nodes[id];
    if (!nd || !nd.gauge) return;
    const C = 2 * Math.PI * (nd.r + 6);
    const f = max ? Math.min(1, n / max) : 0;
    nd.gauge.setAttribute('stroke-dasharray', `${(f * C).toFixed(1)} ${C.toFixed(1)}`);
    nd.gauge.classList.toggle('full', max && n >= max);
    if (!nd.g.classList.contains('sick')) nd.sous.textContent = `${n}/${max} jurys`;
  }

  malade(id, jour) {
    const nd = this.nodes[id];
    if (!nd) return;
    nd.g.classList.add('sick');
    nd.sous.textContent = `malade ${META.jours[jour] || jour}`;
  }

  penser(id, delta, profond) {
    const nd = this.noeud(id);
    if (!nd) return;
    nd.pens = Math.max(0, nd.pens + delta);
    nd.g.classList.toggle('thinking', nd.pens > 0);
    if (delta > 0) {
      nd.g.classList.toggle('deep', !!profond);
      nd.bt.textContent = profond ? 'réflexion...' : 'réfléchit...';
    }
  }

  stopPensees() {
    Object.values(this.nodes).forEach((nd) => { nd.pens = 0; nd.g.classList.remove('thinking', 'deep'); });
  }

  surligner(ids) {
    Object.values(this.nodes).forEach((nd) => nd.g.classList.remove('hl'));
    ids.forEach((id) => this.nodes[id] && this.nodes[id].g.classList.add('hl'));
    clearTimeout(this._hl);
    this._hl = setTimeout(() => Object.values(this.nodes).forEach((nd) => nd.g.classList.remove('hl')), 2600);
  }

  selection(id) {
    Object.entries(this.nodes).forEach(([k, nd]) => nd.g.classList.toggle('sel', k === id));
  }

  message(ev, anim) {
    const a = this.noeud(ev.de);
    const b = this.noeud(ev.a);
    if (!a || !b || a === b || !anim || document.hidden) return;
    if (this.parts.length >= MAX_PARTICULES) return;
    const fam = famille(ev.type);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const off = Math.min(55, len * 0.16) * (ev.reponse_a ? -1 : 1);
    const c = { x: (a.x + b.x) / 2 + (-dy / len) * off, y: (a.y + b.y) / 2 + (dx / len) * off };
    const dur = Math.max(260, 720 / Math.sqrt(this.vitesse || 1));
    if (this.parts.length < 40) {
      const tr = svg('path', { d: `M${a.x},${a.y} Q${c.x},${c.y} ${b.x},${b.y}`, class: 'trail', stroke: fam.hex }, this.gTrails);
      const an = tr.animate([{ opacity: 0.5 }, { opacity: 0 }], { duration: dur + 600, easing: 'ease-in' });
      an.onfinish = () => tr.remove();
    }
    const rep = !!ev.reponse_a;
    const p = svg('circle', { r: rep ? 4.5 : 6.5, class: `part${rep ? ' rep' : ''}`, fill: fam.hex, stroke: fam.hex, cx: a.x, cy: a.y }, this.gParts);
    this.parts.push({ el: p, a, b, c, t0: performance.now(), dur, hex: fam.hex });
  }

  tick(now) {
    if (!this.parts.length) return;
    const reste = [];
    for (const p of this.parts) {
      let u = (now - p.t0) / p.dur;
      if (u >= 1) {
        p.el.remove();
        if (p.b.disc && p.b.disc.animate) p.b.disc.animate([{ stroke: p.hex, strokeWidth: 5 }, { stroke: '#2d4066', strokeWidth: 2 }], { duration: 380 });
        continue;
      }
      u = u < 0.5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2;
      const x = (1 - u) * (1 - u) * p.a.x + 2 * (1 - u) * u * p.c.x + u * u * p.b.x;
      const y = (1 - u) * (1 - u) * p.a.y + 2 * (1 - u) * u * p.c.y + u * u * p.b.y;
      p.el.setAttribute('cx', x.toFixed(1));
      p.el.setAttribute('cy', y.toFixed(1));
      reste.push(p);
    }
    this.parts = reste;
  }
}

/* ================================ grille du planning ================================ */
class GrillePlanning {
  constructor(table, nonPlEl, view) {
    this.table = table;
    this.nonPl = nonPlEl;
    this.view = view;
    this.reset();
  }

  reset() {
    this.table.innerHTML = '<tbody><tr><td class="vide-grille" style="height:120px;color:var(--dim);text-align:center;vertical-align:middle">Le planning apparaîtra ici.</td></tr></tbody>';
    this.cells = {};
    this.cartes = {};
    this.scn = null;
    this.nonPl.innerHTML = '';
  }

  setScenario(scn) {
    this.scn = scn;
    this.cells = {};
    this.cartes = {};
    const salles = scn.salles || [];
    let h = `<thead><tr><th class="h"></th>${salles.map((s) => `<th>${esc(s.nom)}</th>`).join('')}<th class="sans hidden">Salle à attribuer</th></tr></thead><tbody>`;
    for (const j of scn.jours || []) {
      h += `<tr class="jour"><th colspan="${salles.length + 1}">${esc(META.jours[j] || j)}</th></tr>`;
      for (const hr of scn.heures || []) {
        const slot = `${j}-${String(hr).padStart(2, '0')}`;
        h += `<tr><th class="h">${hr}h</th>${salles.map((s) => `<td data-k="${slot}|${esc(s.id)}"></td>`).join('')}<td class="sans hidden" data-k="${slot}|_"></td></tr>`;
      }
    }
    this.table.innerHTML = `${h}</tbody>`;
    $$('td[data-k]', this.table).forEach((td) => { this.cells[td.dataset.k] = td; });
    (scn.fermetures || []).forEach((f) => { const [s, j] = f.split('@'); this.fermer(s, j); });
    this.majNonPlacees();
  }

  fermer(salle, jour) {
    if (!this.scn) return;
    for (const hr of this.scn.heures || []) {
      const td = this.cells[`${jour}-${String(hr).padStart(2, '0')}|${salle}`];
      if (td) td.classList.add('ferme');
    }
  }

  ajouter(a, anim) {
    if (!this.scn) return;
    this.retirer(a, false);
    const k = `${a.slot}|${a.salle || '_'}`;
    const td = this.cells[k];
    if (!td) return;
    if (!a.salle && $('th.sans.hidden', this.table)) {
      $$('.sans', this.table).forEach((e) => e.classList.remove('hidden'));
      $$('tr.jour th', this.table).forEach((e) => e.setAttribute('colspan', String((this.scn.salles || []).length + 2)));
    }
    const s = (this.scn.soutenances || []).find((x) => x.id === a.soutenance) || { id: a.soutenance, etudiant: '', domaine: '' };
    const nom = (id) => nomCourt(this.view.nomAgent(id));
    const el = document.createElement('div');
    el.className = `scard${anim ? ' neuf' : ''}`;
    el.style.borderLeftColor = COULEUR_DOMAINE[s.domaine] || 'var(--accent)';
    el.innerHTML = `<div class="l1">${esc(s.id)} · ${esc(s.etudiant)}<span class="dom">${esc(META.domaines[s.domaine] || s.domaine)}</span></div>`
      + `<div class="l2">Jury : ${a.jury.map((p) => esc(nom(p))).join(' · ')}</div>`
      + `<div class="l2">Tuteur : ${esc(nom(s.tuteur))}</div>`;
    el.title = s.sujet || '';
    el.addEventListener('click', () => this.detail(a.soutenance));
    td.appendChild(el);
    td.classList.toggle('conflit', td.children.length > 1);
    this.cartes[a.soutenance] = { el, a, td };
    this.majNonPlacees();
  }

  retirer(a, anim, raison) {
    const c = this.cartes[a.soutenance];
    if (!c) return;
    delete this.cartes[a.soutenance];
    if (!anim) {
      c.el.remove();
    } else {
      c.el.classList.remove('neuf');
      c.el.classList.add('retire');
      if (raison) c.el.title = `Retirée : ${raison}`;
      setTimeout(() => c.el.classList.add('fin'), 900);
      setTimeout(() => { c.el.remove(); c.td.classList.toggle('conflit', c.td.children.length > 1); }, 1900);
    }
    c.td.classList.toggle('conflit', c.td.children.length > 1);
    this.majNonPlacees();
  }

  majNonPlacees() {
    if (!this.scn) { this.nonPl.innerHTML = ''; return; }
    const manquantes = (this.scn.soutenances || []).filter((s) => !this.cartes[s.id]);
    if (!manquantes.length) { this.nonPl.innerHTML = '<span class="chip ok">toutes placées</span>'; return; }
    const ch = manquantes.slice(0, 14).map((s) => `<span class="chip" title="${esc(s.etudiant)} : ${esc(s.sujet)}">${esc(s.id)}</span>`).join('');
    this.nonPl.innerHTML = `en attente : ${ch}${manquantes.length > 14 ? ` <span class="chip">+${manquantes.length - 14}</span>` : ''}`;
  }

  detail(sid) {
    const v = this.view;
    const s = (this.scn.soutenances || []).find((x) => x.id === sid);
    const c = this.cartes[sid];
    if (!s) return;
    const jury = c ? c.a.jury : [];
    v.arena.surligner([...jury, s.tuteur]);
    const ligne = (id) => {
      const p = v.prof(id);
      const niv = p ? (p.expertises || {})[s.domaine] || 0 : 0;
      return `<li><b>${esc(v.nomAgent(id))}</b> : niveau ${niv}/5 en ${esc(META.domaines[s.domaine] || s.domaine)}${niv >= META.expert_min ? ' (expert)' : ''}</li>`;
    };
    showModal(`Soutenance ${sid}`, `
      <p><b>${esc(s.etudiant)}</b> : « ${esc(s.sujet)} »<br>Domaine : ${esc(META.domaines[s.domaine] || s.domaine)} · tuteur : ${esc(v.nomAgent(s.tuteur))}</p>
      ${c ? `<p>Créneau : <b>${esc(slotLabel(c.a.slot))}</b> · salle : <b>${esc(v.nomSalle(c.a.salle))}</b></p><h3>Jury</h3><ul>${jury.map(ligne).join('')}</ul>` : '<p>Pas encore placée.</p>'}
      <p class="hint">Règles vérifiées par le code : deux jurés distincts, au moins un expert, ni l'un ni l'autre tuteur, tout le monde libre, salle ouverte et libre.</p>`);
  }
}

/* ================================ journal ================================ */
class Journal {
  constructor(el, filtres, view) {
    this.el = el;
    this.filtres = filtres;
    this.view = view;
    this.selAgent = $('select.f-agent', filtres);
    this.selFam = $('select.f-fam', filtres);
    this.selFam.innerHTML = '<option value="">tous les types</option>'
      + FAMILLES.map((f) => `<option value="${f.id}">${esc(f.label)}</option>`).join('')
      + '<option value="llm">décisions du LLM</option><option value="plan">changements du planning</option>';
    this.selAgent.addEventListener('change', () => this.rendre());
    this.selFam.addEventListener('change', () => this.rendre());
    this.el.addEventListener('click', (e) => {
      const d = e.target.closest('[data-i]');
      if (d) this.detail(this.entrees[Number(d.dataset.i)]);
    });
    this.reset();
  }

  reset() {
    this.entrees = [];
    this.el.innerHTML = '<div class="hint" style="padding:10px">Les échanges entre agents s\'afficheront ici, en français.</div>';
    this.vierge = true;
    this.selAgent.innerHTML = '<option value="">tous les agents</option>';
  }

  setAgents(agents) {
    this.selAgent.innerHTML = '<option value="">tous les agents</option>'
      + agents.map((a) => `<option value="${esc(a.id)}">${esc(a.role === 'prof' ? nomCourt(a.nom) : a.nom)}</option>`).join('');
  }

  passe(e) {
    const ag = this.selAgent.value;
    const fa = this.selFam.value;
    if (ag && !(e.agents || []).includes(ag)) return false;
    if (fa && e.fam !== fa) return false;
    return true;
  }

  ajouter(e) {
    e.i = this.entrees.length;
    this.entrees.push(e);
    if (this.passe(e)) this.afficher(e, true);
  }

  html(e) {
    const ev = e.ev;
    const t = `${nf(ev.t, 1)}`;
    const v = this.view;
    if (e.kind === 'phase') return `<div class="jphase" data-i="${e.i}">${esc(ev.nom)}${ev.detail ? ` · <span style="font-weight:400">${esc(ev.detail)}</span>` : ''}</div>`;
    if (e.kind === 'imprevu') return `<div class="jimp" data-i="${e.i}">Imprévu (${t} s) : ${esc(ev.evenement.description || ev.evenement.type)}</div>`;
    if (e.kind === 'erreur') return `<div class="jerr" data-i="${e.i}">Erreur : ${esc(ev.message || ev.detail || 'erreur')}</div>`;
    if (e.kind === 'llm') {
      const tag = ev.repli ? ' <span class="tagr">repli</span>' : '';
      return `<div class="je jllm" data-i="${e.i}"><span class="t">${t}</span><span class="d" style="background:var(--c-llm)"></span>`
        + `<div><span class="who"><b>${esc(nomCourt(v.nomAgent(ev.agent)))}</b> décide</span><span class="ty">${esc(ev.decision)}</span>${tag}</div>`
        + `<div class="tx">LLM : ${esc(DECISION_LABEL[ev.decision] || ev.decision)} en ${nf(ev.duree_s, 1)} s${ev.reflexion_activee ? ' (avec réflexion)' : ''}${resumeReponse(ev)}</div></div>`;
    }
    if (e.kind === 'plan') {
      const a = ev.affectation;
      const ajout = ev.action === 'ajout';
      return `<div class="je" data-i="${e.i}"><span class="t">${t}</span><span class="d" style="background:${ajout ? 'var(--ok)' : 'var(--bad)'}"></span>`
        + `<div><span class="who"><b>Planning</b></span><span class="ty">${ajout ? 'ajout' : 'retrait'}</span></div>`
        + `<div class="tx">${esc(a.soutenance)} ${ajout ? 'placée' : 'retirée'} : ${esc(slotLabel(a.slot))}, ${esc(v.nomSalle(a.salle))}, jury ${a.jury.map((p) => esc(nomCourt(v.nomAgent(p)))).join(' + ')}${ev.raison ? ` <span class="hint">(${esc(ev.raison)})</span>` : ''}</div></div>`;
    }
    const fam = famille(ev.type);
    return `<div class="je${ev.reponse_a ? ' rep' : ''}" data-i="${e.i}"><span class="t">${t}</span><span class="d" style="background:${fam.hex}"></span>`
      + `<div><span class="who"><b>${esc(nomCourt(v.nomAgent(ev.de)))}</b> ${FLECHE} <b>${esc(nomCourt(v.nomAgent(ev.a)))}</b></span><span class="ty" style="color:${fam.hex}">${esc(ev.type)}</span>${ev.compte === false ? ' <span class="hint">(système)</span>' : ''}</div>`
      + `<div class="tx">${esc(ev.resume || ev.type)}</div></div>`;
  }

  afficher(e, live) {
    if (this.vierge) { this.el.innerHTML = ''; this.vierge = false; }
    const enBas = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 60;
    this.el.insertAdjacentHTML('beforeend', this.html(e));
    while (this.el.children.length > 450) this.el.firstElementChild.remove();
    if (enBas || !live) this.el.scrollTop = this.el.scrollHeight;
  }

  rendre() {
    this.el.innerHTML = '';
    this.vierge = false;
    const ok = this.entrees.filter((e) => this.passe(e)).slice(-450);
    this.el.innerHTML = ok.map((e) => this.html(e)).join('') || '<div class="hint" style="padding:10px">Rien pour ce filtre.</div>';
    this.el.scrollTop = this.el.scrollHeight;
  }

  detail(e) {
    if (!e) return;
    const ev = e.ev;
    if (e.kind === 'llm') { Drawer.open(this.view, ev.agent); return; }
    let titre = 'Détail';
    if (e.kind === 'message') titre = `Message A2A : ${ev.type}`;
    else if (e.kind === 'plan') titre = 'Changement du planning';
    else if (e.kind === 'phase') titre = `Phase : ${ev.nom}`;
    else if (e.kind === 'imprevu') titre = 'Imprévu';
    const intro = e.kind === 'message'
      ? `<p><b>${esc(this.view.nomAgent(ev.de))}</b> ${FLECHE} <b>${esc(this.view.nomAgent(ev.a))}</b> à ${nf(ev.t, 2)} s. ${ev.compte === false ? 'Message du système (non compté dans le coût).' : 'Message A2A compté dans le coût de coordination.'}</p><p>${esc(ev.resume || '')}</p><div class="lbl hint">Contenu JSON transporté dans le message A2A (DataPart) :</div>`
      : '';
    showModal(titre, intro + jsonPre(e.kind === 'message' ? ev.contenu : ev));
  }
}

function resumeReponse(ev) {
  const r = ev.reponse;
  if (!r || typeof r !== 'object') return '';
  if ('candidat' in r) return r.candidat ? ` : se propose (${(r.creneaux || []).map(slotLabel).join(', ')})` : ' : décline';
  if ('accepte' in r) return r.accepte ? ' : accepte' : ` : objecte${r.objections ? ` (${r.objections.length})` : ''}`;
  if ('option' in r) return ` : option ${esc(r.option)}`;
  if ('affectations' in r) return ` : ${(r.affectations || []).length} affectation(s)`;
  return '';
}

/* ================================ mesures ================================ */
class Mesures {
  constructor(el, view) {
    this.el = el;
    this.view = view;
    el.innerHTML = MESURES.map((m) => `
      <div class="mcard${m.span2 && !view.compact ? ' span2' : ''}" data-k="${m.k}">
        <div class="k">${esc(m.titre)} <i class="tip" data-tip="${esc(m.aide)}">?</i></div>
        <div class="v">n/d</div><div class="s">&nbsp;</div>
        ${m.k === 'placees' ? '<div class="bar"><i></i><b class="hidden"></b></div>' : ''}
      </div>`).join('');
    this.c = {};
    $$('.mcard', el).forEach((c) => { this.c[c.dataset.k] = { el: c, v: $('.v', c), s: $('.s', c) }; });
  }

  set(k, v, s, etat) {
    const c = this.c[k];
    if (!c) return;
    if (c.v.innerHTML !== v) c.v.innerHTML = v;
    if (s !== undefined && c.s.innerHTML !== s) c.s.innerHTML = s || '&nbsp;';
    c.el.classList.remove('ok', 'bad', 'warn');
    if (etat) c.el.classList.add(etat);
  }

  reset() {
    for (const k of Object.keys(this.c)) this.set(k, 'n/d', '&nbsp;');
    $('.bar > i', this.c.placees.el).style.width = '0';
    $('.bar > b', this.c.placees.el).classList.add('hidden');
  }

  maj() {
    const v = this.view;
    const m = v.dernieresMesures || {};
    const total = v.scn ? (v.scn.soutenances || []).length : m.soutenances;
    const placees = v.nbPlacees();
    const opt = m.optimum_placees;
    this.set('placees', `${placees}<small> / ${total ?? 'n/d'}</small>`,
      opt !== null && opt !== undefined ? `optimum possible : ${opt}` : 'optimum : calcul en cours', total && placees >= total ? 'ok' : '');
    const bar = this.c.placees.el.querySelector('.bar');
    bar.querySelector('i').style.width = total ? `${(100 * placees) / total}%` : '0';
    const mark = bar.querySelector('b');
    if (opt !== null && opt !== undefined && total) { mark.classList.remove('hidden'); mark.style.left = `calc(${(100 * opt) / total}% - 1px)`; }
    if (m.violations !== undefined) this.set('violations', nf(m.violations), m.violations ? 'à corriger' : 'planning valide', m.violations ? 'bad' : 'ok');
    if (m.score_preferences !== undefined) {
      const sp = m.optimum_preferences !== undefined && m.optimum_preferences !== null ? `solveur : ${pct(m.optimum_preferences)}` : 'moyenne des enseignants';
      this.set('prefs', pct(m.score_preferences), m.score_preferences === null ? 'aucune préférence mesurable' : sp);
    }
    if (m.ecart_charge !== undefined) this.set('charge', nf(m.ecart_charge, 2), 'écart-type (plus bas = plus équitable)');
    const agents = v.arch === 'p2p' || v.arch === 'orchestrateur';
    this.set('messages', agents ? nf(v.compteurs.messages) : '0', agents ? `+ ${nf(v.compteurs.systeme)} messages système` : 'algorithme sans agents');
    const tok = v.mode === 'faux' ? 'faux LLM : pas de tokens' : `${nf(v.compteurs.tokens)} tokens`;
    this.set('llm', agents ? nf(v.compteurs.llm) : '0', agents ? `${tok}${v.compteurs.replis ? ` · ${v.compteurs.replis} repli(s)` : ''}` : 'pas de LLM');
    const rc = m.revele_creneaux;
    const rp = m.revele_preferences;
    const rx = m.revele_expositions;
    if (rc !== undefined || rp !== undefined) this.set('revele', `${nf(rc ?? 0)}<small> créneaux</small>`,
      `${nf(rp ?? 0)} préférences révélées${rx !== undefined ? ` · ${nf(rx)} copies reçues par d'autres agents` : ''}`);
    this.majTemps(v.horloge());
  }

  majTemps(t) {
    this.set('temps', duree(t), this.view.fini ? 'exécution terminée' : this.view.enCours ? 'en cours' : '');
  }
}

/* ================================ vue d'une exécution ================================ */
class RunView {
  constructor(root, { compact = false } = {}) {
    this.root = root;
    this.compact = compact;
    root.classList.add('view');
    if (compact) root.classList.add('compact');
    root.innerHTML = `
      <div class="v-main">
        <div class="panel arena-panel">
          <div class="panel-h"><h2>Les agents</h2><i class="tip" data-tip="Chaque pastille est un agent A2A : un petit serveur indépendant qui représente un enseignant. Les points colorés qui voyagent sont les messages A2A. Le cercle autour d'une pastille montre sa charge (jurys / maximum). Une pastille qui pulse en rose est en train de demander une décision au LLM. Cliquez sur un agent pour voir son profil et ses décisions.">?</i>
            <span class="badge v-arch">aucune exécution</span><span class="compteur-live"></span></div>
          <svg class="arena" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"></svg>
          <div class="arena-vide">Lancez une exécution : les agents apparaîtront ici.</div>
          ${compact ? '' : `<div class="legend">${FAMILLES.map((f) => `<span data-tip="${esc(f.desc)}"><i style="background:${f.hex}"></i>${esc(f.label)}</span>`).join('')}
            <span data-tip="Point plein = requête ; point creux = réponse à une requête."><i style="background:transparent;border:2px solid var(--muted)"></i>réponse</span>
            <span data-tip="L'anneau autour d'un enseignant montre sa charge : jurys acceptés sur son maximum. Il devient jaune quand le maximum est atteint."><i style="background:transparent;border:2px solid var(--warn)"></i>charge maximale</span>
            <span data-tip="L'agent attend la décision du LLM (qwen3:8b). Halo plus large = réflexion approfondie activée."><i style="background:var(--c-llm)"></i>réfléchit (LLM)</span></div>`}
        </div>
        <div class="panel metrics-panel">
          <div class="panel-h"><h2>Mesures en direct</h2><i class="tip" data-tip="Ce que l'on compare entre les architectures. Survolez le « ? » de chaque mesure pour sa définition.">?</i></div>
          <div class="cards"></div>
        </div>
      </div>
      <div class="v-bottom">
        <div class="panel grid-panel">
          <div class="panel-h"><h2>Planning</h2><i class="tip" data-tip="Lignes : les créneaux d'une heure, jour par jour. Colonnes : les salles. Chaque carte est une soutenance placée, avec ses deux jurés et le tuteur. Une carte rouge barrée vient d'être retirée (refus, imprévu). Cliquez sur une carte pour le détail.">?</i><div class="nonplacees"></div></div>
          <div class="grid-wrap"><table class="pgrid"></table></div>
        </div>
        ${compact ? '' : `<div class="panel journal-panel">
          <div class="panel-h"><h2>Journal des échanges</h2><i class="tip" data-tip="Tous les messages A2A dans l'ordre, traduits en français, ainsi que les décisions du LLM et les changements du planning. Cliquez sur une ligne pour voir le JSON exact.">?</i>
            <div class="jfiltres"><select class="f-agent"></select><select class="f-fam"></select></div></div>
          <div class="journal"></div>
        </div>`}
      </div>`;
    this.arena = new Arena($('svg.arena', root), this);
    this.vide = $('.arena-vide', root);
    this.grille = new GrillePlanning($('table.pgrid', root), $('.nonplacees', root), this);
    this.mesures = new Mesures($('.cards', root), this);
    this.journal = compact ? null : new Journal($('.journal', root), $('.jfiltres', root), this);
    this.badge = $('.v-arch', root);
    this.compteurLive = $('.compteur-live', root);
    this.majDrawer = throttle(() => { if (Drawer.view === this) Drawer.rendre(); }, 350);
    this.reset();
  }

  reset() {
    this.scn = null;
    this.arch = null;
    this.mode = null;
    this.agents = [];
    this.affectations = {};
    this.decisions = [];
    this.compteurs = { messages: 0, systeme: 0, llm: 0, tokens: 0, replis: 0 };
    this.dernieresMesures = {};
    this.tMax = 0;
    this.horlogeExterne = null;
    this.tReception = performance.now();
    this.fini = false;
    this.enCours = false;
    this.resultat = null;
    this.malades = new Set();
    this.imprevus = [];
    this.arena.reset();
    this.arena.vitesse = 1;
    this.vide.classList.remove('hidden');
    this.vide.textContent = 'Lancez une exécution : les agents apparaîtront ici.';
    this.grille.reset();
    this.mesures.reset();
    if (this.journal) this.journal.reset();
    this.badge.textContent = 'aucune exécution';
    this.badge.className = 'badge v-arch';
    this.compteurLive.textContent = '';
    if (Drawer.view === this) Drawer.close();
  }

  prof(id) { return this.scn ? (this.scn.profs || []).find((p) => p.id === id) : null; }
  nomAgent(id) {
    const p = this.prof(id);
    if (p) return p.nom;
    const a = this.agents.find((x) => x.id === id);
    if (a) return a.nom;
    return { orchestrateur: 'Orchestrateur', salles: 'Service des salles', systeme: 'Système' }[id] || id || 'n/d';
  }
  nomSalle(id) {
    if (!id) return 'salle à attribuer';
    const s = this.scn ? (this.scn.salles || []).find((x) => x.id === id) : null;
    return s ? s.nom : id;
  }
  nbPlacees() {
    const ids = new Set(((this.scn && this.scn.soutenances) || []).map((s) => s.id));
    return Object.keys(this.affectations).filter((k) => ids.has(k)).length;
  }
  horloge() {
    if (this.horlogeExterne !== null) return this.horlogeExterne;
    if (this.enCours && !this.fini) return this.tMax + (performance.now() - this.tReception) / 1000;
    return this.tMax;
  }

  majCharges() {
    if (!this.scn) return;
    const n = {};
    Object.values(this.affectations).forEach((a) => a.jury.forEach((p) => { n[p] = (n[p] || 0) + 1; }));
    (this.scn.profs || []).forEach((p) => this.arena.setCharge(p.id, n[p.id] || 0, p.max_jurys));
  }

  apply(ev, anim = true) {
    if (typeof ev.t === 'number' && ev.t > this.tMax) this.tMax = ev.t;
    this.tReception = performance.now();
    switch (ev.kind) {
      case 'run_start': {
        this.scn = JSON.parse(JSON.stringify(ev.scenario || {}));
        this.arch = ev.arch;
        this.mode = ev.mode;
        this.runId = ev.run_id;
        this.enCours = true;
        this.badge.textContent = `${ARCH_LABEL[ev.arch] || ev.arch} · ${ev.mode === 'faux' ? 'faux LLM' : ev.modele || 'LLM réel'}${ev.simulation ? ' · simulation' : ''}`;
        this.badge.className = `badge v-arch ${ev.arch}`;
        this.grille.setScenario(this.scn);
        if (ev.arch === 'glouton' || ev.arch === 'solveur') {
          this.agents = (this.scn.profs || []).map((p) => ({ id: p.id, nom: p.nom, role: 'prof' }));
          this.arena.setAgents(this.agents, ev.arch);
          this.vide.textContent = 'Algorithme centralisé, sans agents ni messages : seul le planning se remplit.';
          this.vide.classList.remove('hidden');
          if (this.journal) this.journal.setAgents(this.agents);
        }
        if (this.journal) this.journal.ajouter({ kind: 'phase', ev: { nom: `Lancement : ${ARCH_LABEL[ev.arch] || ev.arch}`, detail: this.scn.titre || '' }, fam: 'phase', agents: [] });
        break;
      }
      case 'agents':
        if (!(ev.agents || []).length) break;
        this.agents = ev.agents;
        this.arena.setAgents(this.agents, this.arch);
        this.vide.classList.add('hidden');
        if (this.journal) this.journal.setAgents(this.agents);
        break;
      case 'phase':
        if (this.journal) this.journal.ajouter({ kind: 'phase', ev, fam: 'phase', agents: [] });
        break;
      case 'message': {
        if (ev.compte === false) this.compteurs.systeme += 1; else this.compteurs.messages += 1;
        this.arena.message(ev, anim);
        if (this.journal) this.journal.ajouter({ kind: 'message', ev, fam: famille(ev.type).id, agents: [ev.de, ev.a] });
        break;
      }
      case 'llm_start':
        this.arena.penser(ev.agent, +1, ev.reflexion_activee);
        break;
      case 'llm':
        this.arena.penser(ev.agent, -1);
        this.compteurs.llm += 1;
        this.compteurs.tokens += (ev.tokens_entree || 0) + (ev.tokens_sortie || 0);
        if (ev.repli) this.compteurs.replis += 1;
        this.decisions.push(ev);
        if (this.journal) this.journal.ajouter({ kind: 'llm', ev, fam: 'llm', agents: [ev.agent] });
        this.majDrawer();
        break;
      case 'planning': {
        const a = ev.affectation;
        if (!a) break;
        if (ev.action === 'ajout') {
          this.affectations[a.soutenance] = a;
          this.grille.ajouter(a, anim);
        } else {
          delete this.affectations[a.soutenance];
          this.grille.retirer(a, anim, ev.raison);
        }
        this.majCharges();
        if (this.journal) this.journal.ajouter({ kind: 'plan', ev, fam: 'plan', agents: [...(a.jury || []), ev.par] });
        this.majDrawer();
        break;
      }
      case 'imprevu': {
        const e = ev.evenement || {};
        this.imprevus.push(e);
        if (e.type === 'prof_malade') { this.malades.add(`${e.prof}@${e.jour}`); this.arena.malade(e.prof, e.jour); }
        if (e.type === 'salle_fermee') this.grille.fermer(e.salle, e.jour);
        if (e.type === 'soutenance_ajoutee' && e.soutenance && this.scn) {
          if (!(this.scn.soutenances || []).some((s) => s.id === e.soutenance.id)) this.scn.soutenances.push(e.soutenance);
          this.grille.majNonPlacees();
        }
        if (this.journal) this.journal.ajouter({ kind: 'imprevu', ev, fam: 'systeme', agents: [e.prof].filter(Boolean) });
        break;
      }
      case 'metriques':
        this.dernieresMesures = { ...this.dernieresMesures, ...ev };
        break;
      case 'erreur':
        if (this.journal) this.journal.ajouter({ kind: 'erreur', ev, fam: 'systeme', agents: [] });
        break;
      case 'run_end':
        this.fini = true;
        this.enCours = false;
        this.resultat = ev.resultat;
        this.arena.stopPensees();
        if (ev.resultat && (ev.resultat.final || ev.resultat.metriques)) {
          const m = ev.resultat.final || ev.resultat.metriques;
          const garde = {};
          ['violations', 'score_preferences', 'ecart_charge', 'revele_creneaux', 'revele_preferences', 'optimum_placees']
            .forEach((k) => { if (m[k] !== undefined && m[k] !== null) garde[k] = m[k]; });
          this.dernieresMesures = { ...this.dernieresMesures, ...garde };
        }
        break;
      default:
        break;
    }
    this.mesures.maj();
    this.compteurLive.textContent = this.scn ? `${nf(this.compteurs.messages)} msg · ${nf(this.compteurs.llm)} LLM` : '';
    if (this.onEvent) this.onEvent(ev);
  }

  terminerAffichage() {
    this.fini = true;
    this.enCours = false;
    this.arena.stopPensees();
    this.mesures.maj();
  }
}

/* ================================ panneau latéral (agent) ================================ */
const Drawer = {
  view: null,
  agent: null,
  open(view, id) {
    this.view = view;
    this.agent = id;
    view.arena.selection(id);
    $('#drawer').classList.add('open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    this.rendre();
  },
  close() {
    if (this.view) this.view.arena.selection(null);
    this.view = null;
    this.agent = null;
    $('#drawer').classList.remove('open');
    $('#drawer').setAttribute('aria-hidden', 'true');
  },
  rendre() {
    const v = this.view;
    const id = this.agent;
    if (!v || !id) return;
    const p = v.prof(id);
    const ag = v.agents.find((a) => a.id === id) || {};
    const url = ag.url && /^https?:/.test(ag.url) ? `${ag.url}/.well-known/agent-card.json` : null;
    const carte = url ? `<div class="r">Carte d'agent A2A : <a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>${v.enCours ? '' : ' (disponible pendant l\'exécution)'}</div>` : '';
    let titre;
    let corps = '';
    if (p) {
      titre = `<div class="dtitre"><div class="avatar">${esc(initiales(p.nom))}</div><div><div class="n">${esc(p.nom)}</div><div class="r">Agent A2A de l'enseignant${v.arch === 'glouton' || v.arch === 'solveur' ? ' (inactif : algorithme centralisé)' : ''}</div>${carte}</div></div>`;
      if (p.bio) corps += `<div class="dsec"><p style="margin:0">« ${esc(p.bio)} »</p></div>`;
      const xp = Object.entries(p.expertises || {}).sort((a, b) => b[1] - a[1]);
      corps += `<div class="dsec"><h3>Expertises (sur 5)</h3>${xp.map(([d, n]) => `<div class="xp"><span>${esc(META.domaines[d] || d)}</span><div class="b"><i class="${n >= META.expert_min ? 'exp' : ''}" style="width:${n * 20}%"></i></div><span class="tag">${n >= META.expert_min ? 'expert' : `${n}/5`}</span></div>`).join('')}</div>`;
      const pr = prefsTextes(p.preferences);
      corps += `<div class="dsec"><h3>Préférences (souples)</h3>${pr.length ? `<ul class="prefs">${pr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="hint" style="margin:0">Aucune préférence particulière.</p>'}</div>`;
      const mes = Object.values(v.affectations).filter((a) => a.jury.includes(id));
      const tut = Object.values(v.affectations).filter((a) => {
        const s = (v.scn.soutenances || []).find((x) => x.id === a.soutenance);
        return s && s.tuteur === id;
      });
      corps += `<div class="dsec"><h3>Agenda : ${mes.length} jury(s) sur ${p.max_jurys} au maximum</h3>${this.calendrier(p, mes, tut)}</div>`;
      const tutores = (v.scn.soutenances || []).filter((s) => s.tuteur === id);
      if (tutores.length) corps += `<div class="dsec"><h3>Ses tutorés (ne peut pas les juger)</h3><ul class="prefs">${tutores.map((s) => `<li>${esc(s.id)} · ${esc(s.etudiant)} : ${esc(s.sujet)}</li>`).join('')}</ul></div>`;
    } else if (id === 'orchestrateur') {
      titre = `<div class="dtitre"><div class="avatar">OR</div><div><div class="n">Orchestrateur</div><div class="r">Responsable des soutenances : collecte, planifie, révise</div>${carte}</div></div>`;
      corps += '<div class="dsec"><p style="margin:0">Il demande à chaque agent ses disponibilités et préférences, construit le planning complet (le code lui signale les conflits), puis soumet à chacun sa partie et tient compte des objections.</p></div>';
    } else if (id === 'salles') {
      titre = `<div class="dtitre"><div class="avatar">SA</div><div><div class="n">Service des salles</div><div class="r">Ressource partagée : réserve et libère les salles</div>${carte}</div></div>`;
      const n = Object.values(v.affectations).filter((a) => a.salle).length;
      corps += `<div class="dsec"><p style="margin:0">Ce n'est pas un coordinateur : il répond seulement aux demandes de réservation. ${n} salle(s) réservée(s) actuellement.</p></div>`;
    } else {
      titre = `<div class="dtitre"><div class="avatar">SY</div><div><div class="n">${esc(v.nomAgent(id))}</div><div class="r">Horloge de la simulation et annonces d'imprévus</div></div></div>`;
      corps += '<div class="dsec"><p style="margin:0">Ses messages ne sont pas comptés dans le coût : ils jouent le rôle de l\'horloge et du monde extérieur.</p></div>';
    }
    const dec = v.decisions.filter((d) => d.agent === id).slice(-60).reverse();
    corps += `<div class="dsec"><h3>Décisions du LLM (${v.decisions.filter((d) => d.agent === id).length})</h3>${dec.length ? dec.map((d, i) => this.decision(d, i === 0)).join('') : '<p class="hint" style="margin:0">Aucune décision pour l\'instant. Le LLM n\'est appelé que lorsqu\'il y a un vrai choix à faire.</p>'}</div>`;
    $('#drawer-titre').innerHTML = titre;
    const corpsEl = $('#drawer-corps');
    const ouverts = new Set($$('details[open]', corpsEl).map((d) => d.dataset.id));
    const scroll = corpsEl.scrollTop;
    corpsEl.innerHTML = corps;
    $$('details[data-id]', corpsEl).forEach((d) => { if (ouverts.has(d.dataset.id)) d.open = true; });
    corpsEl.scrollTop = scroll;
  },
  calendrier(p, mes, tut) {
    const v = this.view;
    const heures = v.scn.heures || [];
    const occ = {};
    mes.forEach((a) => { occ[a.slot] = ['jury', a.soutenance]; });
    tut.forEach((a) => { if (!occ[a.slot]) occ[a.slot] = ['tuteur', a.soutenance]; });
    let h = `<div class="cal" style="grid-template-columns:70px repeat(${heures.length},1fr)"><div class="c lbl"></div>${heures.map((x) => `<div class="c lbl">${x}h</div>`).join('')}`;
    for (const j of v.scn.jours || []) {
      h += `<div class="c lbl">${esc(META.jours[j] || j)}</div>`;
      for (const hr of heures) {
        const sl = `${j}-${String(hr).padStart(2, '0')}`;
        const malade = v.malades.has(`${p.id}@${j}`);
        if (occ[sl]) h += `<div class="c ${occ[sl][0]}" title="${occ[sl][0] === 'jury' ? 'juré' : 'tuteur'} : ${esc(occ[sl][1])}">${esc(occ[sl][1])}</div>`;
        else if (malade || (p.indisponibilites || []).includes(sl)) h += `<div class="c indispo" title="${malade ? 'malade' : 'indisponible'}"></div>`;
        else h += '<div class="c" title="libre"></div>';
      }
    }
    return `${h}</div><div class="cal-leg"><span><i style="background:#165a40"></i>juré</span><span><i style="background:#1d4f7a"></i>tuteur (assiste)</span><span><i style="background:#2a3140"></i>indisponible</span><span><i style="background:#13233d"></i>libre</span></div>`;
  },
  decision(d, ouvert) {
    const tags = `${d.reflexion_activee ? '<span class="tagt">réflexion</span>' : ''}${d.repli ? ' <span class="tagr">repli</span>' : ''}${d.relances ? ` <span class="tagr">${d.relances} relance(s)</span>` : ''}`;
    return `<details class="dec" data-id="${esc(d.id)}"${ouvert ? ' open' : ''}>
      <summary><span class="nom">${esc(DECISION_LABEL[d.decision] || d.decision)}</span>${tags}<span class="meta">${nf(d.t, 1)} s · ${nf(d.duree_s, 1)} s · ${nf((d.tokens_entree || 0) + (d.tokens_sortie || 0))} tok</span></summary>
      <div class="corps">
        <div class="lbl">Question posée au LLM</div><pre>${esc(d.question || '')}</pre>
        ${d.reflexion ? `<details><summary class="lbl" style="cursor:pointer">Réflexion du modèle (cliquer pour déplier)</summary><pre>${esc(d.reflexion)}</pre></details>` : ''}
        <div class="lbl">Réponse${d.repli ? ' (repli : réponse calculée par le code)' : ''}</div>${jsonPre(d.reponse)}
        ${d.erreur ? `<div class="lbl">Incident</div><pre>${esc(d.erreur)}</pre>` : ''}
        <details><summary class="lbl" style="cursor:pointer">Consigne système de l'agent</summary><pre>${esc(d.systeme || '')}</pre></details>
      </div></details>`;
  },
};
$('#drawer-fermer').addEventListener('click', () => Drawer.close());

/* ================================ lecteur (replay) ================================ */
class Player {
  constructor(pistes, vitesse, { onTick, onFin } = {}) {
    this.pistes = pistes.map((p) => ({ ...p, i: 0, fin: p.events.length ? p.events[p.events.length - 1].t || 0 : 0 }));
    this.vitesse = vitesse;
    this.onTick = onTick;
    this.onFin = onFin;
    this.vt = 0;
    this.joue = false;
    this.vivant = false;
  }

  start() {
    this.joue = true;
    this.vivant = true;
    this.dernier = performance.now();
    this.pistes.forEach((p) => { p.view.arena.vitesse = this.vitesse; p.view.horlogeExterne = 0; });
    requestAnimationFrame((n) => this.frame(n));
  }

  frame(now) {
    if (!this.vivant) return;
    if (this.joue) this.vt += Math.min(0.25, (now - this.dernier) / 1000) * this.vitesse;
    this.dernier = now;
    let fini = true;
    for (const p of this.pistes) {
      let n = 0;
      while (p.i < p.events.length && (p.events[p.i].t || 0) <= this.vt) {
        p.view.apply(p.events[p.i], n < 400);
        p.i += 1;
        n += 1;
      }
      const termine = p.i >= p.events.length;
      p.view.horlogeExterne = termine ? p.fin : this.vt;
      if (termine && !p.view.fini) p.view.terminerAffichage();
      p.view.mesures.majTemps(p.view.horloge());
      if (!termine) fini = false;
    }
    if (this.onTick) this.onTick(this.vt);
    if (fini) {
      this.vivant = false;
      if (this.onFin) this.onFin();
      return;
    }
    requestAnimationFrame((n) => this.frame(n));
  }

  pause() { this.joue = !this.joue; return this.joue; }
  setVitesse(v) { this.vitesse = v; this.pistes.forEach((p) => { p.view.arena.vitesse = v; }); }
  stop() { this.vivant = false; }
}

/* ================================ données partagées ================================ */
const Donnees = {
  scenarios: [],
  runs: [],
  async chargerScenarios() {
    try {
      this.scenarios = await api('/api/scenarios');
    } catch (e) {
      toast(`Scénarios indisponibles : ${e.message}`, 'err');
      this.scenarios = [];
    }
    const sel = $('#sel-scenario');
    const groupes = {};
    this.scenarios.forEach((s) => { (groupes[s.split] = groupes[s.split] || []).push(s); });
    sel.innerHTML = Object.keys(SPLIT_LABEL).filter((k) => groupes[k]).concat(Object.keys(groupes).filter((k) => !SPLIT_LABEL[k]))
      .map((k) => `<optgroup label="${esc(SPLIT_LABEL[k] || k)}">${groupes[k].map((s) => `<option value="${esc(s.id)}">${esc(s.titre)} · ${s.nb_profs} profs · ${s.nb_soutenances} soutenances</option>`).join('')}</optgroup>`).join('');
  },
  async chargerRuns() {
    try {
      this.runs = await api('/api/runs');
    } catch (e) {
      this.runs = [];
    }
    const label = (r) => {
      const m = r.metriques || {};
      const pl = m.placees !== undefined ? ` · ${m.placees}/${m.soutenances}` : '';
      return `${r.date} · ${ARCH_LABEL[r.arch] || r.arch || '?'} · ${r.scenario_titre || r.scenario_id || '?'}${pl}${r.mode === 'faux' ? ' · faux LLM' : ''}${r.simulation ? ' · simulation' : ''}${r.erreur ? ' · erreur' : ''}${r.en_cours ? ' · EN COURS' : ''}`;
    };
    const opts = this.runs.map((r) => `<option value="${esc(r.run_id)}">${esc(label(r))}</option>`).join('');
    const vide = '<option value="">aucune exécution enregistrée</option>';
    for (const id of ['#sel-replay', '#sel-cmp-a', '#sel-cmp-b']) {
      const sel = $(id);
      const avant = sel.value;
      sel.innerHTML = opts || vide;
      if (avant && this.runs.some((r) => r.run_id === avant)) sel.value = avant;
    }
    if (this.runs.length > 1 && !$('#sel-cmp-b').dataset.touche) $('#sel-cmp-b').selectedIndex = 1;
  },
};
$('#sel-cmp-b').addEventListener('change', (e) => { e.target.dataset.touche = '1'; });

/* ================================ onglet Direct ================================ */
const Direct = {
  view: null,
  runId: null,
  es: null,
  recus: 0,
  termine: false,
  player: null,
  etat: 'idle',
  arch: 'p2p',

  init() {
    this.view = new RunView($('#view-direct'));
    this.view.onEvent = (ev) => this.surEvenement(ev);
    $$('#seg-arch button').forEach((b) => b.addEventListener('click', () => {
      $$('#seg-arch button').forEach((x) => x.classList.toggle('on', x === b));
      this.arch = b.dataset.arch;
    }));
    $('#btn-lancer').addEventListener('click', () => this.lancer());
    $('#btn-rejouer').addEventListener('click', () => this.rejouer());
    $('#btn-terminer').addEventListener('click', () => this.terminer());
    $('#btn-arreter').addEventListener('click', (e) => this.arreter(e.currentTarget));
    $('#btn-pause').addEventListener('click', () => {
      if (!this.player) return;
      const joue = this.player.pause();
      $('#btn-pause').textContent = joue ? 'Pause' : 'Reprendre';
    });
    $('#sel-vitesse').addEventListener('change', () => { if (this.player) this.player.setVitesse(Number($('#sel-vitesse').value)); });
    setInterval(() => { if (this.etat === 'run' || this.etat === 'wait') this.view.mesures.majTemps(this.view.horloge()); }, 250);
  },

  setEtat(etat, texte) {
    this.etat = etat;
    const el = $('#run-etat');
    el.className = `etat ${etat}`;
    el.textContent = { idle: 'Prêt', run: 'En cours', wait: 'En attente', done: 'Terminé', err: 'Erreur', replay: 'Replay' }[etat] || etat;
    if (texte !== undefined) $('#run-phase').innerHTML = texte;
    const actif = etat === 'run' || etat === 'wait';
    $('#btn-terminer').classList.toggle('hidden', !actif);
    $('#btn-arreter').classList.toggle('hidden', !actif);
    $('#btn-pause').classList.toggle('hidden', etat !== 'replay');
    $('#btn-lancer').disabled = actif;
    $$('#imprevus-bar button, #imprevus-bar select').forEach((b) => { if (!b.classList.contains('fait')) b.disabled = !actif; });
  },

  async lancer() {
    const scenario = $('#sel-scenario').value;
    if (!scenario) { toast('Choisissez un scénario.', 'err'); return; }
    const corps = { scenario, arch: this.arch, llm: $('#sel-llm').value, imprevus: $('#sel-imprevus').value };
    try {
      $('#btn-lancer').disabled = true;
      const r = await api('/api/runs', { method: 'POST', body: JSON.stringify(corps) });
      toast(`Exécution lancée (${ARCH_LABEL[corps.arch]}).`, 'ok');
      this.attacher(r.run_id);
      if (window.Soutenance && (corps.arch === 'p2p' || corps.arch === 'orchestrateur')) window.Soutenance.suivre(r.run_id); // l'onglet Soutenance suit aussi
    } catch (e) {
      $('#btn-lancer').disabled = false;
      toast(e.message, 'err');
    }
  },

  attacher(runId) {
    if (this.player) { this.player.stop(); this.player = null; }
    if (this.es) { this.es.close(); this.es = null; }
    this.runId = runId;
    this.recus = 0;
    this.termine = false;
    this.arrete = false;
    this.view.reset();
    $('#imprevus-bar').innerHTML = '';
    this.setEtat('run', 'Connexion au flux...');
    this.connecter();
  },

  connecter() {
    if (this.termine || !this.runId) return;
    const id = this.runId;
    const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/flux?depuis=${this.recus}`);
    this.es = es;
    es.onmessage = (m) => {
      if (this.runId !== id) { es.close(); return; }
      let ev;
      try { ev = JSON.parse(m.data); } catch (e) { return; }
      if (ev.kind === 'fin_flux') {
        es.close();
        this.fin();
        return;
      }
      this.recus += 1;
      this.view.apply(ev, true);
    };
    es.onerror = () => {
      es.close();
      if (!this.termine && this.runId === id) setTimeout(() => this.connecter(), 1500);
    };
  },

  surEvenement(ev) {
    if (this.etat === 'replay') {
      if (ev.kind === 'phase') $('#run-phase').innerHTML = `<b>${esc(ev.nom)}</b> ${esc(ev.detail || '')}`;
      return;
    }
    if (ev.kind === 'run_start') {
      this.construireImprevus(ev.scenario);
      $('#run-phase').innerHTML = "<b>Préparation</b> calcul de l'optimum de référence et démarrage des agents...";
    }
    if (ev.kind === 'phase') {
      const attente = /attente/i.test(ev.nom) || /attente/i.test(ev.detail || '');
      const err = /erreur|arrêt/i.test(ev.nom);
      this.setEtat(err ? 'err' : attente ? 'wait' : 'run', `<b>${esc(ev.nom)}</b> ${esc(ev.detail || '')}`);
    }
    if (ev.kind === 'imprevu') {
      const b = $(`#imprevus-bar button[data-ev="${CSS.escape((ev.evenement || {}).id || '')}"]`);
      if (b) { b.classList.add('fait'); b.disabled = true; }
    }
    if (ev.kind === 'run_end') {
      const m = (ev.resultat && (ev.resultat.final || ev.resultat.metriques)) || {};
      if (this.arrete || (ev.resultat && ev.resultat.erreur)) {
        this.setEtat(this.arrete ? 'done' : 'err', this.arrete ? "<b>Arrêtée</b> depuis l'interface" : `<b>Erreur</b> ${esc(ev.resultat.erreur)}`);
        return;
      }
      const pl = m.placees !== undefined ? `${m.placees}/${m.soutenances} soutenances placées` : '';
      this.setEtat('done', `<b>Terminé</b> en ${duree(this.view.tMax)} ${pl ? `· ${pl}` : ''} ${m.violations !== undefined ? `· ${m.violations} règle(s) violée(s)` : ''}`);
    }
  },

  fin() {
    this.termine = true;
    this.view.terminerAffichage();
    if (this.etat !== 'done' && this.etat !== 'err') this.setEtat('done', `<b>Terminé</b> en ${duree(this.view.tMax)}`);
    Donnees.chargerRuns();
  },

  construireImprevus(scn) {
    const bar = $('#imprevus-bar');
    const evs = (scn && scn.evenements) || [];
    const profs = (scn && scn.profs) || [];
    const jours = (scn && scn.jours) || [];
    bar.innerHTML = `<span class="lbl" data-tip="Déclenchez un imprévu : le système l'annonce à l'agent concerné et l'architecture doit réparer le planning. Les imprévus sont traités après la planification initiale.">Imprévus</span>`
      + evs.map((e) => `<button class="btn small imp" data-ev="${esc(e.id)}" data-tip="${esc(e.description)}">${esc(this.court(e, scn))}</button>`).join('')
      + `<span class="malade-form" data-tip="Imprévu libre : choisissez un enseignant et un jour.">
          <select id="imp-prof">${profs.map((p) => `<option value="${esc(p.id)}">${esc(nomCourt(p.nom))}</option>`).join('')}</select>
          <select id="imp-jour">${jours.map((j) => `<option value="${esc(j)}">${esc(META.jours[j] || j)}</option>`).join('')}</select>
          <button class="btn small imp" id="imp-malade">malade</button></span>`;
    $$('button[data-ev]', bar).forEach((b) => b.addEventListener('click', () => this.imprevu({ evenement_id: b.dataset.ev }, b)));
    const bm = $('#imp-malade');
    if (bm) bm.addEventListener('click', () => this.imprevu({ type: 'prof_malade', prof: $('#imp-prof').value, jour: $('#imp-jour').value }));
    this.setEtat(this.etat);
  },

  court(e, scn) {
    const prof = (scn.profs || []).find((p) => p.id === e.prof);
    const salle = (scn.salles || []).find((s) => s.id === e.salle);
    if (e.type === 'prof_malade') return `${prof ? nomCourt(prof.nom) : e.prof} malade ${META.jours[e.jour] || e.jour}`;
    if (e.type === 'salle_fermee') return `${salle ? salle.nom : e.salle} fermée ${META.jours[e.jour] || e.jour}`;
    if (e.type === 'soutenance_ajoutee') return `soutenance ajoutée${e.soutenance ? ` (${e.soutenance.id})` : ''}`;
    return e.type;
  },

  async imprevu(corps, bouton) {
    if (!this.runId) return;
    try {
      const r = await api(`/api/runs/${encodeURIComponent(this.runId)}/imprevu`, { method: 'POST', body: JSON.stringify(corps) });
      if (bouton) { bouton.classList.add('fait'); bouton.disabled = true; }
      toast(`Imprévu envoyé : ${r.evenement.description}`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  },

  async terminer() {
    if (!this.runId) return;
    try {
      await api(`/api/runs/${encodeURIComponent(this.runId)}/terminer`, { method: 'POST' });
      toast('Fin demandée : l\'exécution se termine après l\'étape en cours.');
    } catch (e) { toast(e.message, 'err'); }
  },

  async arreter(btn) {
    if (!btn.classList.contains('confirm')) {
      btn.classList.add('confirm');
      btn.textContent = 'Confirmer ?';
      setTimeout(() => { btn.classList.remove('confirm'); btn.textContent = 'Arrêter'; }, 3000);
      return;
    }
    btn.classList.remove('confirm');
    btn.textContent = 'Arrêter';
    try {
      this.arrete = true;
      await api(`/api/runs/${encodeURIComponent(this.runId)}/arreter`, { method: 'POST' });
      toast('Exécution interrompue.');
    } catch (e) { toast(e.message, 'err'); }
  },

  async rejouer() {
    const id = $('#sel-replay').value;
    if (!id) { toast('Aucune exécution à rejouer.', 'err'); return; }
    let evs;
    try { evs = await api(`/api/runs/${encodeURIComponent(id)}/trace`); } catch (e) { toast(e.message, 'err'); return; }
    if (this.es) { this.es.close(); this.es = null; }
    if (this.player) this.player.stop();
    this.termine = true;
    this.runId = null;
    this.view.reset();
    $('#imprevus-bar').innerHTML = '';
    this.setEtat('replay', `Rejoue l'exécution <b>${esc(id)}</b> à la vitesse ×${$('#sel-vitesse').value}`);
    $('#btn-pause').textContent = 'Pause';
    this.player = new Player([{ events: evs, view: this.view }], Number($('#sel-vitesse').value), {
      onFin: () => { this.setEtat('done', `<b>Replay terminé</b> : ${esc(id)}`); this.player = null; },
    });
    this.view.enCours = true;
    this.player.start();
  },

  async reprendreSiEnCours() {
    const r = Donnees.runs.find((x) => x.en_cours);
    if (r) {
      toast('Une exécution est en cours : reprise de l\'affichage en direct.');
      this.attacher(r.run_id);
    }
  },
};

/* ================================ onglet Comparer ================================ */
const Comparer = {
  init() {
    this.va = new RunView($('#view-a'), { compact: true });
    this.vb = new RunView($('#view-b'), { compact: true });
    this.player = null;
    this.traces = null;
    $('#btn-cmp-lancer').addEventListener('click', () => this.lancer());
    $('#btn-cmp-pause').addEventListener('click', () => {
      if (!this.player) return;
      $('#btn-cmp-pause').textContent = this.player.pause() ? 'Pause' : 'Reprendre';
    });
    $('#btn-cmp-final').addEventListener('click', () => this.tableau());
    $('#sel-cmp-vitesse').addEventListener('change', () => { if (this.player) this.player.setVitesse(Number($('#sel-cmp-vitesse').value)); });
  },

  async lancer() {
    const a = $('#sel-cmp-a').value;
    const b = $('#sel-cmp-b').value;
    if (!a || !b) { toast('Choisissez deux exécutions.', 'err'); return; }
    let ta;
    let tb;
    try {
      [ta, tb] = await Promise.all([api(`/api/runs/${encodeURIComponent(a)}/trace`), api(`/api/runs/${encodeURIComponent(b)}/trace`)]);
    } catch (e) { toast(e.message, 'err'); return; }
    if (this.player) this.player.stop();
    this.va.reset();
    this.vb.reset();
    this.traces = [{ id: a, ev: ta }, { id: b, ev: tb }];
    const titre = (ev, id) => {
      const s = ev.find((x) => x.kind === 'run_start') || {};
      return `<span class="badge ${esc(s.arch || '')}">${esc(ARCH_LABEL[s.arch] || s.arch || '?')}</span> ${esc((s.scenario && s.scenario.titre) || id)}`;
    };
    $('#cmp-title-a').innerHTML = `A · ${titre(ta, a)}`;
    $('#cmp-title-b').innerHTML = `B · ${titre(tb, b)}`;
    $('#cmp-table').classList.add('hidden');
    $('#btn-cmp-pause').disabled = false;
    $('#btn-cmp-pause').textContent = 'Pause';
    $('#btn-cmp-final').disabled = false;
    this.va.enCours = true;
    this.vb.enCours = true;
    this.player = new Player([{ events: ta, view: this.va }, { events: tb, view: this.vb }], Number($('#sel-cmp-vitesse').value), {
      onTick: (vt) => { $('#cmp-horloge').textContent = duree(vt); },
      onFin: () => { $('#btn-cmp-pause').disabled = true; this.tableau(); },
    });
    this.player.start();
  },

  tableau() {
    if (!this.traces) return;
    const [A, B] = this.traces.map((t) => mesuresFinales(t.ev));
    const lignes = [
      ['Soutenances placées', (m) => m.placees, (m) => `${nf(m.placees)} / ${nf(m.soutenances)}`, 'haut'],
      ['Optimum possible (solveur)', (m) => m.optimum_placees, (m) => nf(m.optimum_placees), null],
      ['Règles violées', (m) => m.violations, (m) => nf(m.violations), 'bas'],
      ['Préférences respectées', (m) => m.score_preferences, (m) => pct(m.score_preferences), 'haut'],
      ['Écart de charge', (m) => m.ecart_charge, (m) => nf(m.ecart_charge, 2), 'bas'],
      ['Messages A2A', (m) => m.messages, (m) => nf(m.messages), 'bas'],
      ['Appels au LLM', (m) => m.appels_llm, (m) => nf(m.appels_llm), 'bas'],
      ['Tokens', (m) => m.tokens, (m) => nf(m.tokens), 'bas'],
      ['Durée totale', (m) => m.duree_s, (m) => duree(m.duree_s), 'bas'],
      ['Créneaux privés révélés', (m) => m.revele_creneaux, (m) => nf(m.revele_creneaux), 'bas'],
      ['Préférences révélées', (m) => m.revele_preferences, (m) => nf(m.revele_preferences), 'bas'],
    ];
    const cell = (val, autre, sens, txt) => {
      let mieux = false;
      if (sens && typeof val === 'number' && typeof autre === 'number' && val !== autre) mieux = sens === 'haut' ? val > autre : val < autre;
      return `<td class="${mieux ? 'mieux' : ''}">${txt}</td>`;
    };
    const h = `<div class="panel-h"><h2>Résultat final du duel</h2><span class="hint">en vert : la meilleure valeur de la ligne. Une seule exécution de chaque côté : à confirmer par la campagne de mesures.</span></div>
      <table class="cmp"><thead><tr><th>Mesure</th><th>A · ${esc(ARCH_LABEL[A.arch] || A.arch || '')}</th><th>B · ${esc(ARCH_LABEL[B.arch] || B.arch || '')}</th></tr></thead><tbody>
      ${lignes.map(([nom, get, fmt, sens]) => `<tr><td>${esc(nom)}</td>${cell(get(A), get(B), sens, fmt(A))}${cell(get(B), get(A), sens, fmt(B))}</tr>`).join('')}
      </tbody></table>`;
    const el = $('#cmp-table');
    el.innerHTML = h;
    el.classList.remove('hidden');
  },
};

function mesuresFinales(evs) {
  let m = {};
  let messages = 0;
  let llm = 0;
  let tokens = 0;
  let tMax = 0;
  let arch = null;
  let total = null;
  const placees = new Set();
  for (const ev of evs) {
    if (typeof ev.t === 'number') tMax = Math.max(tMax, ev.t);
    if (ev.kind === 'run_start') { arch = ev.arch; total = ((ev.scenario || {}).soutenances || []).length; }
    if (ev.kind === 'message' && ev.compte !== false) messages += 1;
    if (ev.kind === 'llm') { llm += 1; tokens += (ev.tokens_entree || 0) + (ev.tokens_sortie || 0); }
    if (ev.kind === 'planning' && ev.affectation) {
      if (ev.action === 'ajout') placees.add(ev.affectation.soutenance); else placees.delete(ev.affectation.soutenance);
    }
    if (ev.kind === 'imprevu' && ev.evenement && ev.evenement.type === 'soutenance_ajoutee') total = (total || 0) + 1;
    if (ev.kind === 'metriques') m = { ...m, ...ev };
    if (ev.kind === 'run_end' && ev.resultat && (ev.resultat.final || ev.resultat.metriques)) {
      const r = ev.resultat.final || ev.resultat.metriques;
      Object.keys(r).forEach((k) => { if (r[k] !== null && r[k] !== undefined && typeof r[k] !== 'object') m[k] = r[k]; });
    }
  }
  return {
    arch,
    placees: m.placees ?? placees.size,
    soutenances: m.soutenances ?? total,
    optimum_placees: m.optimum_placees,
    violations: m.violations,
    score_preferences: m.score_preferences,
    ecart_charge: m.ecart_charge,
    messages: m.messages ?? messages,
    appels_llm: m.appels_llm ?? llm,
    tokens: m.tokens ?? tokens,
    duree_s: m.duree_s ?? tMax,
    revele_creneaux: m.revele_creneaux,
    revele_preferences: m.revele_preferences,
  };
}

/* ================================ onglet Campagne ================================ */
const Campagne = {
  init() {
    $('#btn-camp-maj').addEventListener('click', () => this.charger());
    setInterval(() => { if ($('#tab-campagne').classList.contains('active')) this.charger(); }, 20000);
  },
  async charger() {
    let d;
    try { d = await api('/api/campagne'); } catch (e) { $('#camp-contenu').innerHTML = `<div class="vide">${esc(e.message)}</div>`; return; }
    const el = $('#camp-contenu');
    if (!d.etat && !d.resume && !(d.figures || []).length && !d.resume_md) {
      el.innerHTML = '<div class="vide">Aucune campagne n\'a encore tourné sur cette machine.<br>Elle se lance depuis un terminal (voir le README) et écrit ses résultats dans <code>results/campagne/</code>. Cette page se mettra à jour toute seule.</div>';
      return;
    }
    let h = '';
    if (d.etat) h += this.etat(d.etat);
    if (d.resume) h += `<h3 style="margin:14px 0 6px">Résultats</h3>${this.donnees(d.resume)}`;
    if (d.resume_md) h += `<details style="margin:10px 0"><summary style="cursor:pointer;color:var(--muted)">Résumé texte (resume.md)</summary><div class="md">${esc(d.resume_md)}</div></details>`;
    if ((d.figures || []).length) {
      h += `<h3 style="margin:14px 0 8px">Figures</h3><div class="figs">${d.figures.map((f) => `<figure><img src="/api/campagne/figures/${encodeURIComponent(f)}" alt="${esc(f)}" loading="lazy"><figcaption>${esc(f.replace(/\.png$/i, '').replace(/[_-]+/g, ' '))}</figcaption></figure>`).join('')}</div>`;
    }
    el.innerHTML = h;
  },
  etat(e) {
    const fait = e.faites ?? e.fait ?? e.done ?? e.executions_faites;
    const total = e.total ?? e.executions_total;
    let h = '<div class="camp-prog">';
    if (typeof fait === 'number' && typeof total === 'number' && total > 0) {
      h += `<div class="bar"><i style="width:${(100 * fait) / total}%"></i></div>
        <div class="camp-stats"><div><b>${fait} / ${total}</b>exécutions faites</div>
        <div><b>${nf((100 * fait) / total, 0)} %</b>avancement</div>
        ${e.fin_estimee ? `<div><b>${esc(e.fin_estimee)}</b>fin estimée</div>` : ''}
        ${e.en_cours ? `<div><b>${esc(typeof e.en_cours === 'string' ? e.en_cours : 'oui')}</b>en cours</div>` : ''}</div>`;
    }
    const autres = Object.entries(e).filter(([k, v]) => !['faites', 'fait', 'done', 'executions_faites', 'total', 'executions_total', 'fin_estimee'].includes(k) && (typeof v !== 'object' || v === null));
    if (autres.length) h += `<table class="data" style="margin-top:12px;max-width:640px"><tbody>${autres.map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`;
    return `${h}</div>`;
  },
  donnees(r, titre = '') {
    if (Array.isArray(r)) {
      if (!r.length) return '';
      if (typeof r[0] !== 'object') return `<p>${esc(r.join(', '))}</p>`;
      const cols = [...new Set(r.flatMap((o) => Object.keys(o)))];
      return `${titre ? `<h3 style="margin:10px 0 4px">${esc(titre)}</h3>` : ''}<div style="overflow:auto"><table class="data"><thead><tr>${cols.map((c) => `<th>${esc(c.replace(/_/g, ' '))}</th>`).join('')}</tr></thead><tbody>${r.map((o) => `<tr>${cols.map((c) => `<td>${esc(this.val(o[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
    if (r && typeof r === 'object') {
      const vals = Object.values(r);
      if (vals.length && vals.every((v) => v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x !== 'object' || x === null))) {
        const lignes = Object.entries(r).map(([k, v]) => ({ '': k, ...v }));
        return this.donnees(lignes, titre);
      }
      let h = titre ? `<h3 style="margin:10px 0 4px">${esc(titre)}</h3>` : '';
      const simples = Object.entries(r).filter(([, v]) => typeof v !== 'object' || v === null);
      if (simples.length) h += `<table class="data" style="max-width:640px"><tbody>${simples.map(([k, v]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td>${esc(this.val(v))}</td></tr>`).join('')}</tbody></table>`;
      Object.entries(r).filter(([, v]) => v && typeof v === 'object').forEach(([k, v]) => { h += this.donnees(v, k.replace(/_/g, ' ')); });
      return h;
    }
    return `<p>${esc(r)}</p>`;
  },
  val(v) {
    if (typeof v === 'number') return Number.isInteger(v) ? nf(v) : nf(v, Math.abs(v) < 10 ? 2 : 1);
    if (v === null || v === undefined) return 'n/d';
    return String(v);
  },
};

/* ================================ santé, onglets, démarrage ================================ */
async function sante() {
  try {
    const s = await api('/api/sante');
    const po = $('#pill-ollama');
    if (s.ollama) {
      const m = (s.modeles_charges || [])[0];
      po.className = `pill ${m && m.gpu_pct < 100 ? 'warn' : 'ok'}`;
      po.textContent = m ? `Ollama ${s.version || ''} · ${m.nom} · ${m.gpu_pct} % GPU` : `Ollama ${s.version || ''} · modèle pas encore chargé`;
    } else {
      po.className = 'pill bad';
      po.textContent = 'Ollama arrêté (le faux LLM reste possible)';
    }
    const pm = $('#pill-moteur');
    pm.className = `pill ${s.moteur === 'moteur réel' ? 'ok' : 'warn'}`;
    pm.textContent = s.moteur === 'moteur réel' ? 'Moteur réel' : 'Simulation';
    pm.setAttribute('data-tip', s.moteur === 'moteur réel'
      ? 'Les exécutions lancent les vrais agents A2A (un serveur par agent).'
      : `Le moteur réel n'est pas encore disponible : l'interface utilise une simulation pour être testée.${s.erreur_moteur ? ` (${s.erreur_moteur})` : ''}`);
  } catch (e) {
    $('#pill-ollama').className = 'pill bad';
    $('#pill-ollama').textContent = 'serveur injoignable';
  }
}

function initOnglets() {
  $$('#tabs button').forEach((b) => b.addEventListener('click', () => {
    $$('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'comparer') Donnees.chargerRuns();
    if (b.dataset.tab === 'campagne') Campagne.charger();
  }));
}

function initComprendre() {
  $('#glossaire').innerHTML = MESURES.map((m) => `<div><b>${esc(m.titre)}</b><span>${esc(m.aide)}</span></div>`).join('')
    + '<div><b>Repli</b><span>Quand le LLM renvoie trois fois une réponse invalide, le code prend une décision par défaut. C\'est compté et signalé : peu de replis = modèle fiable.</span></div>'
    + '<div><b>Optimum</b><span>Le meilleur planning possible, calculé par le solveur exact OR-Tools avec une vue complète du problème. Sert de plafond de comparaison.</span></div>';
  $('#legende-comprendre').innerHTML = FAMILLES.map((f) => `<span><b><i style="background:${f.hex}"></i>${esc(f.label)}</b><em>${esc(f.desc)} Types : ${f.types.join(', ')}.</em></span>`).join('')
    + '<span><b><i style="background:var(--c-llm)"></i>Agent qui réfléchit</b><em>La pastille pulse en rose pendant qu\'elle attend la décision du LLM.</em></span>'
    + '<span><b><i style="background:var(--warn)"></i>Anneau de charge</b><em>L\'anneau autour d\'un enseignant se remplit avec ses jurys acceptés ; il devient jaune quand son maximum est atteint. Pastille rouge : enseignant malade.</em></span>';
}

async function demarrer() {
  try {
    const m = await api('/api/meta');
    Object.assign(META.domaines, m.domaines || {});
    Object.assign(META.jours, m.jours || {});
    if (m.expert_min) META.expert_min = m.expert_min;
  } catch (e) { /* valeurs par défaut */ }
  initOnglets();
  initComprendre();
  Direct.init();
  Comparer.init();
  Campagne.init();
  await Promise.all([Donnees.chargerScenarios(), Donnees.chargerRuns(), sante()]);
  setInterval(sante, 8000);
  Direct.reprendreSiEnCours();
}
demarrer();
