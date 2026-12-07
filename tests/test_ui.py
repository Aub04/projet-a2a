"""Tests rapides de l'interface Labo : routes de base, exécution complète, imprévu manuel, flux SSE.

Le moteur réel est utilisé (faux LLM, transport en mémoire pour ne pas ouvrir de ports) ; la simulation de
`ui/mock.py` est testée à part. Les exécutions sont écrites dans un dossier temporaire.
"""

from __future__ import annotations

import json
import time
from functools import partial
from pathlib import Path
from types import SimpleNamespace

import pytest
from starlette.testclient import TestClient

from jurys_a2a.ui import mock
from jurys_a2a.ui.server import create_app


def _moteur_reel():
    runner = pytest.importorskip("jurys_a2a.runner")
    # même module, mais transport en mémoire : pas de ports HTTP ouverts pendant les tests
    return SimpleNamespace(catalogue=runner.catalogue, charger_scenario=runner.charger_scenario, Controle=runner.Controle,
                           RUNS_DIR=runner.RUNS_DIR, executer=partial(runner.executer, transport="memoire"))


@pytest.fixture(params=["reel", "simulation"])
def client(request, tmp_path: Path):
    moteur = _moteur_reel() if request.param == "reel" else mock
    app = create_app(moteur=moteur, runs_dir=tmp_path / "runs", results_dir=tmp_path / "results")
    with TestClient(app) as c:
        c.moteur = request.param
        yield c


def _premier_scenario(c: TestClient) -> str:
    cat = c.get("/api/scenarios").json()
    assert cat, "catalogue vide"
    demo = [s for s in cat if s["split"] == "demo"]
    return (demo or cat)[0]["id"]


def _attendre_fin(c: TestClient, run_id: str, limite: float = 90.0) -> dict:
    t0 = time.time()
    while time.time() - t0 < limite:
        runs = {r["run_id"]: r for r in c.get("/api/runs").json()}
        r = runs.get(run_id)
        if r and not r["en_cours"] and r["termine"]:
            return r
        time.sleep(0.2)
    raise AssertionError(f"l'exécution {run_id} ne s'est pas terminée en {limite} s")


def _lire_flux(c: TestClient, run_id: str) -> list[dict]:
    evs = []
    with c.stream("GET", f"/api/runs/{run_id}/flux") as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        for line in r.iter_lines():
            if line.startswith("data: "):
                ev = json.loads(line[6:])
                evs.append(ev)
                if ev["kind"] == "fin_flux":
                    break
    return evs


def test_pages_statiques(client: TestClient):
    r = client.get("/")  # la démo « demande de soutenance »
    assert r.status_code == 200 and "Organiser une soutenance" in r.text
    r = client.get("/labo")  # le mode expert
    assert r.status_code == 200 and "Labo" in r.text
    for f in ("demo.js", "demo.css", "app.js", "style.css", "soutenance.js", "soutenance.css"):
        assert client.get(f"/static/{f}").status_code == 200


def test_demande_api(client: TestClient):
    ctx = client.get("/api/demande/contexte").json()
    assert len(ctx["profs"]) == 8 and ctx["nb_soutenances"] == 9 and ctx["salles"]
    d = client.post("/api/demande/interpreter", json={"texte": "Inès Dubois, cybersécurité, mardi", "llm": "faux"}).json()
    assert d["etudiant"] == "Inès Dubois" and d["domaine"] == "cyber" and d["jour"] == "mar"
    assert d["tuteur"] in {p["id"] for p in ctx["profs"]}
    assert client.post("/api/demande/interpreter", json={"texte": "  "}).status_code == 400


def test_meta_sante(client: TestClient):
    m = client.get("/api/meta").json()
    assert m["domaines"]["ia"] and m["jours"]["lun"] == "lundi" and m["expert_min"] >= 1
    s = client.get("/api/sante").json()  # ne doit pas échouer, qu'Ollama tourne ou non
    assert isinstance(s["ollama"], bool) and s["moteur"] in ("simulation", "moteur réel")


