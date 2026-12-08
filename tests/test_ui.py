"""Tests de la démonstration web « Organiser une soutenance » : page, lecture de la demande, lancement des deux
architectures et suivi en direct (Server-Sent Events).

Faux LLM et transport en mémoire : ni modèle ni ports HTTP pour les agents. Les traces vont dans un dossier temporaire.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from jurys_a2a.ui.server import create_app


@pytest.fixture
def client(tmp_path: Path):
    with TestClient(create_app(runs_dir=tmp_path / "runs", transport="memoire")) as c:
        yield c


def _lire_flux(c: TestClient, run_id: str) -> list[dict]:
    evs = []
    with c.stream("GET", f"/api/demande/{run_id}/flux") as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        for line in r.iter_lines():
            if line.startswith("data: "):
                ev = json.loads(line[6:])
                evs.append(ev)
                if ev["kind"] == "fin_flux":
                    break
    return evs


def test_page(client: TestClient):
    r = client.get("/")
    assert r.status_code == 200 and "Organiser une soutenance" in r.text and "/labo" not in r.text
    assert 'id="ouvrir-comment"' in r.text and 'class="fenetre" id="comment" hidden' in r.text  # « Comment ça marche » : fenêtre à part
    for f in ("demo.js", "demo.css", "reseau.js"):
        assert client.get(f"/static/{f}").status_code == 200
    assert client.get("/labo").status_code == 404  # l'ancienne interface n'existe plus


def test_contexte_et_lecture(client: TestClient):
    ctx = client.get("/api/demande/contexte").json()
    assert len(ctx["profs"]) == 8 and ctx["nb_soutenances"] == 9 and ctx["salles"]
    d = client.post("/api/demande/interpreter", json={"texte": "Inès Dubois, cybersécurité, mardi", "llm": "faux"}).json()
    assert d["etudiant"] == "Inès Dubois" and d["domaine"] == "cyber" and d["jour"] == "mar"
    assert d["tuteur"] in {p["id"] for p in ctx["profs"]}
    assert client.post("/api/demande/interpreter", json={"texte": "  "}).status_code == 400


def test_demandes_invalides(client: TestClient):
    d = {"etudiant": "Inès Dubois", "domaine": "cyber", "jour": "mar"}
    assert client.post("/api/demande/lancer", json={"demande": d, "archs": ["glouton"], "llm": "faux"}).status_code == 400
    assert client.get("/api/demande/nexiste_pas/flux").status_code == 404


def test_lancer_et_suivre(client: TestClient):
    d = client.post("/api/demande/interpreter", json={"texte": "Inès Dubois, cybersécurité, mardi", "llm": "faux"}).json()
    r = client.post("/api/demande/lancer", json={"demande": d, "archs": ["p2p", "orchestrateur"], "llm": "faux"})
    assert r.status_code == 200, r.text
    runs = r.json()["runs"]
    assert [x["arch"] for x in runs] == ["p2p", "orchestrateur"]
    for x in runs:
        evs = _lire_flux(client, x["run_id"])
        kinds = [e["kind"] for e in evs]
        assert kinds[0] == "run_start" and kinds[-1] == "fin_flux" and "message" in kinds
        res = next(e for e in evs if e["kind"] == "demande_resultat")
        assert res["placee"] and res["violations"] == 0 and res["slot"].startswith("mar")
        # reprise après coupure : on ne renvoie que ce qui manque
        reprise = client.get(f"/api/demande/{x['run_id']}/flux?depuis={len(evs) - 1}").text
        assert reprise.count("data:") == 1


def test_arreter(client: TestClient):
    """Le bouton « Arrêter » : la démonstration s'interrompt, son flux se termine, et on peut en relancer une."""
    assert client.post("/api/demande/arreter").json() == {"arretees": 0}  # rien en cours : sans effet
    d = client.post("/api/demande/interpreter", json={"texte": "Yanis Morel, cybersécurité, lundi", "llm": "faux"}).json()
    r = client.post("/api/demande/lancer", json={"demande": d, "archs": ["p2p", "orchestrateur"], "llm": "faux"})
    assert r.status_code == 200, r.text
    assert client.post("/api/demande/arreter").status_code == 200
    for x in r.json()["runs"]:
        assert _lire_flux(client, x["run_id"])[-1]["kind"] == "fin_flux"
    assert client.post("/api/demande/lancer", json={"demande": d, "archs": ["p2p"], "llm": "faux"}).status_code == 200
