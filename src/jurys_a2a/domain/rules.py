"""Règles dures (vérifiées par le code), validateur de planning et mesures de qualité.

Règles dures d'une soutenance planifiée :
  1. jury de deux enseignants distincts, dont aucun n'est le tuteur de l'étudiant ;
  2. au moins un juré expert du domaine (niveau >= 4) ;
  3. les deux jurés et le tuteur (qui assiste) sont disponibles et ne sont pas ailleurs à ce créneau ;
  4. une salle ouverte et libre à ce créneau ;
  5. aucun enseignant ne dépasse son nombre maximal de jurys.
"""

from __future__ import annotations

import itertools
import math
import statistics
from collections import Counter, defaultdict

from jurys_a2a.domain.models import (
    JOURS_LABEL,
    Affectation,
    Planning,
    Scenario,
    demi_journee,
    slot_heure,
    slot_jour,
)


# --- occupation -------------------------------------------------------------------------------------------


def occupations(scn: Scenario, planning: Planning, sauf: str | None = None) -> dict[str, dict[str, str]]:
    """prof -> {créneau: soutenance} pour les jurés ET le tuteur (qui assiste à la soutenance de son étudiant)."""
    occ: dict[str, dict[str, str]] = defaultdict(dict)
    for sid, a in planning.affectations.items():
        if sid == sauf:
            continue
        tuteur = _tuteur(scn, sid)
        for p in [*a.jury, tuteur]:
            if p:
                occ[p][a.slot] = sid
    return occ


def _tuteur(scn: Scenario, sid: str) -> str | None:
    for s in scn.soutenances:
        if s.id == sid:
            return s.tuteur
    return None


def charges(planning: Planning, sauf: str | None = None) -> Counter:
    c: Counter = Counter()
    for sid, a in planning.affectations.items():
        if sid != sauf:
            c.update(a.jury)
    return c


def salles_prises(planning: Planning, sauf: str | None = None) -> dict[str, set[str]]:
    out: dict[str, set[str]] = defaultdict(set)
    for sid, a in planning.affectations.items():
        if sid != sauf and a.salle:
            out[a.slot].add(a.salle)
    return out


def salles_libres(scn: Scenario, planning: Planning, slot: str, sauf: str | None = None) -> list[str]:
    prises = salles_prises(planning, sauf).get(slot, set())
    return [r.id for r in scn.salles if r.id not in prises and scn.salle_ouverte(r.id, slot)]


def nb_salles_dispo(scn: Scenario, planning: Planning, slot: str, sauf: str | None = None) -> int:
    """Salles encore attribuables à ce créneau, en comptant aussi les affectations sans salle encore réservée."""
    ouvertes = [r.id for r in scn.salles if scn.salle_ouverte(r.id, slot)]
    utilisees = sum(1 for sid, a in planning.affectations.items() if sid != sauf and a.slot == slot)
    return len(ouvertes) - utilisees


def prof_libre(scn: Scenario, pid: str, slot: str, occ: dict[str, dict[str, str]]) -> bool:
    return slot not in scn.prof(pid).indisponibilites and slot not in occ.get(pid, {})


# --- vérification d'une affectation -----------------------------------------------------------------------


def problemes_jury(scn: Scenario, sid: str, jury: list[str]) -> list[str]:
    s = scn.soutenance(sid)
    out = []
    if len(jury) != 2 or len(set(jury)) != 2:
        out.append("le jury doit compter deux enseignants distincts")
    if s.tuteur in jury:
        out.append(f"{scn.prof(s.tuteur).nom} est tuteur de l'étudiant et ne peut pas être juré")
    if not any(scn.prof(p).expert(s.domaine) for p in jury if any(q.id == p for q in scn.profs)):
        out.append("aucun juré n'est expert du domaine")
    return out


