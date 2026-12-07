"""Démo « demande de soutenance » : lecture de la demande, puis négociation complète dans les deux architectures.

Faux LLM et transport en mémoire : pas de modèle ni de ports HTTP pendant les tests.
"""

from __future__ import annotations

import asyncio

import pytest

from jurys_a2a import demande as dm
from jurys_a2a.runner import charger_scenario


@pytest.fixture(scope="module")
def scn():
    return dm.scenario_demo(charger_scenario("vitrine"))


@pytest.mark.parametrize("texte, attendu", [
    ("Inès Dubois, cybersécurité, mardi", {"etudiant": "Inès Dubois", "domaine": "cyber", "jour": "mar"}),
    ("Organise la soutenance de Léo Fournier en IA lundi", {"etudiant": "Léo Fournier", "domaine": "ia", "jour": "lun"}),
    ("Sarah Klein, développement web, mercredi", {"etudiant": "Sarah Klein", "domaine": "web", "jour": "mer"}),
])
def test_interpreter_sans_modele(scn, texte, attendu):
    d = asyncio.run(dm.interpreter(scn, texte, llm_mode="faux"))  # sans modèle : les règles simples
    assert {k: d[k] for k in attendu} == attendu
    tuteur = next(p for p in scn.profs if p.id == d["tuteur"])  # tuteur choisi par défaut : présent ce jour-là
    assert any(f"{d['jour']}-{h}" not in tuteur.indisponibilites for h in scn.heures)


def test_scenario_demo(scn):
    assert len(scn.soutenances) == dm.NB_SOUTENANCES_SEMAINE and not scn.evenements


@pytest.mark.parametrize("arch", ["p2p", "orchestrateur"])
def test_demander(scn, arch, tmp_path):
    from jurys_a2a.bus import Bus

    demande = asyncio.run(dm.interpreter(scn, "Inès Dubois, cybersécurité, mardi", llm_mode="faux"))
    bus = Bus(f"test_{arch}_demande", tmp_path / arch)
    res = asyncio.run(dm.demander(scn, arch, demande, llm_mode="faux", bus=bus, transport="memoire"))
    assert res.get("erreur") is None, res.get("erreur")
    r = res["demande_resultat"]
    assert r["placee"] and r["violations"] == 0
    assert r["slot"].startswith("mar") and len(r["jury"]) == 2 and any(j["expert"] for j in r["jury"])
    assert r["messages"] > 0 and r["appels_llm"] > 0
    kinds = [e["kind"] for e in bus.events]
    assert kinds[0] == "run_start" and "semaine" in kinds and "demande_resultat" in kinds and kinds[-1] == "run_end"
