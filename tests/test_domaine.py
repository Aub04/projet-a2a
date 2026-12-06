"""Tests du domaine : règles dures, validateur, mesures, générateur, références."""

from jurys_a2a.domain.generator import SPLITS, charger, generer, hash_split
from jurys_a2a.domain.models import Affectation, Planning, appliquer_evenement
from jurys_a2a.domain.reference import glouton, solveur
from jurys_a2a.domain.rules import metriques, satisfaction_prof, valider
from jurys_a2a.domain.vitrine import vitrine

# empreintes des splits figés (voir docs/DECISIONS.md) : ils ne doivent jamais changer
HASH_DEV = "292aa507b5137fbcd12cfec94e391710f32409386a2b0adb5036fabe8e4f9640"
HASH_TEST = "f0b5fb9d64a402f2a907f170fd6fbcac670a6a211384f8cd6a0d0fbe390bc5aa"


def _plan(*affs):
    p = Planning()
    for a in affs:
        p.ajouter(a)
    return p


def test_splits_figes():
    assert hash_split("dev") == HASH_DEV
    assert hash_split("test") == HASH_TEST
    assert len(charger("test")) == len(SPLITS["test"]) == 21


def test_solution_cachee_valide_et_complete():
    for seed, diff in [(1, "facile"), (2, "serre"), (3, "tres_serre")]:
        scn, plan = generer(seed, diff)
        m = metriques(scn, plan)
        assert m["valide"] and m["placees"] == len(scn.soutenances)


def test_validateur_detecte_chaque_violation():
    scn = vitrine()
    ok = Affectation(soutenance="E01", jury=["ndiaye", "garcia"], slot="mar-09", salle="turing")
    assert not valider(scn, _plan(ok))
    tuteur = ok.model_copy(update={"jury": ["martin", "ndiaye"]})
    assert any("tuteur" in v["probleme"] for v in valider(scn, _plan(tuteur)))
    sans_expert = ok.model_copy(update={"jury": ["garcia", "leroy"], "slot": "mer-09"})
    assert any("expert" in v["probleme"] for v in valider(scn, _plan(sans_expert)))
    indispo = ok.model_copy(update={"slot": "lun-09"})  # Mme Ndiaye n'est pas là lundi 9h
    assert any("disponible" in v["probleme"] for v in valider(scn, _plan(indispo)))
    tuteur_absent = ok.model_copy(update={"slot": "mar-14"})  # la tutrice (Martin) n'est pas là mardi après-midi
    assert any("Martin" in v["probleme"] for v in valider(scn, _plan(tuteur_absent)))
    double = Affectation(soutenance="E05", jury=["martin", "garcia"], slot="mar-09", salle="lovelace")
    assert any("déjà pris" in v["probleme"] for v in valider(scn, _plan(ok, double)))
    meme_salle = Affectation(soutenance="E02", jury=["lambert", "moreau"], slot="mar-09", salle="turing")
    assert any("salle" in v["probleme"] for v in valider(scn, _plan(ok, meme_salle)))
    ferme = appliquer_evenement(scn, scn.evenements[1])  # turing fermé lundi
    lundi = ok.model_copy(update={"slot": "lun-10"})
    assert any("fermée" in v["probleme"] for v in valider(ferme, _plan(lundi)))


def test_maximum_de_jurys():
    scn = vitrine()
    p = scn.prof("leroy")
    p.max_jurys = 1
    a1 = Affectation(soutenance="E06", jury=["benali", "leroy"], slot="mer-09", salle="turing")
    a2 = Affectation(soutenance="E02", jury=["leroy", "lambert"], slot="mer-10", salle="turing")
    assert any("maximum" in v["probleme"] for v in valider(scn, _plan(a1, a2)))


def test_preferences_mesurees():
    scn = vitrine()
    matin = _plan(Affectation(soutenance="E09", jury=["martin", "leroy"], slot="lun-10", salle="turing"))
    aprem = _plan(Affectation(soutenance="E09", jury=["martin", "leroy"], slot="mer-15", salle="turing"))
    assert satisfaction_prof(scn, matin, "martin")["matin"] == 1.0
    sat = satisfaction_prof(scn, aprem, "martin")
    assert sat["matin"] == 0.0 and sat["eviter mer-pm"] == 0.0


def test_references():
    scn = vitrine()
    g = metriques(scn, glouton(scn))
    plan, info = solveur(scn)
    s = metriques(scn, plan)
    assert g["valide"] and s["valide"] and info["optimal"]
    assert s["placees"] == 12 and s["placees"] >= g["placees"]
    assert s["score_preferences"] >= g["score_preferences"]