def problemes_affectation(scn: Scenario, planning: Planning, a: Affectation, verifier_salle: bool = True) -> list[str]:
    """Problèmes de l'affectation `a` par rapport au reste du planning (sans compter `a` elle-même)."""
    out = problemes_jury(scn, a.soutenance, a.jury)
    if a.slot not in scn.slots:
        return out + [f"créneau inconnu {a.slot}"]
    occ = occupations(scn, planning, sauf=a.soutenance)
    s = scn.soutenance(a.soutenance)
    if not s.accepte(a.slot):
        out.append(f"la soutenance doit avoir lieu {JOURS_LABEL.get(s.jour, s.jour)}")
    for p in [*a.jury, s.tuteur]:
        if a.slot in scn.prof(p).indisponibilites:
            out.append(f"{scn.prof(p).nom} n'est pas disponible à ce créneau")
        elif a.slot in occ.get(p, {}):
            out.append(f"{scn.prof(p).nom} est déjà pris à ce créneau ({occ[p][a.slot]})")
    ch = charges(planning, sauf=a.soutenance)
    for p in a.jury:
        if ch[p] + 1 > scn.prof(p).max_jurys:
            out.append(f"{scn.prof(p).nom} dépasserait son maximum de {scn.prof(p).max_jurys} jurys")
    if verifier_salle:
        if a.salle is None:
            if nb_salles_dispo(scn, planning, a.slot, sauf=a.soutenance) <= 0:
                out.append("aucune salle libre à ce créneau")
        else:
            if not scn.salle_ouverte(a.salle, a.slot):
                out.append(f"la salle {a.salle} est fermée ce jour-là")
            if a.salle in salles_prises(planning, sauf=a.soutenance).get(a.slot, set()):
                out.append(f"la salle {a.salle} est déjà réservée à ce créneau")
    return out


def valider(scn: Scenario, planning: Planning) -> list[dict]:
    """Toutes les violations de règles dures du planning (liste vide = planning valide)."""
    violations = []
    known = {s.id for s in scn.soutenances}
    for sid, a in planning.affectations.items():
        if sid not in known:
            violations.append({"soutenance": sid, "probleme": "soutenance inconnue"})
            continue
        for pb in problemes_affectation(scn, planning, a):
            if "dépasserait son maximum" in pb:
                continue  # compté globalement ci-dessous
            violations.append({"soutenance": sid, "probleme": pb})
    ch = charges(planning)
    for p in scn.profs:
        if ch[p.id] > p.max_jurys:
            violations.append({"soutenance": None, "probleme": f"{p.nom} a {ch[p.id]} jurys pour {p.max_jurys} au maximum"})
    return violations


# --- préférences et mesures -----------------------------------------------------------------------------


def satisfaction_prof(scn: Scenario, planning: Planning, pid: str) -> dict | None:
    """Satisfaction (0 à 1) de chaque préférence mesurable de l'enseignant, sur ses jurys. None s'il n'a aucun jury
    ou aucune préférence mesurable."""
    prefs = scn.prof(pid).preferences
    slots = [a.slot for a in planning.affectations.values() if pid in a.jury]
    if not slots or prefs.nb_criteres() == 0:
        return None
    n = len(slots)
    detail = {}
    if prefs.matin:
        detail["matin"] = sum(slot_heure(s) < 12 for s in slots) / n
    for dj in prefs.eviter:
        detail[f"eviter {dj}"] = sum(demi_journee(s) != dj for s in slots) / n
    if prefs.max_par_jour:
        par_jour = Counter(slot_jour(s) for s in slots)
        exces = sum(max(0, c - prefs.max_par_jour) for c in par_jour.values())
        detail["max_par_jour"] = 1 - exces / n
    if prefs.enchainer:
        jours = len({slot_jour(s) for s in slots})
        detail["enchainer"] = math.ceil(n / len(scn.heures)) / jours
    return detail


def score_preferences(scn: Scenario, planning: Planning) -> tuple[float | None, dict[str, float]]:
    par_prof = {}
    for p in scn.profs:
        d = satisfaction_prof(scn, planning, p.id)
        if d:
            par_prof[p.id] = sum(d.values()) / len(d)
    if not par_prof:
        return None, {}
    return sum(par_prof.values()) / len(par_prof), par_prof


