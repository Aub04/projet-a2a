"""Tests des deux architectures de bout en bout avec le faux LLM (aucune dépendance à Ollama)."""

import json

import pytest

from jurys_a2a.bus import Bus
from jurys_a2a.domain.vitrine import vitrine
from jurys_a2a.llm import FakeLLM, LLMConfig
from jurys_a2a.runner import executer

RAPIDE = LLMConfig(delai_faux=(0.0, 0.0))


async def _run(arch, transport="memoire", scn=None, port=9600):
    bus = Bus(f"test_{arch}", None)
    r = await executer(scn or vitrine(), arch, "faux", bus=bus, imprevus="auto", transport=transport,
                       llm_cfg=RAPIDE, ecrire=False, port_base=port)
    return r, bus


@pytest.mark.parametrize("arch", ["p2p", "orchestrateur", "glouton", "solveur"])
async def test_architecture_valide_a_chaque_etape(arch):
    r, bus = await _run(arch)
    assert r["erreur"] is None
    assert r["initial"]["violations"] == 0
    assert all(ev["violations"] == 0 for ev in r["imprevus"])
    assert r["final"]["valide"]
    assert len(r["imprevus"]) == 3
    assert r["initial"]["placees"] >= 10
    kinds = {e["kind"] for e in bus.events}
    assert {"run_start", "agents", "metriques", "run_end", "imprevu"} <= kinds


async def test_p2p_suit_le_contract_net():
    r, bus = await _run("p2p")
    types = {e["type"] for e in bus.events if e["kind"] == "message"}
    assert {"appel_candidatures", "candidature", "attribution", "acceptation", "reservation_salle"} <= types
    assert "proposition" not in types  # pas d'orchestrateur en pair-à-pair
    assert r["initial"]["appels_llm"] > 0


async def test_orchestrateur_collecte_planifie_concerte():
    r, bus = await _run("orchestrateur")
    types = [e["type"] for e in bus.events if e["kind"] == "message"]
    assert {"demande_infos", "infos", "proposition", "avis", "planning_final", "reservation_lot"} <= set(types)
    assert "appel_candidatures" not in types
    decisions = {e["decision"] for e in bus.events if e["kind"] == "llm"}
    assert "planifier" in decisions and "revue_planning" in decisions


async def test_memes_agents_memes_prompts():
    """Équité : les décisions des agents enseignants utilisent le même prompt système dans les deux architectures."""
    _, b1 = await _run("p2p")
    _, b2 = await _run("orchestrateur")
    sys1 = {e["agent"]: e["systeme"] for e in b1.events if e["kind"] == "llm" and e["agent"] not in ("orchestrateur",)}
    sys2 = {e["agent"]: e["systeme"] for e in b2.events if e["kind"] == "llm" and e["agent"] not in ("orchestrateur",)}
    for agent in set(sys1) & set(sys2):
        assert sys1[agent] == sys2[agent]


async def test_transport_http_a2a_reel():
    scn = vitrine()
    scn.evenements = scn.evenements[:1]
    r, bus = await _run("p2p", transport="http", scn=scn, port=9650)
    assert r["final"]["valide"]
    agents = next(e for e in bus.events if e["kind"] == "agents")["agents"]
    assert all(a["url"].startswith("http://127.0.0.1:") for a in agents)


async def test_relances_et_repli_du_llm():
    class Script(FakeLLM):
        def __init__(self, reponses):
            super().__init__(RAPIDE)
            self.reponses = list(reponses)

        async def _appel(self, *a, **k):
            return {"contenu": self.reponses.pop(0), "reflexion": "", "tokens_entree": 1, "tokens_sortie": 1}

    bus = Bus("t", None)
    schema = {"type": "object"}
    ok = Script(["pas du json", json.dumps({"x": 1})])
    rep, repli = await ok.decider(bus, "a", "candidature", "s", "q", schema, {"x": 0})
    assert rep == {"x": 1} and not repli
    ko = Script(["non", "non", "non"])
    rep, repli = await ko.decider(bus, "a", "candidature", "s", "q", schema, {"x": 0})
    assert rep == {"x": 0} and repli
    assert bus.counters["replis"] == 1
