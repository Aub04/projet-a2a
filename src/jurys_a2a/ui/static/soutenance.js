/* Mode Soutenance du Labo : une vue claire, pensée pour le vidéoprojecteur et pour répondre au jury.
 *
 *   - à gauche, le graphe des agents : l'agent qui parle s'allume, 🧠 quand il interroge le LLM ;
 *   - à droite, la conversation façon messagerie : un appel à plusieurs collègues = une seule bulle, les
 *     réponses sont regroupées dessous, les accusés de réception deviennent des ✓✓, les échanges avec le
 *     service des salles sont de petites notes grises ;
 *   - en haut, quatre chiffres clés, chacun avec un bouton « D'où ça sort ? » qui montre le calcul réel ;
 *   - en bas, la lecture (pause, étape suivante, vitesse) ou, en direct, les imprévus et « Terminer ».
 *
 * Mêmes événements que le mode expert : /api/runs/<id>/trace (rejeu) ou /api/runs/<id>/flux (direct, SSE).
 * S'appuie sur les utilitaires de app.js, chargé avant : $, $$, esc, nf, duree, api, toast, META,
 * DECISION_LABEL, initiales, slotLabel, prefsTextes.
 */
(() => {
  'use strict';

  /* ================================ constantes ================================ */
  const COUL = { p2p: '#0b5394', orchestrateur: '#38761d', salles: '#555555', systeme: '#888888' };
  const PALETTE = ['#0b5394', '#134f5c', '#674ea7', '#a64d79', '#38761d', '#783f04', '#1c4587', '#45818e', '#666666', '#351c75'];
  const ARCH_NOM = { p2p: 'Pair-à-pair', orchestrateur: 'Orchestrateur' };
  const CIVILITES = ['Mme', 'M.', 'Mlle', 'Dr', 'Pr'];

  // requêtes regroupées en une seule bulle quand un agent envoie la même chose à plusieurs agents d'un coup
  const GROUPABLES = new Set(['appel_candidatures', 'attribution', 'annulation', 'demande_infos', 'proposition',
    'planning_final', 'demarrer']);
  const ALERTES = new Set(['refus', 'annulation', 'desistement', 'salle_annulee', 'signalement_imprevu', 'salle_indisponible', 'erreur']);
  // décision du LLM qui produit la réponse d'un agent à une requête groupée
  const REQUETE_DE_DECISION = { candidature: 'appel_candidatures', revue_planning: 'proposition' };
  const FENETRE_GROUPE = 1.0; // secondes (temps de l'exécution) pour rattacher une requête à une bulle groupée

  // ce que veut dire chaque type de message (fenêtre « D'où ça sort ? » des messages)
  const TYPE_CLAIR = {
    appel_candidatures: 'le tuteur demande à un collègue s’il peut être juré',
    candidature: 'un collègue se propose, avec ses créneaux',
    declin: 'un collègue décline',
    attribution: 'le tuteur attribue le jury à un juré',
    acceptation: 'le juré confirme',
    refus: 'le juré refuse (pris entre-temps)',
    annulation: 'une attribution est annulée',
    desistement: 'un juré se désiste (malade)',
    creneaux_libres: 'question au service des salles : quels créneaux ont une salle libre ?',
    salles_libres: 'réponse du service des salles : les créneaux libres',
    reservation_salle: 'réservation d’une salle',
    salle_reservee: 'réponse : la salle est réservée',
    salle_indisponible: 'réponse : plus de salle à ce créneau',
    liberation_salle: 'libération d’une salle',
    salle_annulee: 'le service des salles annule une réservation (salle fermée)',
    demande_infos: 'l’orchestrateur demande disponibilités, expertises et préférences',
    infos: 'réponse : disponibilités, expertises et préférences',
    etat_salles: 'l’orchestrateur demande l’état des salles',
    salles_etat: 'réponse : l’état des salles',
    proposition: 'l’orchestrateur propose à un enseignant sa partie du planning',
    avis: 'réponse : l’enseignant accepte ou objecte',
    reservation_lot: 'réservation des salles en une fois',
    salles_reservees: 'réponse : les salles réservées',
    planning_final: 'planning définitif envoyé à un enseignant',
    signalement_imprevu: 'un agent signale un imprévu à l’orchestrateur',
    ack: 'accusé de réception (« bien reçu »)',
  };

  /* ================================ utilitaires ================================ */
  const sidDe = (x) => (x && typeof x === 'object' ? x.id : x) || null;
  const pl = (n, s, p) => (n > 1 ? p : s);
  const maj1 = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const clone = (o) => JSON.parse(JSON.stringify(o || {}));
  const jsonBloc = (o) => `<pre class="sv-pre">${esc(JSON.stringify(o, null, 2))}</pre>`;

  function nomJury(nom) { // « Mme Claire Martin » → « Mme Martin »
    const mots = String(nom || '').split(/\s+/).filter(Boolean);
    if (mots.length >= 3 && CIVILITES.includes(mots[0])) return `${mots[0]} ${mots.slice(2).join(' ')}`;
    return nom || '?';
  }

  // identifiants de soutenance cités par un message (sert au filtre E01, E02…)
  function sidsMessage(ev) {
    const out = new Set();
    const c = ev.contenu || {};
    const ajoute = (x) => { const s = sidDe(x); if (s && /^E\d+/.test(s)) out.add(s); };
    ajoute(c.soutenance);
    (c.part || []).forEach((p) => ajoute(p.soutenance));
    (c.affectations || []).forEach((p) => ajoute(p.soutenance));
    (c.soutenances || []).forEach(ajoute);
    if (c.salles && typeof c.salles === 'object' && !Array.isArray(c.salles)) Object.keys(c.salles).forEach(ajoute);
    if (c.evenement && c.evenement.soutenance) ajoute(c.evenement.soutenance);
    return out;
  }
  function sidsLlm(ev) {
    const out = new Set();
    const q = String(ev.question || '');
    if (ev.decision === 'planifier') ((ev.reponse || {}).affectations || []).forEach((a) => a.soutenance && out.add(a.soutenance));
    else if (ev.decision === 'revue_planning') [...q.matchAll(/pour (E\d+)/g)].forEach((m) => out.add(m[1]));
    else { const m = q.match(/soutenance (E\d+)/); if (m) out.add(m[1]); }
    return out;
  }

  // phrase « décision » d'une réponse du LLM, à partir de la vraie réponse (et de la question pour décoder l'option)
  function optionJury(ev) {
    const opt = ev.reponse && ev.reponse.option;
    if (!opt) return null;
    const ligne = String(ev.question || '').split('\n').find((l) => l.startsWith(`- ${opt} : `));
    if (!ligne) return null;
    const m = ligne.slice(`- ${opt} : `.length).match(/^(.+?) \(.*?\) \+ (.+?) \(.*\), ([^,]+)$/);
    return m ? `choisit ${nomJury(m[1])} + ${nomJury(m[2])}, ${m[3]}` : null;
  }
  function decisionTexte(ev) {
    const r = ev.reponse || {};
    switch (ev.decision) {
      case 'candidature': return r.candidat ? `se propose : ${(r.creneaux || []).map(slotLabel).join(', ')}` : 'décline';
      case 'choix_jury': return optionJury(ev) || `choisit l’option ${r.option || '?'}`;
      case 'revue_planning': return r.accepte ? 'accepte sa partie du planning' : `objecte (${(r.objections || []).length} objection(s))`;
      case 'planifier': {
        const a = r.affectations || [];
        return `place ${a.length} ${pl(a.length, 'soutenance', 'soutenances')} : ${a.map((x) => x.soutenance).join(', ')}`;
      }
      default: return '';
    }
  }
  function motifLlm(ev) {
    const r = ev.reponse || {};
    if (r.motif) return r.motif;
    if (Array.isArray(r.objections) && r.objections.length) return r.objections.map((o) => o.motif).filter(Boolean).join(' ; ');
    return '';
  }

  // icône et couleur d'un séparateur de phase
  function stylePhase(nom) {
    const n = String(nom || '').toLowerCase();
    if (n.startsWith('imprévu traité')) return ['ok', ''];
    if (n.startsWith('imprévu')) return ['imprevu', ''];
    if (n.includes('escalade')) return ['alerte', ''];
    if (n.includes('erreur') || n.includes('arrêt')) return ['alerte', ''];
    if (n.includes('arbitrage')) return ['attention', ''];
    if (n.includes('réparation')) return ['attention', ''];
    if (n.includes('correction')) return ['attention', ''];
    if (n.includes('terminé')) return ['ok', ''];
    if (n.includes('attente')) return ['neutre', ''];
    return ['neutre', ''];
  }

  /* ================================ état d'une exécution ================================ */
  class Etat {
    constructor() { this.reset(); }
    reset() {
      this.runId = null;
      this.arch = null;
      this.mode = null;
      this.modele = null;
      this.scn = null;
      this.agents = [];
      this.couleurs = {};
      this.affectations = {};
      this.compteurs = { messages: 0, systeme: 0, ack: 0, llm: 0, replis: 0 };
      this.parType = {};
      this.metriques = {};
      this.resultat = null;
      this.parReq = {};      // id de requête → { item, membre }
      this.llms = {};        // id d'appel au LLM → { start, fin, item, lien, agent, decision }
      this.revele = { creneaux: new Set(), prefs: new Set(), copies: 0, appels: 0, candidatures: 0, infos: 0 };
      this.escaladees = new Map();
      this.malades = {};
      this.tMax = 0;
      this.fini = false;
    }
    prof(id) { return this.scn ? (this.scn.profs || []).find((p) => p.id === id) : null; }
    soutenance(id) { return this.scn ? (this.scn.soutenances || []).find((s) => s.id === id) : null; }
    nomAgent(id) {
      const p = this.prof(id);
      if (p) return p.nom;
      const a = this.agents.find((x) => x.id === id);
      if (a) return a.nom;
      return { orchestrateur: 'Orchestrateur', salles: 'Service des salles', systeme: 'Système' }[id] || id || '?';
    }
    nomSalle(id) {
      if (!id) return 'salle à attribuer';
      const s = this.scn ? (this.scn.salles || []).find((x) => x.id === id) : null;
      return s ? s.nom : id;
    }
    role(id) {
      if (['orchestrateur', 'salles', 'systeme'].includes(id)) return id;
      return 'prof';
    }
    nbPlacees() {
      return ((this.scn && this.scn.soutenances) || []).filter((s) => this.affectations[s.id]).length;
    }
    charge(id) { return Object.values(this.affectations).filter((a) => (a.jury || []).includes(id)).length; }
  }

  /* ================================ graphe des agents ================================ */
  class Graphe {
    constructor(svgEl, sv) {
      this.svg = svgEl;
      this.sv = sv;
      this.noeuds = {};
      this.marqueurs = {};
      this.dureeTrait = 1800;
      this.gTraits = null;
      this.fixe = false;        // mode « étape suivante » : les traits restent jusqu'à l'étape suivante
      this.fixes = [];
      this.parlants = new Set();
      new ResizeObserver(() => this.disposer()).observe(svgEl);
    }

    construire() {
      const S = this.sv.S;
      this.svg.innerHTML = '';
      this.marqueurs = {};
      this.fixes = [];
      this.parlants = new Set();
      this.defs = svg('defs', {}, this.svg);
      this.gCentre = svg('g', {}, this.svg);
      this.gTraits = svg('g', {}, this.svg);
      this.gNoeuds = svg('g', {}, this.svg);
      this.noeuds = {};
      const ids = S.agents.map((a) => a.id);
      if (S.arch === 'p2p' || S.arch === 'orchestrateur') ids.push('systeme');
      ids.forEach((id) => this.creer(id));
      this.disposer();
    }

    creer(id) {
      const S = this.sv.S;
      const role = S.role(id);
      const g = svg('g', { class: `sv-n ${role}` }, this.gNoeuds);
      const disc = svg('circle', { class: 'sv-n-disc' }, g);
      const ini = svg('text', { class: 'sv-n-ini' }, g);
      ini.textContent = role === 'prof' ? initiales(S.nomAgent(id)) : { orchestrateur: 'ORCH', salles: 'SAL', systeme: 'SYS' }[role];
      const nom = svg('text', { class: 'sv-n-nom' }, g);
      nom.textContent = role === 'prof' ? nomJury(S.nomAgent(id)) : { orchestrateur: 'Orchestrateur', salles: 'Service des salles', systeme: 'Système' }[role];
      const sous = svg('text', { class: 'sv-n-sous' }, g);
      const bulle = svg('g', { class: 'sv-n-pense' }, g); // petit badge 🧠 : l'agent attend la réponse du LLM
      svg('circle', { r: 15 }, bulle);
      const bt = svg('text', {}, bulle);
      bt.textContent = 'IA';
      g.style.setProperty('--c', this.sv.couleur(id));
      g.addEventListener('click', () => this.sv.panneauAgent(id));
      this.noeuds[id] = { id, role, g, disc, ini, nom, sous, bulle, x: 0, y: 0, r: 30, pens: 0 };
      this.majSous(id);
    }

    // positions recalculées à la taille réelle du cadre : 1 unité SVG = 1 pixel, textes à taille fixe
    disposer() {
      if (!this.gNoeuds) return;
      const w = Math.max(320, this.svg.clientWidth || 600);
      const h = Math.max(260, this.svg.clientHeight || 480);
      this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      const profs = Object.values(this.noeuds).filter((n) => n.role === 'prof');
      const r = Math.max(24, Math.min(36, Math.min(w, h) / 15));
      const cx = w / 2;
      const cy = h / 2 - 14; // un peu au-dessus du milieu : les noms sont sous les cercles
      const rx = Math.max(80, w / 2 - 74);
      const ry = Math.max(70, h / 2 - r - 38);
      // nombre pair d'enseignants : on décale d'un demi-pas pour avoir un haut et un bas « plats » (moins de chevauchements)
      const decalage = profs.length % 2 === 0 ? Math.PI / Math.max(1, profs.length) : 0;
      profs.forEach((n, i) => {
        const ang = -Math.PI / 2 + decalage + (2 * Math.PI * i) / Math.max(1, profs.length);
        this.placer(n, cx + rx * Math.cos(ang), cy + ry * Math.sin(ang), r);
      });
      Object.values(this.noeuds).forEach((n) => {
        if (n.role === 'orchestrateur') this.placer(n, cx, cy, r * 1.3);
        if (n.role === 'salles') this.placer(n, w - 30, 34, r * 0.62); // coin haut droit, en miroir du système
        if (n.role === 'systeme') this.placer(n, 46, 34, r * 0.62);
      });
      this.gCentre.innerHTML = '';
      if (this.sv.S.arch === 'p2p') {
        const t1 = svg('text', { x: cx, y: cy - 6, class: 'sv-centre' }, this.gCentre);
        t1.textContent = 'pair-à-pair';
        const t2 = svg('text', { x: cx, y: cy + 18, class: 'sv-centre petit' }, this.gCentre);
        t2.textContent = 'personne ne commande';
      }
    }

    placer(n, x, y, r) {
      n.x = x;
      n.y = y;
      n.r = r;
      n.g.setAttribute('transform', `translate(${x.toFixed(1)},${y.toFixed(1)})`);
      n.disc.setAttribute('r', r.toFixed(1));
      const petit = n.role === 'systeme' || n.role === 'salles';
      n.ini.style.fontSize = `${petit ? 13 : n.role === 'orchestrateur' ? 17 : 18}px`;
      n.nom.setAttribute('y', (r + 21).toFixed(1));
      n.sous.setAttribute('y', (r + 40).toFixed(1));
      n.bulle.setAttribute('transform', `translate(${(r * 0.8).toFixed(1)},${(-r * 0.8).toFixed(1)})`);
      if (n.role === 'systeme') { n.nom.setAttribute('x', r + 8); n.nom.setAttribute('y', 6); n.nom.style.textAnchor = 'start'; }
      if (n.role === 'salles') { n.nom.setAttribute('x', -r - 8); n.nom.setAttribute('y', 6); n.nom.style.textAnchor = 'end'; }
    }

    majSous(id) {
      const n = this.noeuds[id];
      const S = this.sv.S;
      if (!n) return;
      if (n.role === 'prof') {
        const p = S.prof(id);
        const mal = S.malades[id];
        n.g.classList.toggle('malade', !!mal);
        n.sous.textContent = mal ? `malade ${META.jours[mal] || mal}` : p ? `${S.charge(id)}/${p.max_jurys} jurys` : '';
      } else if (n.role === 'orchestrateur') n.sous.textContent = 'coordonne';
      else n.sous.textContent = '';
    }
    majCharges() { Object.keys(this.noeuds).forEach((id) => this.majSous(id)); }

    marqueur(c) {
      if (this.marqueurs[c]) return this.marqueurs[c];
      const id = `svm${Object.keys(this.marqueurs).length}`;
      const m = svg('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, this.defs);
      svg('path', { d: 'M0,0 L10,5 L0,10 z', fill: c }, m);
      this.marqueurs[c] = id;
      return id;
    }

    // un message : l'expéditeur s'allume, un trait va vers le destinataire puis s'efface
    parle(de, vers, reponse, anim) {
      const a = this.noeuds[de];
      if (!a || !anim) return; // rejeu silencieux (saut dans la barre) : rien ne s'allume
      clearTimeout(a.tParle);
      a.g.classList.add('parle');
      if (this.fixe) this.parlants.add(a);
      else a.tParle = setTimeout(() => a.g.classList.remove('parle'), Math.max(500, this.dureeTrait * 0.8));
      const b = this.noeuds[vers];
      if (!b || !anim || document.hidden || this.gTraits.childElementCount > 40) return;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L = Math.hypot(dx, dy) || 1;
      const ux = dx / L;
      const uy = dy / L;
      const c = this.sv.couleur(de);
      const trait = svg('line', {
        x1: (a.x + ux * (a.r + 4)).toFixed(1), y1: (a.y + uy * (a.r + 4)).toFixed(1),
        x2: (b.x - ux * (b.r + 6)).toFixed(1), y2: (b.y - uy * (b.r + 6)).toFixed(1),
        stroke: c, class: `sv-trait${reponse ? ' rep' : ''}`, 'marker-end': `url(#${this.marqueur(c)})`,
      }, this.gTraits);
      if (this.fixe) { trait.classList.add('fixe'); this.fixes.push(trait); return; }
      trait.style.animationDuration = `${this.dureeTrait}ms`;
      setTimeout(() => trait.remove(), this.dureeTrait + 50);
    }

    effacerFixes() {
      this.fixes.forEach((t) => t.remove());
      this.fixes = [];
      this.parlants.forEach((n) => n.g.classList.remove('parle'));
      this.parlants.clear();
    }

    pense(id, delta) {
      const n = this.noeuds[id];
      if (!n) return;
      n.pens = Math.max(0, n.pens + delta);
      n.g.classList.toggle('pense', n.pens > 0);
    }
    stopPensees() { Object.values(this.noeuds).forEach((n) => { n.pens = 0; n.g.classList.remove('pense'); }); }

    focus(ids) {
      Object.values(this.noeuds).forEach((n) => {
        n.g.classList.toggle('focus', !!ids && ids.includes(n.id));
        n.g.classList.toggle('estompe', !!ids && !ids.includes(n.id));
      });
    }
  }

  /* ================================ conversation ================================ */
  class Conversation {
    constructor(el, sv) {
      this.el = el;
      this.sv = sv;
      this.filtre = null;
      this.colle = true;
      this.dernierAuto = 0;
      el.addEventListener('scroll', () => {
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 90) { this.colle = true; $('#sv-bas').classList.add('hidden'); return; }
        // on ne décroche que si l'utilisateur est remonté (pas quand le contenu a grandi entre deux images)
        if (el.scrollTop < this.dernierAuto - 4) this.colle = false;
      });
      el.addEventListener('click', (e) => this.clic(e));
      this.reset();
    }

    reset(message) {
      this.items = [];
      this.colle = true;
      this.el.innerHTML = `<div class="sv-vide">${message || 'Choisissez une exécution.'}</div>`;
      this.vierge = true;
      $('#sv-bas').classList.add('hidden');
    }

    ajouter(item) {
      if (this.vierge) { this.el.innerHTML = ''; this.vierge = false; }
      item.i = this.items.length;
      item.sids = item.sids || new Set();
      this.items.push(item);
      item.el = document.createElement('div');
      item.el.dataset.i = String(item.i);
      this.el.appendChild(item.el);
      this.rendre(item);
      this.defiler();
      return item;
    }

    maj(item) {
      if (!item || !item.el) return;
      this.rendre(item);
      this.defiler();
    }

    rendre(item) {
      const { cls, html } = this.sv.rendu(item);
      item.el.className = `sv-it sv-${item.kind}${cls ? ` ${cls}` : ''}${this.visible(item) ? '' : ' sv-cache'}`;
      item.el.innerHTML = html;
    }

    visible(item) { return !this.filtre || item.toujours || item.sids.has(this.filtre); }

    filtrer(sid) {
      this.filtre = sid;
      this.items.forEach((it) => it.el.classList.toggle('sv-cache', !this.visible(it)));
      this.colle = true;
      this.defiler();
    }

    defiler() {
      if (this.colle) {
        if (this._raf) return;
        this._raf = requestAnimationFrame(() => { this._raf = null; this.el.scrollTop = this.el.scrollHeight; this.dernierAuto = this.el.scrollTop; });
      } else {
        $('#sv-bas').classList.remove('hidden');
      }
    }

    clic(e) {
      const t = e.target;
      const tog = t.closest('[data-toggle]');
      if (tog) {
        const it = this.items[Number(tog.dataset.toggle)];
        it.ouvert = !it.ouvert;
        const avant = this.colle;
        this.colle = false;
        this.rendre(it);
        this.colle = avant;
        return;
      }
      const l = t.closest('[data-llm]');
      if (l) { this.sv.panneauLlm(l.dataset.llm); return; }
      const m = t.closest('[data-msg]');
      if (m) { this.sv.panneauMessage(m.dataset.msg); return; }
      const g = t.closest('[data-grp]');
      if (g) { this.sv.panneauGroupe(this.items[Number(g.dataset.grp)]); return; }
      const p = t.closest('[data-plan]');
      if (p) { this.sv.panneauSoutenance(p.dataset.plan); return; }
      const a = t.closest('[data-agent]');
      if (a) this.sv.panneauAgent(a.dataset.agent);
    }
  }

  /* ================================ contrôleur ================================ */
  const SV = {
    S: new Etat(),
    source: null,   // 'rejeu' | 'direct'
    lecteur: null,
    es: null,
    vitesse: 5,
    anim: true,
    runs: [],
    scenarios: [],
    archDirect: 'p2p',

    init() {
      this.graphe = new Graphe($('#sv-graphe'), this);
      this.conv = new Conversation($('#sv-chat'), this);
      this.construireChiffres();
      $('#sv-runs').addEventListener('change', () => {
        const id = $('#sv-runs').value;
        const r = (this.runs || []).find((x) => x.run_id === id);
        if (r && r.en_cours) this.suivre(id); else this.chargerRejeu(id); // une exécution en cours se suit en direct
      });
      $('#sv-play').addEventListener('click', () => this.basculerLecture());
      $('#sv-etape').addEventListener('click', () => this.etape());
      $('#sv-vitesse').addEventListener('change', (e) => this.setVitesse(Number(e.target.value)));
      $('#sv-prog .sv-barre').addEventListener('click', (e) => this.clicProgression(e));
      $('#sv-bas').addEventListener('click', () => { this.conv.colle = true; this.conv.defiler(); $('#sv-bas').classList.add('hidden'); });
      $('#sv-terminer').addEventListener('click', () => this.terminer());
      $('#sv-revoir').addEventListener('click', () => this.chargerRejeu(this.S.runId));
      $('#sv-changer').addEventListener('click', (e) => { e.stopPropagation(); $('#sv-pop').classList.toggle('hidden'); });
      $('#sv-notes').addEventListener('change', (e) => $('#sv-chat').classList.toggle('avec-notes', e.target.checked));
      $('#sv-pop').addEventListener('click', (e) => e.stopPropagation());
      document.addEventListener('click', () => $('#sv-pop').classList.add('hidden'));
      $$('#sv-pop-arch button').forEach((b) => b.addEventListener('click', () => {
        this.archDirect = b.dataset.arch;
        $$('#sv-pop-arch button').forEach((x) => x.classList.toggle('on', x === b));
      }));
      $('#sv-lancer').addEventListener('click', () => this.lancer());
      $('#sv-panneau-fermer').addEventListener('click', () => this.fermerPanneau());
      $('#sv-panneau-corps').addEventListener('click', (e) => this.clicPanneau(e));
      $('#sv-chiffres').addEventListener('click', (e) => {
        const b = e.target.closest('[data-dou]');
        if (b) this.panneauDou(b.dataset.dou);
      });
      $('#sv-suivre').addEventListener('change', (e) => this.filtrer(e.target.value || null));
      document.addEventListener('keydown', (e) => this.clavier(e));
      // thème clair uniquement sur l'onglet Soutenance
      $$('#tabs button').forEach((b) => b.addEventListener('click', () => {
        document.body.classList.toggle('theme-clair', b.dataset.tab === 'soutenance');
        if (b.dataset.tab === 'soutenance') { this.graphe.disposer(); this.chargerRuns(); }
      }));
      requestAnimationFrame((n) => this.frame(n));
      setInterval(() => { if (this.source === 'direct') this.majHorloge(); }, 250);
      this.demarrer();
    },

    async demarrer() {
      await Promise.all([this.chargerRuns(), this.chargerScenarios()]);
      const enCours = this.runs.find((r) => r.en_cours);
      if (enCours) { this.suivre(enCours.run_id); return; }
      const id = $('#sv-runs').value;
      if (id) this.chargerRejeu(id);
      else this.conv.reset('Aucune exécution enregistrée : lancez-en une avec « ● En direct ».');
    },

    /* ---------- listes ---------- */
    async chargerRuns() {
      try { this.runs = await api('/api/runs'); } catch (e) { this.runs = []; }
      const utiles = this.runs.filter((r) => r.arch === 'p2p' || r.arch === 'orchestrateur');
      const vraie = (r) => r.mode === 'reel' && !r.simulation && !r.erreur && r.termine;
      const label = (r) => {
        const m = r.metriques || {};
        const pl2 = m.placees !== undefined ? ` · ${m.placees}/${m.soutenances} placées` : '';
        const etat = r.en_cours ? ' · EN COURS' : r.erreur ? ' · erreur' : !r.termine ? ' · inachevée' : '';
        return `${ARCH_NOM[r.arch]} · ${r.scenario_titre || r.scenario_id || '?'}${pl2} · ${r.date}${etat}`;
      };
      const groupe = (titre, liste) => (liste.length ? `<optgroup label="${esc(titre)}">${liste.map((r) => `<option value="${esc(r.run_id)}">${esc(label(r))}</option>`).join('')}</optgroup>` : '');
      const sel = $('#sv-runs');
      const avant = sel.value;
      sel.innerHTML = groupe('Exécutions réelles (qwen3:8b)', utiles.filter(vraie))
        + groupe('Autres (faux LLM, simulation, inachevées)', utiles.filter((r) => !vraie(r)))
        || '<option value="">aucune exécution enregistrée</option>';
      const existe = (id) => id && utiles.some((r) => r.run_id === id);
      if (this.source === 'direct' && existe(this.S.runId)) sel.value = this.S.runId; // l'exécution suivie en direct
      else if (existe(avant)) sel.value = avant;
      else if (existe(this.S.runId)) sel.value = this.S.runId;
    },

    async chargerScenarios() {
      try { this.scenarios = await api('/api/scenarios'); } catch (e) { this.scenarios = []; }
      const demo = this.scenarios.filter((s) => s.split === 'demo');
      const autres = this.scenarios.filter((s) => s.split !== 'demo');
      const opt = (s) => `<option value="${esc(s.id)}">${esc(s.titre)} · ${s.nb_soutenances} soutenances</option>`;
      $('#sv-pop-scn').innerHTML = demo.map(opt).join('') + (autres.length ? `<optgroup label="Autres scénarios">${autres.map(opt).join('')}</optgroup>` : '');
      if (this.scenarios.some((s) => s.id === 'vitrine')) $('#sv-pop-scn').value = 'vitrine';
    },

    /* ---------- rejeu ---------- */
    async chargerRejeu(id) {
      if (!id) return;
      let evs;
      try { evs = await api(`/api/runs/${encodeURIComponent(id)}/trace`); } catch (e) { toast(e.message, 'err'); return; }
      this.fermerFlux();
      this.source = 'rejeu';
      this.lecteur = { id, evs, i: 0, vt: 0, joue: false, fin: evs.length ? evs[evs.length - 1].t || 0 : 0, dernier: performance.now() };
      this.reinitialiser();
      // on prépare le décor (scénario, agents) sans rien jouer
      const L = this.lecteur;
      while (L.i < L.evs.length && ['run_start', 'agents'].includes(L.evs[L.i].kind)) {
        this.appliquer(L.evs[L.i]);
        L.vt = L.evs[L.i].t || 0;
        L.i += 1;
      }
      this.conv.reset('Appuyez sur <b>Lecture</b> pour rejouer l’exécution, ou sur <b>Étape suivante</b> pour avancer bulle par bulle.');
      this.marqueursProgression();
      this.majControles();
      $('#sv-runs').value = id;
    },

    reinitialiser() {
      this.S.reset();
      this.conv.reset();
      this.conv.filtre = null;
      this.graphe.construire();
      this.chips();
      this.fermerPanneau();
      this.majEntete();
      this.majChiffres();
      this.majHorloge();
    },

    frame(now) {
      const L = this.lecteur;
      if (L && this.source === 'rejeu') {
        const dt = Math.min(0.25, (now - L.dernier) / 1000);
        if (L.joue) {
          L.vt += dt * this.vitesse;
          let n = 0;
          while (L.i < L.evs.length && (L.evs[L.i].t || 0) <= L.vt) {
            this.anim = n < 60;
            this.appliquer(L.evs[L.i]);
            L.i += 1;
            n += 1;
          }
          this.anim = true;
          if (L.i >= L.evs.length) { L.joue = false; L.vt = L.fin; this.majControles(); }
          this.majHorloge();
        }
      }
      if (L) L.dernier = now;
      if (this._chiffresSales) { this._chiffresSales = false; this.majChiffres(); }
      requestAnimationFrame((n) => this.frame(n));
    },

    basculerLecture() {
      const L = this.lecteur;
      if (!L || this.source !== 'rejeu') return;
      if (L.i >= L.evs.length) { this.chercher(0, true); return; }
      this.graphe.effacerFixes();
      L.joue = !L.joue;
      L.dernier = performance.now();
      this.majControles();
    },
    pause() { if (this.lecteur) this.lecteur.joue = false; this.majControles(); },

    setVitesse(v) {
      this.vitesse = v;
      this.graphe.dureeTrait = Math.max(450, 1800 / Math.sqrt(v));
      const sel = $('#sv-vitesse');
      if (sel && [...sel.options].some((o) => Number(o.value) === v)) sel.value = String(v);
    },

    // ce que créerait l'événement : une nouvelle bulle (ou un séparateur) visible ? Sert à « Étape suivante ».
    creeraitBulle(ev) {
      const f = this.conv.filtre;
      switch (ev.kind) {
        case 'phase': case 'erreur': case 'run_end': return true;
        case 'message': {
          if (ev.reponse_a || ev.type === 'ack' || this.estNote(ev) || this.groupeOuvert(ev)) return false;
          return !f || sidsMessage(ev).has(f);
        }
        case 'llm_start': return !f && !this.membreEnAttente(ev.agent, ev.decision);
        case 'llm': return !this.S.llms[ev.id] && !this.membreEnAttente(ev.agent, ev.decision) && (!f || sidsLlm(ev).has(f));
        case 'planning': return !this.planFusionnable(ev) && (!f || (ev.affectation && ev.affectation.soutenance === f));
        default: return false;
      }
    },

    // avance jusqu'à la prochaine bulle (ou groupe, séparateur, décision du LLM, changement du planning)
    etape() {
      const L = this.lecteur;
      if (!L || this.source !== 'rejeu') return;
      L.joue = false;
      // sur le graphe, seuls les messages de l'agent qui « parle » dans cette étape sont dessinés, et ils restent
      this.graphe.effacerFixes();
      this.graphe.fixe = true;
      let tTrouve = null;
      let qui = null;
      while (L.i < L.evs.length) {
        const ev = L.evs[L.i];
        const nouvelle = this.creeraitBulle(ev);
        if (tTrouve !== null && (nouvelle || (ev.t || 0) - tTrouve > 0.3)) break;
        if (nouvelle && tTrouve === null) { tTrouve = ev.t || 0; qui = ev.de || ev.agent || null; }
        this.anim = tTrouve !== null && ev.kind === 'message' && ev.de === qui;
        this.appliquer(ev);
        L.i += 1;
        L.vt = Math.max(L.vt, ev.t || 0);
      }
      this.graphe.fixe = false;
      this.anim = true;
      if (L.i >= L.evs.length) L.vt = L.fin;
      this.conv.colle = true;
      this.conv.defiler();
      this.majHorloge();
      this.majControles();
    },

    // repositionne le rejeu à l'instant t (on rejoue tout en silence jusqu'à t)
    chercher(t, jouer = false) {
      const L = this.lecteur;
      if (!L) return;
      const joue = jouer || L.joue;
      this.reinitialiser();
      L.i = 0;
      L.vt = t;
      this.anim = false;
      while (L.i < L.evs.length && ((L.evs[L.i].t || 0) <= t || ['run_start', 'agents'].includes(L.evs[L.i].kind))) {
        this.appliquer(L.evs[L.i]);
        L.i += 1;
      }
      this.anim = true;
      this.graphe.stopPensees();
      Object.values(this.S.llms).forEach((x) => { if (!x.fin) this.graphe.pense(x.agent, +1); });
      if (this.conv.vierge) this.conv.reset('Appuyez sur <b>Lecture</b> ou sur <b>Étape suivante</b>.');
      this.marqueursProgression();
      L.joue = joue;
      L.dernier = performance.now();
      this.conv.colle = true;
      this.conv.defiler();
      this.majHorloge();
      this.majControles();
    },

    clicProgression(e) {
      const L = this.lecteur;
      if (!L || this.source !== 'rejeu') return;
      const barre = $('#sv-prog .sv-barre').getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (e.clientX - barre.left) / barre.width));
      this.chercher(f * L.fin);
    },

    marqueursProgression() {
      const L = this.lecteur;
      const box = $('#sv-prog .sv-barre b');
      if (!L || !L.fin) { box.innerHTML = ''; return; }
      box.innerHTML = L.evs.filter((ev) => ev.kind === 'phase' && /^imprévu$|terminée/i.test(ev.nom))
        .map((ev) => `<span class="${/terminée/i.test(ev.nom) ? 'ok' : 'imp'}" style="left:${(100 * ev.t) / L.fin}%" title="${esc(ev.nom)} : ${esc(ev.detail || '')}"></span>`).join('');
    },

    /* ---------- direct ---------- */
    suivre(runId) {
      this.fermerFlux();
      this.source = 'direct';
      this.lecteur = null;
      this.reinitialiser();
      this.S.runId = runId;
      this.recus = 0;
      this.termineFlux = false;
      this.tReception = performance.now();
      this.conv.reset('Connexion à l’exécution en cours…');
      this.majControles();
      this.connecter();
      this.chargerRuns(); // la liste affiche l'exécution suivie (« EN COURS »)
    },

    connecter() {
      if (this.termineFlux || this.source !== 'direct') return;
      const id = this.S.runId;
      const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/flux?depuis=${this.recus}`);
      this.es = es;
      es.onmessage = (m) => {
        if (this.es !== es) { es.close(); return; }
        let ev;
        try { ev = JSON.parse(m.data); } catch (e) { return; }
        if (ev.kind === 'fin_flux') { es.close(); this.finDirect(); return; }
        this.recus += 1;
        this.tReception = performance.now();
        this.appliquer(ev);
      };
      es.onerror = () => {
        es.close();
        if (this.es === es && !this.termineFlux) setTimeout(() => this.connecter(), 1500);
      };
    },

    fermerFlux() {
      if (this.es) { this.es.close(); this.es = null; }
      this.termineFlux = true;
    },

    finDirect() {
      this.termineFlux = true;
      this.es = null;
      this.S.fini = true;
      this.graphe.stopPensees();
      this.majControles();
      this.majEntete();
      this.chargerRuns().then(() => {
        if ([...$('#sv-runs').options].some((o) => o.value === this.S.runId)) $('#sv-runs').value = this.S.runId;
      });
    },

    async lancer() {
      const corps = { scenario: $('#sv-pop-scn').value, arch: this.archDirect, llm: $('#sv-pop-llm').value, imprevus: 'manuel' };
      try {
        $('#sv-lancer').disabled = true;
        const r = await api('/api/runs', { method: 'POST', body: JSON.stringify(corps) });
        $('#sv-pop').classList.add('hidden');
        toast(`Exécution lancée en direct (${ARCH_NOM[corps.arch]}).`, 'ok');
        this.suivre(r.run_id);
        if (typeof Direct !== 'undefined' && Direct.attacher) Direct.attacher(r.run_id); // le mode expert suit la même exécution
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        $('#sv-lancer').disabled = false;
      }
    },

    construireImprevus() {
      const scn = this.S.scn || {};
      const icone = {};
      const court = (e) => {
        if (e.type === 'prof_malade') return `${nomJury(this.S.nomAgent(e.prof))} malade ${META.jours[e.jour] || e.jour}`;
        if (e.type === 'salle_fermee') return `${this.S.nomSalle(e.salle)} fermée ${META.jours[e.jour] || e.jour}`;
        if (e.type === 'soutenance_ajoutee') return `soutenance ajoutée${e.soutenance ? ` (${e.soutenance.id})` : ''}`;
        return e.type;
      };
      $('#sv-imprevus').innerHTML = (scn.evenements || []).map((e) => `<button class="sv-btn imp" data-ev="${esc(e.id)}" title="${esc(e.description || '')}">${esc(court(e))}</button>`).join('')
        || '<span class="sv-gris">aucun imprévu prévu dans ce scénario</span>';
      $$('#sv-imprevus button').forEach((b) => b.addEventListener('click', () => this.imprevu(b)));
      this.majControles();
    },

    async imprevu(b) {
      if (!this.S.runId) return;
      try {
        const r = await api(`/api/runs/${encodeURIComponent(this.S.runId)}/imprevu`, { method: 'POST', body: JSON.stringify({ evenement_id: b.dataset.ev }) });
        b.classList.add('fait');
        b.disabled = true;
        toast(`Imprévu envoyé : ${r.evenement.description}`, 'ok');
      } catch (e) { toast(e.message, 'err'); }
    },

    async terminer() {
      if (!this.S.runId) return;
      try {
        await api(`/api/runs/${encodeURIComponent(this.S.runId)}/terminer`, { method: 'POST' });
        toast('Fin demandée : l’exécution se termine après l’étape en cours.');
      } catch (e) { toast(e.message, 'err'); }
    },

    /* ---------- application d'un événement ---------- */
    appliquer(ev) {
      const S = this.S;
      if (typeof ev.t === 'number' && ev.t > S.tMax) S.tMax = ev.t;
      switch (ev.kind) {
        case 'run_start':
          S.runId = ev.run_id;
          S.arch = ev.arch;
          S.mode = ev.mode;
          S.modele = ev.modele;
          S.scn = clone(ev.scenario);
          this.majEntete();
          this.chips();
          if (this.source === 'direct') this.construireImprevus();
          break;
        case 'agents':
          S.agents = ev.agents || [];
          this.attribuerCouleurs();
          this.graphe.construire();
          break;
        case 'phase': this.surPhase(ev); break;
        case 'message': this.surMessage(ev); break;
        case 'llm_start': this.surLlmStart(ev); break;
        case 'llm': this.surLlm(ev); break;
        case 'planning': this.surPlanning(ev); break;
        case 'imprevu': this.surImprevu(ev); break;
        case 'metriques': {
          const { t, kind, ...m } = ev;
          Object.assign(S.metriques, m);
          break;
        }
        case 'erreur':
          this.conv.ajouter({ kind: 'sep', t: ev.t, cls: 'alerte', texte: `Erreur : ${ev.message || ''}`, toujours: true });
          break;
        case 'run_end': this.surFin(ev); break;
        default: break;
      }
      this._chiffresSales = true;
    },

    attribuerCouleurs() {
      const S = this.S;
      S.couleurs = { orchestrateur: COUL.orchestrateur, salles: COUL.salles, systeme: COUL.systeme };
      const profs = (S.scn && S.scn.profs) || S.agents.filter((a) => a.role === 'prof');
      profs.forEach((p, i) => { S.couleurs[p.id] = PALETTE[i % PALETTE.length]; });
    },
    couleur(id) { return this.S.couleurs[id] || COUL.systeme; },
    nomJ(id) { return { orchestrateur: 'Orchestrateur', salles: 'Service des salles', systeme: 'Système' }[id] || nomJury(this.S.nomAgent(id)); },
    sujet(id) { return { orchestrateur: 'l’orchestrateur', salles: 'le service des salles', systeme: 'le système' }[id] || nomJury(this.S.nomAgent(id)); },
    avatar(id, mini = false) {
      const t = { orchestrateur: 'OR', salles: 'SA', systeme: 'SY' }[id] || initiales(this.S.nomAgent(id));
      return `<span class="sv-av${mini ? ' mini' : ''}" style="--c:${this.couleur(id)}" data-agent="${esc(id)}">${esc(t)}</span>`;
    },

    estNote(ev) {
      if (ev.de === 'systeme' && ev.type !== 'demarrer') return true;
      return (ev.a === 'salles' || ev.de === 'salles') && ev.type !== 'salle_annulee';
    },

    cleGroupe(ev) {
      const c = ev.contenu || {};
      return [ev.de, ev.type, sidDe(c.soutenance) || '', c.tour ?? '', c.slot || ''].join('|');
    },

    groupeOuvert(ev) {
      if (!GROUPABLES.has(ev.type)) return null;
      const cle = this.cleGroupe(ev);
      const items = this.conv.items;
      for (let k = items.length - 1, n = 0; k >= 0 && n < 60; k -= 1, n += 1) {
        const it = items[k];
        // un envoi groupé part d'un coup : on ne rattache pas une requête à un groupe qui a déjà reçu une réponse
        if (it.kind === 'msg' && it.cle === cle && (ev.t || 0) - it.t <= FENETRE_GROUPE
          && !it.membres.some((m) => m.a === ev.a || m.rep)) return it;
      }
      return null;
    },

    // requête encore sans réponse adressée à cet agent : la plus ancienne (les agents traitent dans l'ordre d'arrivée)
    membreEnAttente(agent, decision) {
      const type = REQUETE_DE_DECISION[decision];
      if (!type) return null;
      const items = this.conv.items;
      let trouve = null;
      for (let k = items.length - 1, n = 0; k >= 0 && n < 150; k -= 1, n += 1) {
        const it = items[k];
        if (it.kind !== 'msg' || it.type !== type) continue;
        const m = it.membres.find((x) => x.a === agent && !x.rep && !x.llm);
        if (m) trouve = { item: it, membre: m };
      }
      return trouve;
    },

    planFusionnable(ev) {
      const der = this.conv.items[this.conv.items.length - 1];
      if (!der || der.kind !== 'plan' || der.action !== ev.action || der.par !== ev.par) return null;
      return Math.abs((ev.t || 0) - (der.evs[der.evs.length - 1].t || 0)) <= 0.05 ? der : null;
    },

    surMessage(ev) {
      const S = this.S;
      if (ev.compte === false) S.compteurs.systeme += 1;
      else {
        S.compteurs.messages += 1;
        S.parType[ev.type] = (S.parType[ev.type] || 0) + 1;
        if (ev.type === 'ack') S.compteurs.ack += 1;
      }
      this.reveler(ev);
      if (ev.type !== 'ack') this.graphe.parle(ev.de, ev.a, !!ev.reponse_a, this.anim);
      if (ev.reponse_a) {
        const lien = S.parReq[ev.reponse_a];
        if (lien) {
          lien.membre.rep = ev;
          S.parReq[ev.id] = lien;
          sidsMessage(ev).forEach((s) => lien.item.sids.add(s));
          this.conv.maj(lien.item);
          return;
        }
        if (ev.type === 'ack') return;
      }
      if (ev.type === 'ack') return;
      let item = this.estNote(ev) ? null : this.groupeOuvert(ev);
      const membre = { a: ev.a, req: ev, rep: null, llm: null };
      if (item) {
        item.membres.push(membre);
      } else {
        item = { kind: this.estNote(ev) ? 'note' : 'msg', t: ev.t || 0, de: ev.de, type: ev.type, cle: this.cleGroupe(ev), membres: [membre], sids: new Set() };
      }
      S.parReq[ev.id] = { item, membre };
      sidsMessage(ev).forEach((s) => item.sids.add(s));
      if (item.el) this.conv.maj(item); else this.conv.ajouter(item);
    },

    // informations privées révélées, recalculées depuis les messages (mêmes règles que Bus.reveler)
    reveler(ev) {
      const c = ev.contenu || {};
      const R = this.S.revele;
      let cr = [];
      let pr = [];
      if (ev.type === 'appel_candidatures') { cr = c.creneaux_envisages || []; R.appels += cr.length; }
      else if (ev.type === 'candidature') { cr = c.creneaux || []; R.candidatures += cr.length; }
      else if (ev.type === 'infos') { cr = c.disponibilites || []; pr = c.preferences_texte || []; R.infos += cr.length + pr.length; }
      else return;
      cr.forEach((x) => R.creneaux.add(`${ev.de}|${x}`));
      pr.forEach((x) => R.prefs.add(`${ev.de}|${x}`));
      R.copies += cr.length + pr.length;
    },

    surLlmStart(ev) {
      const S = this.S;
      const L = { start: ev, fin: null, item: null, lien: null, agent: ev.agent, decision: ev.decision };
      S.llms[ev.id] = L;
      this.graphe.pense(ev.agent, +1);
      this.rattacherLlm(L, ev);
    },

    rattacherLlm(L, ev) {
      const lien = this.membreEnAttente(ev.agent, ev.decision);
      if (lien) {
        lien.membre.llm = ev.id;
        L.lien = lien;
        this.conv.maj(lien.item);
      } else {
        L.item = this.conv.ajouter({ kind: 'llm', t: ev.t || 0, llm: ev.id, sids: new Set() });
      }
    },

    surLlm(ev) {
      const S = this.S;
      S.compteurs.llm += 1;
      if (ev.repli) S.compteurs.replis += 1;
      let L = S.llms[ev.id];
      if (!L) { // décision sans « llm_start » (budget d'appels dépassé) : rattachée de la même façon
        L = { start: null, fin: null, item: null, lien: null, agent: ev.agent, decision: ev.decision };
        S.llms[ev.id] = L;
        this.rattacherLlm(L, ev);
      } else {
        this.graphe.pense(ev.agent, -1);
      }
      L.fin = ev;
      if (L.lien && ev.decision === 'candidature') this.corrigerLien(L, ev);
      if (L.lien) this.conv.maj(L.lien.item);
      if (L.item) { sidsLlm(ev).forEach((s) => L.item.sids.add(s)); this.conv.maj(L.item); }
    },

    // un agent peut recevoir deux appels presque en même temps : la question dit de quelle soutenance il s'agit.
    // Si la décision a été rangée sous le mauvais appel, on la déplace (en échangeant avec l'autre décision au besoin).
    corrigerLien(L, ev) {
      const sid = [...sidsLlm(ev)][0];
      if (!sid || L.lien.item.sids.has(sid)) return;
      const items = this.conv.items;
      for (let k = items.length - 1, n = 0; k >= 0 && n < 150; k -= 1, n += 1) {
        const it = items[k];
        if (it.kind !== 'msg' || it.type !== 'appel_candidatures' || !it.sids.has(sid)) continue;
        const m = it.membres.find((x) => x.a === ev.agent && !x.rep);
        if (!m) continue;
        const ancien = L.lien;
        const autre = m.llm && m.llm !== ev.id ? this.S.llms[m.llm] : null;
        ancien.membre.llm = autre ? m.llm : null;
        if (autre) autre.lien = ancien;
        m.llm = ev.id;
        L.lien = { item: it, membre: m };
        this.conv.maj(ancien.item);
        return;
      }
    },

    surPlanning(ev) {
      const S = this.S;
      const a = ev.affectation;
      if (!a) return;
      if (ev.action === 'ajout') S.affectations[a.soutenance] = a; else delete S.affectations[a.soutenance];
      this.graphe.majCharges();
      this.majChips();
      const der = this.planFusionnable(ev);
      if (der) { der.evs.push(ev); der.sids.add(a.soutenance); this.conv.maj(der); return; }
      this.conv.ajouter({ kind: 'plan', t: ev.t || 0, action: ev.action, par: ev.par, evs: [ev], sids: new Set([a.soutenance]) });
    },

    surPhase(ev) {
      const S = this.S;
      const sid = ev.soutenance || ((ev.detail || '').match(/^(E\d+) n'a pas pu/) || [])[1];
      if (/escalade/i.test(ev.nom) && sid) S.escaladees.set(sid, ev.detail || '');
      if (/escalade/i.test(ev.nom)) this.majChips();
      const [cls, icone] = stylePhase(ev.nom);
      // avec un filtre E01…, on ne garde que les jalons utiles : début, imprévus et fin de la planification initiale
      const jalon = cls === 'imprevu' || (cls === 'neutre' && !/attente/i.test(ev.nom)) || /initiale termin/i.test(ev.nom);
      this.conv.ajouter({ kind: 'sep', t: ev.t || 0, cls, texte: `${maj1(ev.nom)}${ev.detail ? ` : ${ev.detail}` : ''}`, toujours: !sid && jalon, sids: new Set(sid ? [sid] : []) });
      if (this.source === 'direct') this.majControles();
    },

    surImprevu(ev) {
      const S = this.S;
      const e = ev.evenement || {};
      if (e.type === 'prof_malade' && e.prof) { S.malades[e.prof] = e.jour; this.graphe.majSous(e.prof); }
      if (e.type === 'soutenance_ajoutee' && e.soutenance && S.scn) {
        if (!(S.scn.soutenances || []).some((s) => s.id === e.soutenance.id)) S.scn.soutenances.push(e.soutenance);
        this.chips();
      }
      const b = $(`#sv-imprevus button[data-ev="${CSS.escape(e.id || '')}"]`);
      if (b) { b.classList.add('fait'); b.disabled = true; }
    },

    surFin(ev) {
      const S = this.S;
      S.fini = true;
      S.resultat = ev.resultat || {};
      const f = S.resultat.final || S.resultat.metriques || {};
      Object.entries(f).forEach(([k, v]) => { if (v !== null && v !== undefined && typeof v !== 'object') S.metriques[k] = v; });
      if (Array.isArray(f.detail_violations)) S.metriques.detail_violations = f.detail_violations;
      this.graphe.stopPensees();
      const n = (S.scn && S.scn.soutenances || []).length;
      const err = S.resultat.erreur;
      this.conv.ajouter({ kind: 'sep', t: ev.t || 0, cls: err ? 'alerte' : 'fin', toujours: true,
        texte: err ? `Exécution interrompue : ${err}` : `Fin : ${S.nbPlacees()}/${n} soutenances placées · ${nf(S.metriques.violations ?? 0)} règle(s) violée(s) · ${nf(S.compteurs.messages)} messages A2A · ${nf(S.compteurs.llm)} décisions du LLM · ${duree(S.tMax)}` });
      this.majEntete();
    },

    /* ---------- rendu des bulles ---------- */
    rendu(item) {
      switch (item.kind) {
        case 'msg': return this.renduMsg(item);
        case 'note': return this.renduNote(item);
        case 'llm': return this.renduLlm(item);
        case 'plan': return this.renduPlan(item);
        case 'sep': return { cls: item.cls, html: `<span>${esc(item.texte)}</span>` };
        default: return { cls: '', html: '' };
      }
    },

    verbe(rep) {
      if (rep.type === 'avis') return (rep.contenu || {}).accepte === false ? ['objecte', 'objectent', 'alerte'] : ['accepte', 'acceptent', 'ok'];
      return {
        candidature: ['se propose', 'se proposent', 'ok'], declin: ['décline', 'déclinent', ''],
        acceptation: ['confirme', 'confirment', 'ok'], refus: ['refuse', 'refusent', 'alerte'],
        infos: ['répond', 'répondent', 'ok'], ack: ['a bien reçu', 'ont bien reçu', ''],
      }[rep.type] || ['répond', 'répondent', ''];
    },

    destinataires(item) {
      const n = item.membres.length;
      const noms = item.membres.map((m) => this.nomJ(m.a));
      if (n === 1) return `→ ${noms[0]}`;
      if (n === 2) return `→ ${noms[0]} et ${noms[1]}`;
      const nbProfs = ((this.S.scn && this.S.scn.profs) || []).length;
      const tousProfs = item.membres.every((m) => this.S.role(m.a) === 'prof');
      if (tousProfs && this.S.role(item.de) === 'prof') return n === nbProfs - 1 ? `→ tous ses collègues (${n})` : `→ ${n} collègues`;
      if (tousProfs) return n === nbProfs ? `→ tous les enseignants (${n})` : `→ ${n} enseignants`;
      return `→ ${n} agents`;
    },

    enteteGroupe(item) {
      const ev = item.membres[0].req;
      const c = ev.contenu || {};
      const sid = sidDe(c.soutenance);
      const de = maj1(this.sujet(item.de));
      switch (item.type) {
        case 'appel_candidatures': return ev.resume;
        case 'attribution': return `${de} attribue le jury de ${sid} (${slotLabel(c.slot)})`;
        case 'annulation': return `${de} annule le jury de ${sid}`;
        case 'demande_infos': return `${de} demande à chacun ses disponibilités, expertises et préférences`;
        case 'proposition': return `${de} propose à chacun sa partie du planning (tour ${c.tour ?? '?'})`;
        case 'planning_final': return `${de} envoie à chacun son planning définitif`;
        case 'demarrer': return 'Le système donne le top départ (message système, non compté)';
        default: return ev.resume;
      }
    },

    tagLlm(m) {
      if (!m.llm) return '';
      const L = this.S.llms[m.llm];
      if (!L || !L.fin) return `<span class="sv-tagllm pense" data-llm="${esc(m.llm)}">IA : réfléchit…</span>`;
      return `<span class="sv-tagllm${L.fin.repli ? ' repli' : ''}" data-llm="${esc(m.llm)}">IA : ${nf(L.fin.duree_s, 1)} s${L.fin.repli ? ' · réponse du code' : ''}</span>`;
    },

    renduMsg(item) {
      const m0 = item.membres[0];
      const ev = m0.req;
      const n = item.membres.length;
      const alerte = ALERTES.has(item.type) || item.membres.some((m) => m.rep && this.verbe(m.rep)[2] === 'alerte');
      const tete = `<div class="sv-bh"><b class="sv-nom" data-agent="${esc(item.de)}">${esc(this.nomJ(item.de))}</b><span class="sv-dest">${esc(this.destinataires(item))}</span><span class="sv-t">${esc(duree(item.t))}</span></div>`;
      let corps;
      if (n === 1) {
        corps = `<div class="sv-tx" data-msg="${esc(ev.id)}">${esc(ev.resume || ev.type)}</div>${this.ligneReponse(m0)}`;
      } else {
        corps = `<div class="sv-tx" data-grp="${item.i}">${esc(this.enteteGroupe(item))}</div>${this.bilanGroupe(item)}`;
        if (item.ouvert) corps += `<div class="sv-liste">${item.membres.map((m) => this.ligneMembre(m)).join('')}</div>`;
      }
      return { cls: alerte ? 'alerte' : '', html: `${this.avatar(item.de)}<div class="sv-bulle" style="--c:${this.couleur(item.de)}">${tete}${corps}</div>` };
    },

    ligneReponse(m) {
      const rep = m.rep;
      if (!rep) return m.llm ? `<div class="sv-rep att">${this.tagLlm(m)} <span class="sv-gris">${esc(this.nomJ(m.a))} prépare sa réponse</span></div>` : '';
      if (rep.type === 'ack') return `<div class="sv-rep ack" data-msg="${esc(rep.id)}">✓✓ bien reçu</div>`;
      const cls = this.verbe(rep)[2];
      return `<div class="sv-rep ${cls}" data-msg="${esc(rep.id)}">↩ ${esc(rep.resume || rep.type)} ${this.tagLlm(m)}</div>`;
    },

    bilanGroupe(item) {
      const comptes = new Map();
      let attente = 0;
      let pensent = 0;
      item.membres.forEach((m) => {
        if (!m.rep) {
          attente += 1;
          if (m.llm && !(this.S.llms[m.llm] || {}).fin) pensent += 1;
          return;
        }
        const v = this.verbe(m.rep);
        const k = v.join('|');
        comptes.set(k, { v, n: ((comptes.get(k) || {}).n || 0) + 1 });
      });
      let h = [...comptes.values()].map(({ v, n }) => (v[0] === 'a bien reçu'
        ? `<span class="sv-pill">✓✓ reçu par ${n}</span>`
        : `<span class="sv-pill ${v[2]}">${n} ${pl(n, v[0], v[1])}</span>`)).join('');
      if (attente) h += `<span class="sv-pill att">${attente} en attente${pensent ? ` · ${pensent} ${pl(pensent, 'réfléchit', 'réfléchissent')}` : ''}</span>`;
      return `<div class="sv-bilan">${h}<button class="sv-voir" data-toggle="${item.i}">${item.ouvert ? '▴ masquer le détail' : `▾ voir les ${item.membres.length} réponses`}</button></div>`;
    },

    ligneMembre(m) {
      const rep = m.rep;
      if (!rep) return `<div class="sv-mb att">${this.avatar(m.a, true)}<span><b>${esc(this.nomJ(m.a))}</b> ${m.llm ? this.tagLlm(m) : 'en attente'}</span></div>`;
      if (rep.type === 'ack') return `<div class="sv-mb" data-msg="${esc(rep.id)}">${this.avatar(m.a, true)}<span><b>${esc(this.nomJ(m.a))}</b> ✓✓ bien reçu</span></div>`;
      return `<div class="sv-mb ${this.verbe(rep)[2]}" data-msg="${esc(rep.id)}">${this.avatar(m.a, true)}<span>${esc(rep.resume || rep.type)} ${this.tagLlm(m)}</span></div>`;
    },

    renduNote(item) {
      const m = item.membres[0];
      const ev = m.req;
      const rep = m.rep;
      let texte;
      let icone = '';
      if (ev.de === 'systeme') {
        icone = '';
        texte = `Le système annonce l’imprévu à ${this.nomJ(ev.a)} (message système, non compté)`;
      } else {
        texte = this.texteNote(ev, rep);
      }
      const ok = rep && rep.type === 'ack' ? ' ✓✓' : '';
      return { cls: '', html: `<div class="sv-note-tx" data-msg="${esc(ev.id)}">${esc(texte)}${ok}<span class="sv-t">${esc(duree(item.t))}</span></div>` };
    },

    // phrase courte pour les échanges avec le service des salles (le détail reste dans le panneau)
    texteNote(ev, rep) {
      const c = ev.contenu || {};
      const sid = sidDe(c.soutenance);
      const qui = ev.de === 'salles' ? 'Service des salles' : this.nomJ(ev.de);
      const r = rep && rep.type !== 'ack' ? rep : null;
      const rc = (r && r.contenu) || {};
      switch (ev.type) {
        case 'creneaux_libres':
          return `${qui} demande les créneaux libres${r ? ` → ${(rc.creneaux || []).length} avec une salle libre` : ''}`;
        case 'reservation_salle':
          return `${qui} réserve une salle pour ${sid}, ${slotLabel(c.slot)}${r ? (r.type === 'salle_reservee' ? ` → ${rc.nom_salle || this.S.nomSalle(rc.salle)}` : ' → plus de salle libre') : ''}`;
        case 'liberation_salle':
          return `${qui} libère la salle de ${sid}`;
        default:
          return `${ev.resume || ev.type}${r ? ` → ${String(r.resume || r.type).replace(/^Service des salles : /, '')}` : ''}`;
      }
    },

    renduLlm(item) {
      const L = this.S.llms[item.llm];
      const nom = this.nomJ(L.agent);
      const quoi = (DECISION_LABEL[L.decision] || L.decision || '').toLowerCase();
      const modele = this.S.mode === 'faux' ? 'faux LLM (le code répond)' : `LLM ${this.S.modele || 'qwen3:8b'}`;
      const f = L.fin;
      let corps;
      if (!f) {
        corps = `<div class="sv-bh"><b class="sv-nom" data-agent="${esc(L.agent)}">${esc(nom)} réfléchit…</b><span class="sv-t">${esc(duree(item.t))}</span></div>`
          + `<div class="sv-tx sv-gris">Question au ${esc(modele)} : ${esc(quoi)}<span class="sv-points"></span></div>`;
      } else {
        const sid = [...sidsLlm(f)];
        const motif = motifLlm(f);
        const tags = [
          f.reflexion_activee ? '<span class="sv-tag">réflexion activée</span>' : '',
          f.relances && !f.repli ? `<span class="sv-tag att">${f.relances} relance(s)</span>` : '',
          f.repli ? '<span class="sv-tag alerte">réponse du code</span>' : '',
          this.S.mode === 'faux' ? '<span class="sv-tag">faux LLM</span>' : '',
        ].join('');
        corps = `<div class="sv-bh"><b class="sv-nom" data-agent="${esc(L.agent)}">${esc(nom)} réfléchit (${nf(f.duree_s, 1)} s)</b><span class="sv-dest">${esc(quoi)}${sid.length === 1 ? ` · ${esc(sid[0])}` : ''}</span><span class="sv-t">${esc(duree(item.t))}</span></div>`
          + `<div class="sv-tx"><b>Décision :</b> ${esc(f.repli ? `${decisionTexte(f)} (le LLM n’a pas donné de réponse valide : c’est le code qui a répondu)` : decisionTexte(f))}</div>`
          + (motif ? `<div class="sv-motif">« ${esc(motif)} »</div>` : '')
          + (tags ? `<div class="sv-tags">${tags}</div>` : '');
      }
      return { cls: f && f.repli ? 'alerte' : '', html: `${this.avatar(L.agent)}<div class="sv-bulle sv-bulle-llm" data-llm="${esc(item.llm)}">${corps}</div>` };
    },

    renduPlan(item) {
      const S = this.S;
      const ligne = (ev) => {
        const a = ev.affectation;
        if (ev.action !== 'ajout') return `${a.soutenance} retirée du planning${ev.raison ? ` (${ev.raison})` : ''}`;
        const raison = ev.raison && !/^planification/.test(ev.raison) ? ` (${ev.raison})` : '';
        return `${a.soutenance} placée : ${slotLabel(a.slot)} · ${S.nomSalle(a.salle)} · jury ${(a.jury || []).map((p) => this.nomJ(p)).join(' + ')}${raison}`;
      };
      const retrait = item.action !== 'ajout';
      if (item.evs.length === 1) {
        const ev = item.evs[0];
        return { cls: retrait ? 'retrait' : '', html: `<div class="sv-plan-tx" data-plan="${esc(ev.affectation.soutenance)}">${esc(ligne(ev))}<span class="sv-t">${esc(duree(item.t))}</span></div>` };
      }
      const n = item.evs.length;
      const titre = retrait ? `${n} soutenances retirées du planning par ${this.sujet(item.par)}` : `${n} soutenances placées par ${this.sujet(item.par)}`;
      return { cls: retrait ? 'retrait' : '', html: `<div class="sv-plan-tx">${esc(titre)}<span class="sv-t">${esc(duree(item.t))}</span></div>`
        + `<div class="sv-plan-liste">${item.evs.map((ev) => `<div data-plan="${esc(ev.affectation.soutenance)}">${esc(ligne(ev))}</div>`).join('')}</div>` };
    },

    /* ---------- en-tête, filtres, contrôles ---------- */
    majEntete() {
      const S = this.S;
      const arch = $('#sv-arch');
      arch.textContent = ARCH_NOM[S.arch] || '…';
      arch.className = `sv-arch ${S.arch || ''}`;
      $('#sv-scn').textContent = (S.scn && S.scn.titre) || '';
      const llm = S.mode === 'faux' ? 'faux LLM' : S.mode ? (S.modele || 'qwen3:8b') : '';
      const src = this.source === 'direct' ? (S.fini ? 'direct terminé' : '● en direct') : this.source === 'rejeu' ? 'rejeu d’une exécution enregistrée' : '';
      $('#sv-mode').textContent = [llm, src].filter(Boolean).join(' · ');
      $('#sv-mode').classList.toggle('direct', this.source === 'direct' && !S.fini);
    },

    chips() {
      const sous = ((this.S.scn && this.S.scn.soutenances) || []);
      $('#sv-suivre').innerHTML = '<option value="">toutes les soutenances</option>'
        + sous.map((s) => `<option value="${esc(s.id)}">${esc(`${s.id} · ${s.etudiant}`)}</option>`).join('');
      this.majChips();
    },

    majChips() {
      const S = this.S;
      $('#sv-suivre').value = this.conv.filtre || '';
      $$('#sv-suivre option[value]').forEach((o) => {
        const sid = o.value;
        if (!sid) return;
        const etat = S.affectations[sid] ? ' · placée' : S.escaladees.has(sid) ? ' · sans solution' : '';
        o.textContent = o.textContent.replace(/ · (placée|sans solution)$/, '') + etat;
      });
      this.majContexte();
    },

    filtrer(sid) {
      this.conv.filtrer(sid);
      this.majChips();
    },

    majContexte() {
      const sid = this.conv.filtre;
      const el = $('#sv-contexte');
      const S = this.S;
      if (!sid) { el.classList.add('hidden'); this.graphe.focus(null); return; }
      const s = S.soutenance(sid);
      const a = S.affectations[sid];
      el.classList.remove('hidden');
      if (!s) { el.innerHTML = esc(sid); return; }
      let statut;
      if (a) statut = `<span class="ok">placée : ${esc(slotLabel(a.slot))} · ${esc(S.nomSalle(a.salle))} · jury ${a.jury.map((p) => esc(this.nomJ(p))).join(' + ')}</span>`;
      else if (S.escaladees.has(sid)) statut = '<span class="alerte">non placée : signalée à un humain</span>';
      else statut = '<span class="sv-gris">pas encore placée</span>';
      el.innerHTML = `<b data-plan="${esc(sid)}">${esc(sid)} · ${esc(s.etudiant)}</b> « ${esc(s.sujet)} » (${esc(META.domaines[s.domaine] || s.domaine)}), tuteur ${esc(this.nomJ(s.tuteur))}<br>${statut}`;
      this.graphe.focus([s.tuteur, ...(a ? a.jury : [])]);
    },

    majControles() {
      const direct = this.source === 'direct';
      $('#sv-lecture').classList.toggle('hidden', direct);
      $('#sv-live').classList.toggle('hidden', !direct);
      const L = this.lecteur;
      if (!direct) {
        const fini = L && L.i >= L.evs.length;
        $('#sv-play').textContent = !L ? 'Lecture' : fini ? 'Revoir depuis le début' : L.joue ? 'Pause' : 'Lecture';
        $('#sv-play').classList.toggle('primaire', !(L && L.joue));
        $('#sv-play').disabled = !L;
        $('#sv-etape').disabled = !L || fini;
      } else {
        const fini = this.S.fini;
        const attente = $$('#sv-chat .sv-sep').slice(-1).some((e) => /attente/i.test(e.textContent));
        $$('#sv-imprevus button').forEach((b) => { if (!b.classList.contains('fait')) b.disabled = fini || !attente; });
        $('#sv-terminer').disabled = fini;
        $('#sv-revoir').classList.toggle('hidden', !fini);
        $('#sv-imprevus').title = fini ? 'Exécution terminée.' : attente ? 'Planification terminée : déclenchez un imprévu ou terminez.' : 'Les imprévus seront disponibles après la planification initiale.';
      }
      this.majEntete();
    },

    majHorloge() {
      const S = this.S;
      if (this.source === 'rejeu' && this.lecteur) {
        const L = this.lecteur;
        $('#sv-temps').textContent = `${duree(Math.min(L.vt, L.fin))} / ${duree(L.fin)}`;
        $('#sv-prog .sv-barre i').style.width = `${L.fin ? (100 * Math.min(L.vt, L.fin)) / L.fin : 0}%`;
      } else if (this.source === 'direct') {
        const t = S.fini ? S.tMax : S.tMax + (performance.now() - (this.tReception || performance.now())) / 1000;
        $('#sv-temps').textContent = duree(t);
      }
    },

    clavier(e) {
      if (!$('#tab-soutenance').classList.contains('active')) return;
      if (e.key === 'Escape') { this.fermerPanneau(); $('#sv-pop').classList.add('hidden'); return; }
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); this.etape(); }
      if (e.key === ' ' && tag !== 'BUTTON') { e.preventDefault(); this.basculerLecture(); }
    },

    /* ---------- chiffres clés ---------- */
    construireChiffres() {
      const cartes = [
        ['placees', 'Soutenances placées'],
        ['violations', 'Règles violées'],
        ['messages', 'Messages A2A'],
        ['revele', 'Infos privées révélées'],
      ];
      $('#sv-chiffres').innerHTML = cartes.map(([k, titre]) => `
        <div class="sv-chiffre" data-k="${k}">
          <div class="sv-ch-titre">${esc(titre)}</div>
          <div class="sv-ch-ligne"><div class="sv-ch-v">…</div><button class="sv-dou" data-dou="${k}">D’où ça sort ?</button></div>
          <div class="sv-ch-s">&nbsp;</div>
        </div>`).join('');
    },

    setChiffre(k, v, s, etat) {
      const c = $(`#sv-chiffres [data-k="${k}"]`);
      if (!c) return;
      const ve = $('.sv-ch-v', c);
      const se = $('.sv-ch-s', c);
      if (ve.innerHTML !== v) ve.innerHTML = v;
      if (se.innerHTML !== s) se.innerHTML = s;
      c.classList.toggle('ok', etat === 'ok');
      c.classList.toggle('alerte', etat === 'alerte');
    },

    majChiffres() {
      const S = this.S;
      const m = S.metriques;
      const total = ((S.scn && S.scn.soutenances) || []).length;
      if (!S.scn) {
        ['placees', 'violations', 'messages', 'revele'].forEach((k) => this.setChiffre(k, '…', '&nbsp;'));
        return;
      }
      const n = S.nbPlacees();
      const opt = m.optimum_placees;
      this.setChiffre('placees', `${n}<small> / ${total}</small>`, opt !== undefined && opt !== null ? `meilleur possible : <b>${opt}</b>` : 'meilleur possible : calcul…', opt !== undefined && n >= opt && n > 0 ? 'ok' : '');
      const v = m.violations;
      this.setChiffre('violations', v === undefined ? '…' : nf(v), v === undefined ? 'vérifiées par le code' : v ? 'planning à corriger' : 'planning valide', v === undefined ? '' : v ? 'alerte' : 'ok');
      this.setChiffre('messages', nf(S.compteurs.messages), `+ ${nf(S.compteurs.systeme)} du système, non comptés`);
      const R = S.revele;
      this.setChiffre('revele', `${nf(R.creneaux.size + R.prefs.size)}`, `dont ${nf(R.prefs.size)} préf. · <b>${nf(R.copies)}</b> copies`);
    },

    /* ---------- panneau de détail ---------- */
    ouvrirPanneau(titre, html) {
      $('#sv-panneau-titre').innerHTML = titre;
      $('#sv-panneau-corps').innerHTML = html;
      $('#sv-panneau-corps').scrollTop = 0;
      $('#sv-panneau').classList.add('open');
    },
    fermerPanneau() { $('#sv-panneau').classList.remove('open'); },

    clicPanneau(e) {
      const f = e.target.closest('[data-filtre]');
      if (f) { this.filtrer(f.dataset.filtre); this.fermerPanneau(); return; }
      const l = e.target.closest('[data-llm]');
      if (l) { this.panneauLlm(l.dataset.llm); return; }
      const m = e.target.closest('[data-msg]');
      if (m) { this.panneauMessage(m.dataset.msg); return; }
      const p = e.target.closest('[data-plan]');
      if (p) { this.panneauSoutenance(p.dataset.plan); return; }
      const a = e.target.closest('[data-agent]');
      if (a) this.panneauAgent(a.dataset.agent);
    },

    trouverMessage(id) {
      const lien = this.S.parReq[id];
      if (!lien) return null;
      const m = lien.membre;
      return m.req.id === id ? { ev: m.req, membre: m, item: lien.item } : { ev: m.rep, membre: m, item: lien.item };
    },

    urlAgent(id) {
      const a = this.S.agents.find((x) => x.id === id);
      return a && a.url ? a.url : null;
    },

    panneauMessage(id) {
      const x = this.trouverMessage(id);
      if (!x || !x.ev) return;
      const { ev, membre } = x;
      const S = this.S;
      const reponse = !!ev.reponse_a;
      const data = { type: ev.type, de: ev.de, a: ev.a, contenu: ev.contenu };
      const urlDest = this.urlAgent(reponse ? ev.de : ev.a);
      const http = urlDest && /^https?:/.test(urlDest);
      const envoi = reponse
        ? { jsonrpc: '2.0', id: '…', result: { message: { messageId: '…', contextId: '…', role: 'ROLE_AGENT', parts: [{ data }] } } }
        : { jsonrpc: '2.0', id: '…', method: 'SendMessage', params: { message: { messageId: '…', role: 'ROLE_USER', parts: [{ data }] } } };
      const expl = reponse
        ? `C’est un vrai message JSON-RPC A2A : la réponse du serveur A2A de l’agent ${esc(this.nomJ(ev.de))} à la requête de ${esc(this.nomJ(ev.a))}${http ? ` (réponse HTTP au POST sur ${esc(urlDest)}/)` : ''}. Le contenu ci-dessus voyage dans une partie « data » (DataPart) du message.`
        : `C’est un vrai message JSON-RPC A2A : l’agent ${esc(this.nomJ(ev.de))} l’envoie${http ? ` en POST sur <code>${esc(urlDest)}/</code>` : ''} au serveur A2A de l’agent ${esc(this.nomJ(ev.a))} (méthode <code>SendMessage</code> du SDK a2a), qui publie sa carte d’agent sur <code>/.well-known/agent-card.json</code>. Le contenu ci-dessus voyage dans une partie « data » (DataPart) du message.`;
      const memoire = urlDest === 'memoire' ? '<p class="sv-petit">Exécution de test « en mémoire » : les mêmes objets du SDK A2A sont remis directement, sans passer par HTTP.</p>' : '';
      let liens = '';
      if (reponse) {
        liens += `<p>En réponse à : <a class="sv-lien" data-msg="${esc(membre.req.id)}">${esc(membre.req.resume || membre.req.type)}</a></p>`;
        if (membre.llm) liens += `<p>Cette réponse a été décidée par le LLM : <a class="sv-lien" data-llm="${esc(membre.llm)}">voir la décision (question, réflexion, réponse)</a></p>`;
      } else if (membre.rep) {
        liens += `<p>Réponse reçue : <a class="sv-lien" data-msg="${esc(membre.rep.id)}">${esc(membre.rep.type === 'ack' ? 'bien reçu (ack)' : membre.rep.resume || membre.rep.type)}</a></p>`;
      }
      this.ouvrirPanneau(`Message A2A <code>${esc(ev.type)}</code>`, `
        <p class="sv-lead">${esc(ev.resume || '')}</p>
        <div class="sv-kv"><span><b>De</b> ${esc(S.nomAgent(ev.de))}</span><span><b>À</b> ${esc(S.nomAgent(ev.a))}</span><span><b>Quand</b> ${esc(duree(ev.t))} après le lancement</span>
          <span><b>Compté dans le coût</b> ${ev.compte === false ? 'non (message du système)' : 'oui'}</span></div>
        <p class="sv-gris">Ce que veut dire ce type : ${esc(TYPE_CLAIR[ev.type] || ev.type)}.</p>
        ${liens}
        <h4>Le contenu, tel qu’enregistré dans la trace</h4>${jsonBloc(data)}
        <h4>Comment il voyage : un vrai message A2A</h4>
        <p>${expl}</p>${memoire}
        ${jsonBloc(envoi)}
        <p class="sv-petit">Format exact du SDK a2a (protocole A2A, JSON-RPC 2.0). Les identifiants « id », « messageId » et « contextId » sont tirés au hasard à chaque envoi et ne sont pas gardés dans la trace : ils sont remplacés par « … ».<br>Code : <code>a2a_layer.py</code> → <code>Transport.envoyer()</code> (envoi et journal), <code>resumes.py</code> (phrase en français).</p>`);
    },

    panneauGroupe(item) {
      if (!item) return;
      const ev = item.membres[0].req;
      const lignes = item.membres.map((m) => this.ligneMembre(m)).join('');
      this.ouvrirPanneau(`Message A2A <code>${esc(ev.type)}</code> envoyé à ${item.membres.length} agents`, `
        <p class="sv-lead">${esc(this.enteteGroupe(item))}</p>
        <p>Une seule bulle dans la conversation, mais <b>${item.membres.length} requêtes A2A séparées</b> (une par destinataire, envoyées en même temps), donc ${item.membres.length} réponses : <b>${item.membres.length * 2} messages</b> au total.</p>
        <h4>Les réponses (cliquer pour voir chaque message)</h4><div class="sv-liste">${lignes}</div>
        <h4>La première requête, telle qu’enregistrée</h4>${jsonBloc({ type: ev.type, de: ev.de, a: ev.a, contenu: ev.contenu })}
        <p><a class="sv-lien" data-msg="${esc(ev.id)}">Voir cette requête en détail (format A2A complet)</a></p>`);
    },

    panneauLlm(id) {
      const L = this.S.llms[id];
      if (!L) return;
      const f = L.fin;
      const nom = this.S.nomAgent(L.agent);
      const quoi = DECISION_LABEL[L.decision] || L.decision;
      if (!f) {
        this.ouvrirPanneau(`${esc(nom)} réfléchit…`, `<p class="sv-lead">${esc(quoi)}</p><p>La question est partie au LLM, la réponse n’est pas encore arrivée. Rouvrez ce panneau quand la bulle sera complète.</p>`);
        return;
      }
      const modele = this.S.mode === 'faux' ? 'faux LLM : le code répond à la place du modèle (tests rapides)' : (this.S.modele || 'qwen3:8b');
      let relances;
      if (f.repli) relances = `<p class="sv-alerte">Repli : après ${nf((f.relances || 0) + 1)} essai(s) sans réponse valide${f.erreur ? ` (dernière erreur : « ${esc(f.erreur)} »)` : ''}, c’est le code qui a répondu à sa place (réponse par défaut calculée par le code). C’est compté et affiché « réponse du code ».</p>${f.brut ? `<h4>Dernière réponse brute du LLM (refusée)</h4><pre class="sv-pre">${esc(f.brut)}</pre>` : ''}`;
      else if (f.relances) relances = `<p>${f.relances} relance(s) : ${esc(f.erreur || '')}. Le code a reposé la question en expliquant l’erreur, puis la réponse a été acceptée.</p>`;
      else relances = '<p>Réponse valide du premier coup : aucune relance, pas de repli.</p>';
      this.ouvrirPanneau(`Décision du LLM : ${esc(quoi)}`, `
        <p class="sv-lead">${esc(nom)} — ${esc(decisionTexte(f))}</p>
        ${motifLlm(f) ? `<p>Motif donné par le LLM : « ${esc(motifLlm(f))} »</p>` : ''}
        <div class="sv-kv"><span><b>Modèle</b> ${esc(modele)}</span><span><b>Durée</b> ${nf(f.duree_s, 1)} s</span>
          <span><b>Tokens</b> ${nf(f.tokens_entree)} lus + ${nf(f.tokens_sortie)} écrits</span><span><b>Réflexion</b> ${f.reflexion_activee ? 'activée' : 'désactivée (mode rapide)'}</span>
          <span><b>Quand</b> ${esc(duree(f.t))} après le lancement</span></div>
        <h4>1. La question posée au LLM (écrite par le code, avec les options déjà vérifiées)</h4><pre class="sv-pre">${esc(f.question || '')}</pre>
        <h4>2. Sa réflexion</h4>${f.reflexion ? `<p class="sv-petit">Texte brut du modèle, non traduit : qwen3 réfléchit souvent en anglais.</p><pre class="sv-pre">${esc(f.reflexion)}</pre>` : `<p class="sv-gris">${f.reflexion_activee ? 'Aucune réflexion renvoyée.' : 'Pas de réflexion : cette décision est prise en mode rapide (la réflexion n’est activée que pour relire un planning).'}</p>`}
        <h4>3. Sa réponse (format JSON imposé par un schéma)</h4>${jsonBloc(f.reponse)}
        <h4>4. Relances et repli</h4>${relances}
        <details><summary>Consigne système donnée à l’agent</summary><pre class="sv-pre">${esc(f.systeme || '')}</pre></details>
        <div class="sv-dire"><b>Ce qu’il faut dire au jury</b><p>Le code écrit la question avec des options déjà vérifiées ; le LLM choisit et justifie ; le code vérifie la réponse (format et options). Si elle est invalide, il relance jusqu’à 2 fois, puis répond lui-même : c’est le « repli », compté à part.</p></div>
        <p class="sv-petit">Code : <code>llm.py</code> → <code>LLM.decider()</code> (appel, vérification, relances, repli) ; <code>prompts.py</code> (questions et vérifications).</p>`);
    },

    panneauSoutenance(sid) {
      const S = this.S;
      const s = S.soutenance(sid);
      if (!s) return;
      const a = S.affectations[sid];
      const niveau = (p) => ((S.prof(p) || {}).expertises || {})[s.domaine] || 0;
      const jury = a ? a.jury.map((p) => `<li><a class="sv-lien" data-agent="${esc(p)}">${esc(S.nomAgent(p))}</a> : niveau ${niveau(p)}/5 en ${esc(META.domaines[s.domaine] || s.domaine)}${niveau(p) >= META.expert_min ? ' (expert)' : ''}</li>`).join('') : '';
      const hist = this.conv.items.filter((it) => it.kind === 'plan' && it.sids.has(sid)).flatMap((it) => it.evs.filter((ev) => ev.affectation.soutenance === sid))
        .map((ev) => `<li>${esc(duree(ev.t))} : ${ev.action === 'ajout' ? 'placée' : 'retirée'} (${esc(slotLabel(ev.affectation.slot))}) par ${esc(this.sujet(ev.par))}${ev.raison ? `, ${esc(ev.raison)}` : ''}</li>`).join('');
      this.ouvrirPanneau(`Soutenance ${esc(sid)} · ${esc(s.etudiant)}`, `
        <p class="sv-lead">« ${esc(s.sujet)} »</p>
        <div class="sv-kv"><span><b>Domaine</b> ${esc(META.domaines[s.domaine] || s.domaine)}</span><span><b>Tuteur</b> ${esc(S.nomAgent(s.tuteur))} (assiste, ne juge pas)</span></div>
        ${a ? `<h4>Placée</h4><p>${esc(slotLabel(a.slot))} · ${esc(S.nomSalle(a.salle))}</p><h4>Jury</h4><ul>${jury}</ul>`
          : S.escaladees.has(sid) ? `<p class="sv-alerte">Non placée : ${esc(S.escaladees.get(sid))}</p>` : '<p class="sv-gris">Pas encore placée.</p>'}
        ${hist ? `<h4>Historique dans le planning</h4><ul>${hist}</ul>` : ''}
        <p class="sv-petit">Règles vérifiées par le code à chaque changement : deux jurés distincts, au moins un expert (niveau ≥ ${META.expert_min}/5), le tuteur n’est pas juré, tout le monde libre, salle ouverte et libre, personne au-delà de son maximum.</p>
        <p><a class="sv-lien" data-filtre="${esc(sid)}">Ne montrer que les messages de ${esc(sid)} dans la conversation</a></p>`);
    },

    panneauAgent(id) {
      const S = this.S;
      const p = S.prof(id);
      const url = this.urlAgent(id);
      const carte = url && /^https?:/.test(url) ? `<p class="sv-petit">Carte d’agent A2A : <code>${esc(url)}/.well-known/agent-card.json</code> (en ligne seulement pendant l’exécution).</p>` : '';
      const decs = Object.entries(S.llms).filter(([, L]) => L.agent === id && L.fin);
      const listeDec = decs.length ? `<ul class="sv-decs">${decs.slice(-40).map(([lid, L]) => `<li><a class="sv-lien" data-llm="${esc(lid)}">${esc(duree(L.fin.t))} · ${esc(DECISION_LABEL[L.decision] || L.decision)} : ${esc(decisionTexte(L.fin))}</a></li>`).join('')}</ul>` : '<p class="sv-gris">Aucune décision du LLM pour l’instant.</p>';
      if (!p) {
        const desc = {
          orchestrateur: 'Le responsable des soutenances : il demande à chaque agent ses disponibilités et préférences, construit tout le planning (le code lui signale les conflits), soumet à chacun sa partie, tient compte des objections et tranche.',
          salles: 'Une ressource partagée, pas un coordinateur : il répond aux demandes de créneaux libres, réserve et libère les salles, et annonce les fermetures.',
          systeme: 'Joue l’horloge et le monde extérieur : il donne le top départ et annonce les imprévus. Ses messages ne sont pas comptés dans le coût.',
        }[id] || '';
        this.ouvrirPanneau(esc(this.nomJ(id)), `<p class="sv-lead">${esc(desc)}</p>${carte}${id === 'orchestrateur' ? `<h4>Ses décisions prises par le LLM (${decs.length})</h4>${listeDec}` : ''}`);
        return;
      }
      const xp = Object.entries(p.expertises || {}).sort((a, b) => b[1] - a[1]).map(([d, n]) => `<li>${esc(META.domaines[d] || d)} : ${n}/5${n >= META.expert_min ? ' (expert)' : ''}</li>`).join('');
      const prefs = prefsTextes(p.preferences).map((x) => `<li>${esc(x)}</li>`).join('');
      // tri chronologique des créneaux (ordre des jours du scénario, puis heure)
      const ordreJ = (S.scn && S.scn.jours) || Object.keys(META.jours);
      const cleSlot = (sl) => { const [j, h] = String(sl).split('-'); return ordreJ.indexOf(j) * 100 + parseInt(h, 10); };
      const jurys = Object.values(S.affectations).filter((a) => a.jury.includes(id)).sort((a, b) => cleSlot(a.slot) - cleSlot(b.slot)).map((a) => `<li><a class="sv-lien" data-plan="${esc(a.soutenance)}">${esc(a.soutenance)} · ${esc(slotLabel(a.slot))}</a></li>`).join('');
      const tut = ((S.scn && S.scn.soutenances) || []).filter((s) => s.tuteur === id).map((s) => `<li><a class="sv-lien" data-plan="${esc(s.id)}">${esc(s.id)} · ${esc(s.etudiant)}</a></li>`).join('');
      this.ouvrirPanneau(`${esc(p.nom)}`, `
        <p class="sv-lead">Son agent A2A : un petit serveur qui la ou le représente et ne connaît que son profil.</p>
        ${carte}
        <h4>Ce que son agent sait (privé)</h4>
        <div class="sv-deux"><div><b>Expertises</b><ul>${xp}</ul></div><div><b>Préférences</b>${prefs ? `<ul>${prefs}</ul>` : '<p class="sv-gris">aucune</p>'}<p><b>Maximum :</b> ${p.max_jurys} jurys · <b>indisponible :</b> ${(p.indisponibilites || []).length} créneau(x)</p></div></div>
        <h4>Ses jurys (${S.charge(id)} / ${p.max_jurys})</h4>${jurys ? `<ul>${jurys}</ul>` : '<p class="sv-gris">aucun pour l’instant</p>'}
        ${tut ? `<h4>Tuteur de (ne peut pas les juger)</h4><ul>${tut}</ul>` : ''}
        <h4>Ses décisions prises par le LLM (${decs.length})</h4>${listeDec}`);
    },

    /* ---------- « D'où ça sort ? » ---------- */
    panneauDou(k) {
      const S = this.S;
      if (!S.scn) return;
      const d = { placees: () => this.douPlacees(), violations: () => this.douViolations(), messages: () => this.douMessages(), revele: () => this.douRevele() }[k]();
      const enCours = !S.fini ? '<p class="sv-petit">L’exécution n’est pas terminée : les chiffres ci-dessous sont ceux de l’instant présent.</p>' : '';
      this.ouvrirPanneau(`D’où ça sort ? ${esc(d.titre)}`, `
        <h4>Ce que c’est</h4><p>${d.quoi}</p>
        <h4>Le calcul, avec les vrais chiffres de cette exécution</h4>${enCours}${d.calcul}
        <h4>Où c’est dans le code</h4><ul class="sv-code">${d.code.map(([f, fn, q]) => `<li><code>${esc(f)}</code> → <code>${esc(fn)}</code> : ${esc(q)}</li>`).join('')}</ul>
        <div class="sv-dire"><b>Ce qu’il faut dire au jury</b><p>${d.dire}</p></div>`);
    },

    douPlacees() {
      const S = this.S;
      const sous = (S.scn.soutenances || []);
      const pla = sous.filter((s) => S.affectations[s.id]);
      const non = sous.filter((s) => !S.affectations[s.id]);
      const opt = S.metriques.optimum_placees;
      const statut = S.resultat && S.resultat.optimum && S.resultat.optimum.statut;
      const ligne = (s) => {
        const a = S.affectations[s.id];
        return `<tr data-plan="${esc(s.id)}"><td><b>${esc(s.id)}</b> ${esc(s.etudiant)}</td><td>${esc(slotLabel(a.slot))}</td><td>${esc(S.nomSalle(a.salle))}</td><td>${a.jury.map((p) => esc(this.nomJ(p))).join(' + ')}</td></tr>`;
      };
      const raisonNon = (s) => {
        if (!S.escaladees.has(s.id)) return 'pas encore placée';
        const d = String(S.escaladees.get(s.id) || '');
        return /humain/.test(d) ? d : `signalée à un humain${d ? ` : ${d}` : ''}`;
      };
      const ecart = opt !== undefined && opt !== null && pla.length < opt;
      const dire = opt === undefined || opt === null ? `Les agents ont placé ${pla.length} soutenances sur ${sous.length}.`
        : ecart ? `Les agents ont placé ${pla.length} soutenances sur ${sous.length}. Le meilleur planning possible, calculé par un solveur exact qui voit tout le problème, en place ${opt}.${non.filter((s) => S.escaladees.has(s.id)).length ? ` ${non.filter((s) => S.escaladees.has(s.id)).map((s) => s.id).join(', ')} n’a pas pu être placée : l’agent l’a signalée à un humain au lieu d’enfreindre une règle.` : ''}`
          : `Les agents ont placé ${pla.length} soutenances sur ${sous.length} : c’est le maximum possible, d’après le solveur exact qui voit tout le problème.`;
      return {
        titre: 'soutenances placées',
        quoi: 'Une soutenance est « placée » quand elle a, dans le planning commun, un jury de deux enseignants, un créneau d’une heure et une salle.',
        calcul: `<p>On compte les soutenances présentes dans le planning : <b>${pla.length} placées sur ${sous.length}</b> à organiser.</p>
          ${pla.length ? `<table class="sv-table"><thead><tr><th>Soutenance</th><th>Créneau</th><th>Salle</th><th>Jury</th></tr></thead><tbody>${pla.map(ligne).join('')}</tbody></table>` : ''}
          ${non.length ? `<p><b>Non placées :</b></p><ul>${non.map((s) => `<li><b>${esc(s.id)}</b> ${esc(s.etudiant)} : ${esc(raisonNon(s))}</li>`).join('')}</ul>` : ''}
          <p><b>Meilleur possible : ${opt ?? 'n/d'}.</b> Calculé par un solveur exact (OR-Tools, programmation par contraintes) qui voit toutes les contraintes d’un coup et cherche le plus grand nombre de soutenances plaçables sans enfreindre aucune règle. Il tourne avant le lancement des agents, puis de nouveau après chaque imprévu, sur la nouvelle situation et en repartant de zéro.${statut ? ` Au départ, le solveur a répondu « ${esc(statut)} »${statut === 'OPTIMAL' ? ' : c’est prouvé, on ne peut pas faire mieux' : ''}.` : ''}</p>`,
        code: [
          ['domain/rules.py', 'metriques()', 'compte les soutenances du planning'],
          ['agents.py', 'Ctx.plan_ajout() et Ctx.plan_retrait()', 'chaque changement du planning, journalisé'],
          ['runner.py', '_optimum()', 'lance le solveur avant les agents et après chaque imprévu'],
          ['domain/reference.py', 'solveur()', 'le solveur exact (OR-Tools CP-SAT, 15 s au plus)'],
        ],
        dire: esc(dire),
      };
    },

    douViolations() {
      const S = this.S;
      const v = S.metriques.violations;
      const det = S.metriques.detail_violations || [];
      return {
        titre: 'règles violées',
        quoi: `Une règle dure est une règle qu’un planning n’a jamais le droit d’enfreindre. Il y en a sept :</p>
          <ol><li>deux enseignants distincts dans le jury ;</li><li>au moins un juré expert du domaine (niveau ${META.expert_min} ou plus sur 5) ;</li>
          <li>le tuteur de l’étudiant ne peut pas être juré ;</li><li>jurés et tuteur disponibles à ce créneau ;</li>
          <li>personne à deux endroits au même créneau ;</li><li>une salle ouverte ce jour-là et pas déjà réservée ;</li>
          <li>personne au-delà de son maximum de jurys.</li></ol><p>`,
        calcul: `<p>Après chaque changement du planning, le code repasse toutes les soutenances placées au crible de ces sept règles. Règles violées = nombre de problèmes trouvés = <b>${v ?? 'n/d'}</b>.</p>
          ${det.length ? `<ul>${det.map((x) => `<li>${esc(x.soutenance || '')} : ${esc(x.probleme)}</li>`).join('')}</ul>` : ''}
          <p>Ce n’est pas un hasard : le LLM ne choisit jamais librement. Le code lui écrit des options déjà vérifiées (créneaux libres, jurys faisables) et refuse toute réponse qui sort de ces options.</p>`,
        code: [
          ['domain/rules.py', 'valider()', 'vérifie tout le planning'],
          ['domain/rules.py', 'problemes_jury() et problemes_affectation()', 'les règles, une par une'],
          ['agents.py', 'Ctx.mesurer()', 'recalcule les mesures à chaque changement du planning'],
          ['prompts.py', 'valider (dans chaque question)', 'refuse une réponse du LLM hors des options proposées'],
        ],
        dire: v ? esc(`${v} règle(s) violée(s) : c’est anormal, voir le détail ci-dessus.`)
          : '0 règle violée, c’est voulu, et ce n’est pas un mérite du LLM : le code ne lui propose que des options déjà vérifiées, refuse toute réponse hors de ces options et revérifie le planning à chaque changement. C’est notre garde-fou : <b>le LLM décide, le code vérifie</b>.',
      };
    },

    douMessages() {
      const S = this.S;
      const types = Object.entries(S.parType).sort((a, b) => b[1] - a[1]);
      const total = S.compteurs.messages;
      const top = types.filter(([t]) => t !== 'ack').slice(0, 2);
      const dire = `Ici ${nf(total)} messages A2A${top.length ? `, surtout « ${top.map(([t, n]) => `${t} » (${nf(n)})`).join(' et « ')}` : ''}. `
        + (S.arch === 'p2p' ? 'En pair-à-pair, chaque tuteur interroge tous ses collègues pour chacune de ses soutenances, puis attribue et fait confirmer : c’est le prix de l’absence de chef.'
          : 'Avec l’orchestrateur, tout passe par un agent central : il collecte une seule fois les informations de chacun, puis soumet à chacun sa partie du planning.');
      return {
        titre: 'messages A2A',
        quoi: 'Un message A2A, c’est une requête qu’un agent envoie au serveur d’un autre agent (JSON-RPC sur HTTP), ou la réponse qu’il reçoit. Un échange compte donc deux messages : la question et la réponse. Dans la conversation, une bulle montre une requête avec sa réponse ; un appel à 7 collègues = 7 requêtes + 7 réponses = 14 messages.',
        calcul: `<p><b>${nf(total)}</b> messages comptés, par type :</p>
          <table class="sv-table"><thead><tr><th>Type</th><th>Ce que c’est</th><th class="n">Nombre</th></tr></thead><tbody>
          ${types.map(([t, n]) => `<tr><td><code>${esc(t)}</code></td><td>${esc(TYPE_CLAIR[t] || '')}</td><td class="n">${nf(n)}</td></tr>`).join('')}
          <tr class="total"><td colspan="2">Total</td><td class="n">${nf(total)}</td></tr></tbody></table>
          <p>Dont ${nf(S.compteurs.ack)} accusés de réception (« bien reçu »), affichés ✓✓ dans la conversation.</p>
          <p><b>Non comptés : ${nf(S.compteurs.systeme)} messages du « Système »</b> (top départ, annonce des imprévus et leurs accusés de réception) : ils jouent le rôle de l’horloge et du monde extérieur, pas de la coordination.</p>`,
        code: [
          ['a2a_layer.py', 'Transport.envoyer()', 'envoie la requête A2A, journalise la requête puis la réponse'],
          ['bus.py', 'Bus.emit()', 'compteur « messages » (sauf les messages du Système, compte=False)'],
          ['resumes.py', 'fabrique_resume()', 'la phrase en français affichée dans chaque bulle'],
        ],
        dire: esc(dire),
      };
    },

    douRevele() {
      const S = this.S;
      const R = S.revele;
      const m = S.metriques;
      const c = R.creneaux.size;
      const p = R.prefs.size;
      const moteur = m.revele_creneaux !== undefined ? `${nf(m.revele_creneaux)} créneaux, ${nf(m.revele_preferences)} préférences, ${nf(m.revele_expositions)} copies` : null;
      const egal = m.revele_creneaux === c && m.revele_preferences === p && m.revele_expositions === R.copies;
      const sources = [
        R.appels ? `<tr><td>appels à candidatures</td><td>le tuteur envoie les créneaux qu’il envisage à chaque collègue</td><td class="n">${nf(R.appels)}</td></tr>` : '',
        R.candidatures ? `<tr><td>candidatures</td><td>chaque candidat dévoile les créneaux qu’il propose au tuteur</td><td class="n">${nf(R.candidatures)}</td></tr>` : '',
        R.infos ? `<tr><td>infos (à l’orchestrateur)</td><td>chaque enseignant envoie toutes ses disponibilités et ses préférences</td><td class="n">${nf(R.infos)}</td></tr>` : '',
      ].join('');
      let dire;
      if (S.arch === 'p2p') dire = `En pair-à-pair, ${p ? `${nf(p)} préférence(s) sortent des agents` : 'aucune préférence ne sort des agents'} : seuls des créneaux circulent. Mais chaque tuteur envoie ses créneaux envisagés à tous ses collègues : ${nf(c)} infos distinctes, reçues ${nf(R.copies)} fois.`;
      else dire = `Avec l’orchestrateur, chaque enseignant confie tout à un seul agent, y compris ses préférences (${nf(p)}) : ${nf(c + p)} infos distinctes, mais seulement ${nf(R.copies)} copies. Le revers : l’orchestrateur sait tout.`;
      return {
        titre: 'infos privées révélées',
        quoi: 'Les disponibilités et les préférences d’un enseignant (« plutôt le matin », « pas le mercredi après-midi »…) sont privées : il ne les confie qu’à son propre agent. On compte ce que les agents ont dû en dévoiler à d’autres agents pour se coordonner. Moins il y en a, mieux la vie privée est respectée.',
        calcul: `<p><b>Infos distinctes : ${nf(c)} créneaux + ${nf(p)} préférences = ${nf(c + p)}</b> (une même info qui sort deux fois ne compte qu’une fois). C’est le grand chiffre.</p>
          <p><b>Copies reçues par d’autres agents : ${nf(R.copies)}</b> (une info envoyée à 7 collègues compte 7 fois). D’où elles viennent :</p>
          <table class="sv-table"><thead><tr><th>Messages</th><th>Ce qui est dévoilé</th><th class="n">Copies</th></tr></thead><tbody>${sources || '<tr><td colspan="3">rien pour l’instant</td></tr>'}</tbody></table>
          <p class="sv-petit">Vérification : ces chiffres sont recalculés ici à partir des messages de la conversation. ${moteur ? `Dernière mesure du moteur : ${moteur}${egal ? ' : identique' : ' (le moteur rafraîchit sa mesure à chaque changement du planning, d’où un petit décalage possible en cours d’exécution)'}.` : ''}</p>
          <p class="sv-petit">Limite de la mesure : elle compte les créneaux et préférences transmis comme données, pas les motifs écrits par le LLM, qui peuvent mentionner une préférence en toutes lettres.</p>`,
        code: [
          ['bus.py', 'Bus.reveler()', 'compte les infos distinctes et les copies'],
          ['agents.py', 'ProfAgent._organiser()', 'pair-à-pair : l’appel à candidatures dévoile les créneaux envisagés'],
          ['agents.py', 'ProfAgent._sur_appel_candidatures()', 'pair-à-pair : la candidature dévoile les créneaux proposés'],
          ['agents.py', 'ProfAgent._sur_demande_infos()', 'orchestrateur : disponibilités et préférences envoyées'],
        ],
        dire: esc(dire),
      };
    },
  };

  window.Soutenance = SV;
  SV.init();
})();