def test_scenarios(client: TestClient):
    sid = _premier_scenario(client)
    d = client.get(f"/api/scenarios/{sid}").json()
    assert d["id"] == sid and d["profs"] and d["soutenances"] and d["salles"]
    assert client.get("/api/scenarios/nexiste_pas").status_code == 404


def test_lancement_invalide(client: TestClient):
    sid = _premier_scenario(client)
    assert client.post("/api/runs", json={"scenario": sid, "arch": "inconnue"}).status_code == 400
    assert client.post("/api/runs", json={"scenario": "nexiste_pas", "arch": "p2p"}).status_code == 404
    assert client.get("/api/runs/nexiste_pas/trace").status_code == 404
    assert client.post("/api/runs/nexiste_pas/terminer").status_code == 409


@pytest.mark.parametrize("arch", ["p2p", "orchestrateur", "glouton"])
def test_execution_auto(client: TestClient, arch: str):
    sid = _premier_scenario(client)
    r = client.post("/api/runs", json={"scenario": sid, "arch": arch, "llm": "faux", "imprevus": "auto"})
    assert r.status_code == 200, r.text
    run_id = r.json()["run_id"]
    fin = _attendre_fin(client, run_id)
    assert fin["arch"] == arch and fin["erreur"] is None
    assert fin["metriques"]["violations"] == 0 and fin["metriques"]["placees"] > 0

    evs = client.get(f"/api/runs/{run_id}/trace").json()
    kinds = [e["kind"] for e in evs]
    assert kinds[0] == "run_start" and kinds[-1] == "run_end"
    assert "planning" in kinds and "metriques" in kinds
    if arch != "glouton":
        assert "message" in kinds and "llm" in kinds
        assert {"de", "a", "type", "resume"} <= set(next(e for e in evs if e["kind"] == "message"))

    flux = _lire_flux(client, run_id)  # exécution terminée : le flux rejoue tout puis se ferme
    assert flux[-1]["kind"] == "fin_flux" and len(flux) == len(evs) + 1
    assert client.get(f"/api/runs/{run_id}/flux?depuis={len(evs)}").text.count("data:") == 1  # reprise après coupure


def test_imprevu_manuel(client: TestClient):
    sid = _premier_scenario(client)
    scn = client.get(f"/api/scenarios/{sid}").json()
    r = client.post("/api/runs", json={"scenario": sid, "arch": "p2p", "llm": "faux", "imprevus": "manuel"})
    run_id = r.json()["run_id"]
    # une seule exécution à la fois
    assert client.post("/api/runs", json={"scenario": sid, "arch": "glouton"}).status_code == 409
    prof, jour = scn["profs"][0]["id"], scn["jours"][0]
    r = client.post(f"/api/runs/{run_id}/imprevu", json={"type": "prof_malade", "prof": prof, "jour": jour})
    assert r.status_code == 200 and r.json()["evenement"]["prof"] == prof
    assert client.post(f"/api/runs/{run_id}/imprevu", json={"type": "inconnu"}).status_code == 400
    if scn["evenements"]:
        eid = scn["evenements"][0]["id"]
        assert client.post(f"/api/runs/{run_id}/imprevu", json={"evenement_id": eid}).status_code == 200
        assert client.post(f"/api/runs/{run_id}/imprevu", json={"evenement_id": eid}).status_code == 409
    assert client.post(f"/api/runs/{run_id}/terminer").status_code == 200
    fin = _attendre_fin(client, run_id)
    assert fin["erreur"] is None
    evs = client.get(f"/api/runs/{run_id}/trace").json()
    imprevus = [e["evenement"] for e in evs if e["kind"] == "imprevu"]
    assert imprevus and imprevus[0]["type"] == "prof_malade" and imprevus[0]["prof"] == prof


def test_campagne_vide(client: TestClient):
    d = client.get("/api/campagne").json()
    assert d["existe"] is False and d["figures"] == []
    assert client.get("/api/campagne/figures/x.png").status_code == 404
