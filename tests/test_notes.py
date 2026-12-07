"""Scénario « confidentiel » : notes privées que seul l'agent de chaque enseignant connaît.

On vérifie (faux LLM, lecteur parfait des notes, transport en mémoire) que les agents respectent les notes là où un
solveur qui n'a que l'agenda officiel se trompe, et que le cas témoin reste un cas où le solveur suffit.
"""

from __future__ import annotations

import asyncio
import re

import pytest

from jurys_a2a import config, prompts
from jurys_a2a import demande as dm
from jurys_a2a.bus import Bus
from jurys_a2a.domain.confidentiel import confidentiel
from jurys_a2a.domain.models import Affectation, Soutenance
from jurys_a2a.domain.notes import liberables, violations_notes
from jurys_a2a.runner import RACINE, charger_scenario


@pytest.fixture(scope="module")
def scn():
    return dm.scenario_demo(charger_scenario("confidentiel"))


def test_fichier_a_jour():
    """Le JSON versionné correspond au code qui le génère (python -m jurys_a2a.domain.confidentiel)."""
    assert charger_scenario("confidentiel") == confidentiel()


def test_vitrine_sans_notes():
    """La vitrine et la campagne gardent exactement leurs prompts : pas de section « notes privées »."""
    v = charger_scenario("vitrine")
    assert not any(p.notes for p in v.profs)
    assert all("notes privées" not in prompts.systeme_prof(p) for p in v.profs)
    assert "notes privées" in prompts.systeme_prof(charger_scenario("confidentiel").prof("benali"))


def test_violations_notes(scn):
    ines = Soutenance(id="E10", etudiant="Inès Dubois", sujet="x", domaine="cyber", tuteur="durand", jour="mar")
    assert [v["prof"] for v in violations_notes(scn, Affectation(soutenance="E10", jury=["benali", "ndiaye"], slot="mar-11"), ines)] == ["benali"]
    assert violations_notes(scn, Affectation(soutenance="E10", jury=["lambert", "ndiaye"], slot="mar-14"), ines) == []
    ia = Soutenance(id="E11", etudiant="Léo Fournier", sujet="x", domaine="ia", tuteur="leroy", jour="mar")
    assert liberables(scn.prof("lambert"), ia, ["mar-14"]) == []  # sa note ne vaut que pour cyber et systèmes
    assert violations_notes(scn, Affectation(soutenance="E11", jury=["lambert", "martin"], slot="mar-14"), ia)
    yanis = Soutenance(id="E12", etudiant="Yanis Morel", sujet="x", domaine="cyber", tuteur="martin", jour="lun")
    assert violations_notes(scn, Affectation(soutenance="E12", jury=["lambert", "leroy"], slot="lun-11"), yanis)


def _demande(scn, texte, arch):
    d = asyncio.run(dm.interpreter(scn, texte, llm_mode="faux"))
    res = asyncio.run(dm.demander(scn, arch, d, llm_mode="faux", bus=Bus(f"t_{arch}", None), transport="memoire"))
    assert res.get("erreur") is None, res.get("erreur")
    return d, res["demande_resultat"]


@pytest.mark.parametrize("arch", ["p2p", "orchestrateur"])
@pytest.mark.parametrize("texte, jour, liberation", [
    ("Inès Dubois, cybersécurité, mardi", "mar", True),   # conflit d'intérêts + créneau libéré en dernier recours
    ("Yanis Morel, cybersécurité, lundi", "lun", False),  # absence hors agenda
])
def test_agents_respectent_les_notes(scn, arch, texte, jour, liberation):
    d, r = _demande(scn, texte, arch)
    assert r["placee"] and r["slot"].startswith(jour) and r["violations"] == 0
    assert r["notes_violees"] == [] and r["notes_en_jeu"]
    assert bool(r["deblocages"]) == liberation
    ref = dm.reference_sans_ia(scn, d)  # le solveur, avec le seul agenda officiel, se trompe
    assert ref["placee"] and ref["notes_violees"]


def test_cas_temoin(scn):
    d, r = _demande(scn, "Léo Fournier, IA, mardi", "orchestrateur")
    assert r["placee"] and not r["notes_violees"] and not r["notes_en_jeu"]
    assert not dm.reference_sans_ia(scn, d)["notes_violees"]


def test_modele_dans_config():
    """Le nom du modèle n'est écrit qu'une fois, dans config.toml."""
    assert config.MODELE and (RACINE / "config.toml").exists()
    motif = re.compile(r"qwen\d|llama\d|gemma\d|mistral", re.I)
    for f in [*(RACINE / "src").rglob("*.py"), *(RACINE / "src").rglob("*.js"), *(RACINE / "src").rglob("*.html")]:
        assert not motif.search(f.read_text(encoding="utf-8")), f"nom de modèle écrit en dur dans {f}"
