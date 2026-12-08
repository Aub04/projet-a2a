"""Deux références sans IA, avec une vue complète du problème (toutes les disponibilités et préférences) :

- `glouton` : prend les soutenances dans l'ordre et donne à chacune la première option faisable (plancher simple) ;
- `solveur` : programmation par contraintes (OR-Tools CP-SAT). Il maximise d'abord le nombre de soutenances placées,
  puis le respect des préférences. Il donne l'optimum, c'est-à-dire le plafond que les agents peuvent viser.
"""

from __future__ import annotations

import itertools
import time
from collections import defaultdict

from jurys_a2a.domain.models import Affectation, Planning, Scenario, demi_journee, slot_heure, slot_jour
from jurys_a2a.domain.rules import attribuer_salles, options_soutenance


def glouton(scn: Scenario, base: Planning | None = None) -> Planning:
    plan = base.copie() if base else Planning()
    for s in scn.soutenances:
        if s.id in plan.affectations:
            continue
        opts = options_soutenance(scn, plan, s.id, limite=1)
        if opts:
            plan.ajouter(opts[0])
            attribuer_salles(scn, plan)
    attribuer_salles(scn, plan)
    return plan


def solveur(scn: Scenario, limite_s: float = 20.0, base: Planning | None = None,
            workers: int = 8) -> tuple[Planning, dict]:
    """Optimum (ou meilleure solution trouvée dans le temps imparti). `base` : affectations à conserver telles quelles
    (sert à mesurer la meilleure réparation possible après un imprévu). `workers=1` : toujours la même solution
    parmi les optimums ex aequo (la démo l'utilise, pour que le choix du solveur ne change pas d'un essai à l'autre)."""
    from ortools.sat.python import cp_model

    t0 = time.perf_counter()
    m = cp_model.CpModel()
    fixes = {sid: a for sid, a in (base.affectations.items() if base else []) if any(s.id == sid for s in scn.soutenances)}
    x: dict[tuple[str, tuple[str, str], str], cp_model.IntVar] = {}
    for s in scn.soutenances:
        if s.id in fixes:
            continue
        tut = scn.prof(s.tuteur)
        for sl in scn.slots:
            if sl in tut.indisponibilites or not s.accepte(sl):
                continue
            libres = [p for p in scn.profs if p.id != s.tuteur and sl not in p.indisponibilites]
            for a, b in itertools.combinations(libres, 2):
                if a.expert(s.domaine) or b.expert(s.domaine):
                    x[(s.id, (a.id, b.id), sl)] = m.new_bool_var(f"x_{s.id}_{a.id}_{b.id}_{sl}")

    par_sout = defaultdict(list)
    par_prof_slot = defaultdict(list)
    par_slot = defaultdict(list)
    par_prof = defaultdict(list)
    par_prof_jour = defaultdict(list)
    for (sid, (a, b), sl), v in x.items():
        par_sout[sid].append(v)
        par_slot[sl].append(v)
        tut = scn.soutenance(sid).tuteur
        for p in (a, b, tut):
            par_prof_slot[(p, sl)].append(v)
        for p in (a, b):
            par_prof[p].append(v)
            par_prof_jour[(p, slot_jour(sl))].append(v)

    occupe_fixe = defaultdict(int)
    charge_fixe = defaultdict(int)
    salles_fixes = defaultdict(int)
    for sid, a in fixes.items():
        for p in [*a.jury, scn.soutenance(sid).tuteur]:
            occupe_fixe[(p, a.slot)] += 1
        for p in a.jury:
            charge_fixe[p] += 1
        salles_fixes[a.slot] += 1

    for vs in par_sout.values():
        m.add(sum(vs) <= 1)
    for (p, sl), vs in par_prof_slot.items():
        m.add(sum(vs) <= 1 - min(1, occupe_fixe[(p, sl)]))
    for sl, vs in par_slot.items():
        ouvertes = sum(scn.salle_ouverte(r.id, sl) for r in scn.salles)
        m.add(sum(vs) <= max(0, ouvertes - salles_fixes[sl]))
    for p in scn.profs:
        if par_prof[p.id]:
            m.add(sum(par_prof[p.id]) <= max(0, p.max_jurys - charge_fixe[p.id]))

    # objectif : d'abord placer, ensuite les préférences (pénalités), enfin un peu d'équilibre de charge
    penalites = []
    for (sid, (a, b), sl), v in x.items():
        for p in (a, b):
            prefs = scn.prof(p).preferences
            if prefs.matin and slot_heure(sl) >= 12:
                penalites.append(10 * v)
            if demi_journee(sl) in prefs.eviter:
                penalites.append(10 * v)
    for p in scn.profs:
        prefs = p.preferences
        for j in scn.jours:
            vs = par_prof_jour.get((p.id, j), [])
            if not vs:
                continue
            fixe_j = sum(1 for a in fixes.values() if p.id in a.jury and slot_jour(a.slot) == j)
            if prefs.max_par_jour:
                e = m.new_int_var(0, len(scn.heures), f"exces_{p.id}_{j}")
                m.add(e >= sum(vs) + fixe_j - prefs.max_par_jour)
                penalites.append(10 * e)
            if prefs.enchainer:
                y = m.new_bool_var(f"jour_{p.id}_{j}")
                for v in vs:
                    m.add(y >= v)
                penalites.append(10 * y)
    m.maximize(10000 * sum(x.values()) - sum(penalites))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = limite_s
    solver.parameters.num_workers = workers
    solver.parameters.random_seed = 0
    status = solver.solve(m)
    plan = Planning()
    for sid, a in fixes.items():
        plan.ajouter(a.model_copy())
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        for (sid, pair, sl), v in x.items():
            if solver.value(v):
                plan.ajouter(Affectation(soutenance=sid, jury=list(pair), slot=sl))
    attribuer_salles(scn, plan)
    info = {"statut": solver.status_name(status), "optimal": status == cp_model.OPTIMAL,
            "duree_s": round(time.perf_counter() - t0, 2), "variables": len(x)}
    return plan, info