def metriques(scn: Scenario, planning: Planning) -> dict:
    total = len(scn.soutenances)
    placees = sum(1 for sid in planning.affectations if any(s.id == sid for s in scn.soutenances))
    viol = valider(scn, planning)
    pref, par_prof = score_preferences(scn, planning)
    ch = charges(planning)
    taux = [ch[p.id] / p.max_jurys for p in scn.profs]
    return {
        "soutenances": total,
        "placees": placees,
        "taux_placement": placees / total if total else 1.0,
        "violations": len(viol),
        "detail_violations": viol,
        "valide": not viol,
        "score_preferences": pref,
        "preferences_par_prof": par_prof,
        "charges": {p.id: ch[p.id] for p in scn.profs},
        "ecart_charge": statistics.pstdev(taux) if len(taux) > 1 else 0.0,
    }


# --- options faisables (utilisées par les références et par l'orchestrateur) ---------------------------------


def options_soutenance(scn: Scenario, planning: Planning, sid: str, interdits: set[tuple[str, str]] = frozenset(),
                       limite: int | None = None) -> list[Affectation]:
    """Toutes les affectations (jury, créneau) faisables pour la soutenance compte tenu du planning actuel,
    triées de la meilleure à la moins bonne selon des critères simples (expertise, charge). La salle n'est pas
    choisie ici (il suffit qu'il en reste une). `interdits` : couples (enseignant, créneau) ou (enseignant,
    soutenance) écartés après une objection."""
    s = scn.soutenance(sid)
    occ = occupations(scn, planning, sauf=sid)
    ch = charges(planning, sauf=sid)
    candidats = [p for p in scn.profs if p.id != s.tuteur and ch[p.id] < p.max_jurys and (p.id, sid) not in interdits]
    out = []
    for slot in scn.slots:
        if not s.accepte(slot):
            continue
        if not prof_libre(scn, s.tuteur, slot, occ) or nb_salles_dispo(scn, planning, slot, sauf=sid) <= 0:
            continue
        libres = [p for p in candidats if prof_libre(scn, p.id, slot, occ) and (p.id, slot) not in interdits]
        for a, b in itertools.combinations(libres, 2):
            if not (a.expert(s.domaine) or b.expert(s.domaine)):
                continue
            score = (max(a.niveau(s.domaine), b.niveau(s.domaine)) * 10
                     - 3 * (ch[a.id] / a.max_jurys + ch[b.id] / b.max_jurys))
            out.append((score, Affectation(soutenance=sid, jury=sorted([a.id, b.id]), slot=slot)))
    out.sort(key=lambda x: (-x[0], x[1].slot, x[1].jury))
    res = [a for _, a in out]
    if not limite:
        return res
    # diversification : d'abord les meilleures options de créneaux et de jurés différents
    choisies: list[Affectation] = []
    vus_slots: set[str] = set()
    vus_jurys: set[tuple[str, ...]] = set()
    for a in res:
        if a.slot not in vus_slots and tuple(a.jury) not in vus_jurys:
            choisies.append(a)
            vus_slots.add(a.slot)
            vus_jurys.add(tuple(a.jury))
        if len(choisies) == limite:
            return choisies
    for a in res:
        if a not in choisies:
            choisies.append(a)
        if len(choisies) == limite:
            break
    return choisies


def attribuer_salles(scn: Scenario, planning: Planning) -> list[str]:
    """Donne une salle libre et ouverte à chaque affectation qui n'en a pas (ou dont la salle est devenue fermée).
    Renvoie les soutenances pour lesquelles aucune salle n'a été trouvée."""
    sans = []
    for sid, a in sorted(planning.affectations.items()):
        if a.salle and scn.salle_ouverte(a.salle, a.slot) and a.salle not in salles_prises(planning, sauf=sid).get(a.slot, set()):
            continue
        libres = salles_libres(scn, planning, a.slot, sauf=sid)
        if libres:
            a.salle = libres[0]
        else:
            a.salle = None
            sans.append(sid)
    return sans
