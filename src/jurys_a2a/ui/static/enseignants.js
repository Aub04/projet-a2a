"use strict";
/* Page « Les enseignants » : une fiche par enseignant, à partir de /api/enseignants (agenda officiel du scénario). */

const $ = (s, r = document) => r.querySelector(s);
const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const majuscule = (t) => (t ? t[0].toUpperCase() + t.slice(1) : "");
const civilites = new Set(["M.", "Mme", "Mlle", "Dr"]);
const NIVEAU_EXPERT = 4;

function initiales(nom) {
  const mots = String(nom).split(/\s+/).filter((m) => !civilites.has(m));
  return ((mots[0] || "?")[0] + (mots.length > 1 ? mots[mots.length - 1][0] : "")).toUpperCase();
}
const feminin = (p) => p.nom.startsWith("Mme");
const slotId = (j, h) => `${j}-${String(h).padStart(2, "0")}`;

// « Absent lundi toute la journée ; mardi matin. » : l'agenda dit en une phrase
function resumeAbsences(p, jours, heures) {
  const abs = new Set(p.indisponibilites);
  const matin = heures.filter((h) => h < 12), aprem = heures.filter((h) => h >= 12);
  const morceaux = [];
  for (const j of jours) {
    const a = heures.filter((h) => abs.has(slotId(j.id, h)));
    if (!a.length) continue;
    if (a.length === heures.length) morceaux.push(`${j.label} toute la journée`);
    else if (a.length === matin.length && matin.every((h) => a.includes(h))) morceaux.push(`${j.label} matin`);
    else if (a.length === aprem.length && aprem.every((h) => a.includes(h))) morceaux.push(`${j.label} après-midi`);
    else morceaux.push(`${j.label} à ${a.map((h) => `${h} h`).join(", ")}`);
  }
  if (!morceaux.length) return `Disponible${feminin(p) ? "" : ""} toute la semaine.`;
  return `Absent${feminin(p) ? "e" : ""} ${morceaux.join(" ; ")}.`;
}

function agenda(p, jours, heures) {
  const abs = new Set(p.indisponibilites);
  const matin = heures.filter((h) => h < 12), aprem = heures.filter((h) => h >= 12);
  const th = (h) => `<th scope="col">${h} h</th>`;
  const cellule = (j, h) => {
    const absent = abs.has(slotId(j.id, h));
    const quoi = absent ? "absent" : "disponible";
    return `<td${absent ? ' class="absent"' : ""} title="${esc(`${majuscule(j.label)} ${h} h : ${quoi}`)}"><span class="lecteur">${quoi}</span></td>`;
  };
  const lignes = jours.map((j) => `<tr><th scope="row">${esc(majuscule(j.label))}</th>${matin.map((h) => cellule(j, h)).join("")}
    <td class="coupure"></td>${aprem.map((h) => cellule(j, h)).join("")}</tr>`).join("");
  return `<table class="agenda"><thead><tr><th></th>${matin.map(th).join("")}<th class="coupure"></th>${aprem.map(th).join("")}</tr></thead>
    <tbody>${lignes}</tbody></table>`;
}

function fiche(p, d) {
  const f = feminin(p);
  const experts = p.expertises.filter((e) => e.niveau >= NIVEAU_EXPERT);
  const prefs = p.preferences.textes || [];
  const notes = p.notes || [];
  return `<article class="fiche" id="${esc(p.id)}">
    <header class="fiche-tete">
      <span class="initiales" aria-hidden="true">${esc(initiales(p.nom))}</span>
      <div><h2>${esc(p.nom)}</h2>${p.bio ? `<p class="bio">${esc(majuscule(p.bio))}</p>` : ""}</div>
    </header>
    <dl class="faits">
      <dt>Expert${f ? "e" : ""} en</dt>
      <dd>${experts.length ? experts.map((e) => `${esc(e.domaine)} <span class="niveau">${e.niveau}/5</span>`).join(", ") : '<span class="niveau">aucun sujet</span>'}</dd>
      <dt>Jurys</dt><dd>${p.max_jurys} au plus sur la semaine</dd>
      <dt>${f ? "Tutrice" : "Tuteur"} de</dt>
      <dd>${p.tutores.length ? p.tutores.map((t) => `${esc(t.etudiant)} <span class="niveau">(${esc(t.domaine)})</span>`).join(", ") : '<span class="niveau">personne cette semaine</span>'}</dd>
    </dl>
    <section class="bloc">
      <h3>Sa semaine</h3>
      ${agenda(p, d.jours, d.heures)}
      <p class="resume">${esc(resumeAbsences(p, d.jours, d.heures))}</p>
    </section>
    <section class="bloc">
      <h3>Ses préférences</h3>
      ${prefs.length ? `<ul class="prefs">${prefs.map((t) => `<li>${esc(majuscule(t))}.</li>`).join("")}</ul>` : '<p class="aucune">Aucune préférence particulière.</p>'}
    </section>
    ${notes.length ? `<section class="bloc">
      <h3>Confié à son seul agent</h3>
      ${notes.map((n) => `<blockquote class="note">« ${esc(n.texte)} »<span class="quand">Ni l’école, ni l’orchestrateur, ni le solveur ne la voient.</span></blockquote>`).join("")}
    </section>` : ""}
  </article>`;
}

function experts(d) {
  const par = new Map(Object.values(d.domaines).map((x) => [x, []]));
  for (const p of d.profs) {
    for (const e of p.expertises) if (e.niveau >= NIVEAU_EXPERT && par.has(e.domaine)) par.get(e.domaine).push({ p, niveau: e.niveau });
  }
  $("#experts").innerHTML = [...par].map(([domaine, liste]) => `<dt>${esc(majuscule(domaine))}</dt><dd>${liste.length
    ? liste.sort((a, b) => b.niveau - a.niveau).map((x) => `<a href="#${esc(x.p.id)}">${esc(x.p.nom)}</a> <span class="niveau">${x.niveau}/5</span>`).join(", ")
    : '<span class="personne">personne</span>'}</dd>`).join("");
}

async function init() {
  try {
    const d = await (await fetch("/api/enseignants")).json();
    const confidents = d.profs.filter((p) => p.notes?.length).length;
    const trois = ["", "Un", "Deux", "Trois", "Quatre", "Cinq", "Six", "Sept", "Huit"][confidents] || String(confidents);
    $("#intro").textContent = `${d.profs.length} enseignants, ${d.nb_soutenances} soutenances déjà prévues, du lundi au mercredi. Chaque enseignant est représenté par son propre agent IA. Voici ce que l’école sait de chacun : ses sujets d’expertise, ses absences et ses préférences.`
      + (confidents ? ` ${trois} d’entre eux ont aussi confié à leur seul agent une information que l’école ignore.` : "");
    $("#fiches").innerHTML = d.profs.map((p) => fiche(p, d)).join("");
    experts(d);
  } catch (e) {
    $("#fiches").innerHTML = `<p class="chargement">Impossible de charger les enseignants : ${esc(e.message || e)}</p>`;
  }
}

init();
