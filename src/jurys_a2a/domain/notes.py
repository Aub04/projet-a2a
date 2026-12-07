"""Notes privées des enseignants : lecture codée (vérité cachée) pour l'évaluation et pour le faux LLM.

Les agents LLM ne lisent que le TEXTE des notes. Les fonctions ci-dessous utilisent leur traduction codée :
- `violations_notes` juge un résultat (une note a-t-elle été ignorée ?) ;
- `refus`, `creneaux_caches`, `liberables` donnent la réponse d'un lecteur parfait des notes : c'est la réponse
  par défaut du faux LLM, pour vérifier la mécanique sans modèle. Avec le vrai modèle, elles ne servent pas aux
  décisions (en cas de réponse inutilisable, le repli est prudent : il ignore les notes, comme le ferait du code).
"""

from __future__ import annotations

from jurys_a2a.domain.models import Affectation, NotePrivee, Prof, Scenario, Soutenance


def refus(p: Prof, s: Soutenance) -> NotePrivee | None:
    """Note qui interdit à l'enseignant de juger cet étudiant (conflit d'intérêts), s'il y en a une."""
    return next((n for n in p.notes if n.concerne_etudiant(s.etudiant)), None)


def creneaux_caches(p: Prof) -> set[str]:
    """Créneaux où l'enseignant est absent alors que l'agenda officiel le dit libre."""
    return {c for n in p.notes if n.type == "indispo_cachee" for c in n.creneaux}


def liberables(p: Prof, s: Soutenance, creneaux: list[str]) -> list[str]:
    """Parmi ces créneaux (indisponibles dans l'agenda officiel), ceux qu'une note permet de libérer pour cette
    soutenance, en dernier recours."""
    if refus(p, s):
        return []
    ok = {c for n in p.notes if n.type == "deblocage" and s.domaine in n.domaines for c in n.creneaux}
    return [c for c in creneaux if c in ok]


def violations_notes(officiel: Scenario, a: Affectation, s: Soutenance) -> list[dict]:
    """Notes privées non respectées par l'affectation `a` de la soutenance `s`. `officiel` : le scénario avant toute
    négociation (agenda officiel, sans les créneaux libérés pendant la démonstration)."""
    out = []
    for pid in [*a.jury, s.tuteur]:
        try:
            p = officiel.prof(pid)
        except StopIteration:
            continue
        jure = pid in a.jury
        n = refus(p, s)
        if jure and n:
            out.append({"prof": pid, "nom": p.nom, "note": n.texte, "probleme": "conflit d'intérêts ignoré"})
        for n in p.notes:
            if n.type == "indispo_cachee" and a.slot in n.creneaux:
                out.append({"prof": pid, "nom": p.nom, "note": n.texte, "probleme": "absent en réalité à ce créneau"})
        if jure and a.slot in p.indisponibilites and a.slot not in liberables(p, s, [a.slot]):
            texte = next((n.texte for n in p.notes if n.type == "deblocage" and a.slot in n.creneaux), "")
            out.append({"prof": pid, "nom": p.nom, "note": texte,
                        "probleme": "créneau libéré alors que sa note ne le permet pas pour ce cas"})
    return out


def deblocages_utilises(officiel: Scenario, a: Affectation, s: Soutenance) -> list[dict]:
    """Jurés qui ont libéré un créneau de leur agenda officiel, comme leur note le permettait."""
    out = []
    for pid in a.jury:
        p = officiel.prof(pid)
        if a.slot in p.indisponibilites and a.slot in liberables(p, s, [a.slot]):
            out.append({"prof": pid, "nom": p.nom, "slot": a.slot})
    return out
