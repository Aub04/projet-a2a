"""Exécution d'une architecture sur un scénario : démarrage des agents A2A, planification initiale, imprévus,
mesures et enregistrement (trace JSONL + résultat JSON). Utilisé par l'interface, la campagne et la ligne de commande.

    uv run python -m jurys_a2a.runner --scenario vitrine --arch p2p --llm faux
    uv run python -m jurys_a2a.runner --scenario vitrine --arch orchestrateur --llm reel
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from datetime import datetime
from pathlib import Path

from jurys_a2a.a2a_layer import HOTE, HttpTransport, MemoireTransport, Serveurs, application, carte
from jurys_a2a.agents import Ctx, OrchestrateurAgent, ProfAgent, SallesAgent
from jurys_a2a.bus import Bus
from jurys_a2a.config import MODELE
from jurys_a2a.domain.models import Evenement, Planning, Scenario, appliquer_evenement
from jurys_a2a.domain.reference import glouton, solveur
from jurys_a2a.domain.rules import attribuer_salles, metriques, problemes_affectation
from jurys_a2a.llm import FakeLLM, LLMConfig, OllamaLLM
from jurys_a2a.resumes import fabrique_resume

RACINE = Path(__file__).resolve().parents[2]
RUNS_DIR = RACINE / "runs"
DATA = RACINE / "data" / "scenarios"
ARCHS = ("p2p", "orchestrateur", "glouton", "solveur")


def catalogue() -> list[dict]:
    out = []
    for split in ("demo", "dev", "test"):
        for f in sorted((DATA / split).glob("*.json")):
            d = json.loads(f.read_text(encoding="utf-8"))
            out.append({"id": d["id"], "titre": d["titre"], "difficulte": d.get("difficulte"), "split": split,
                        "nb_profs": len(d["profs"]), "nb_soutenances": len(d["soutenances"])})
    return out


def charger_scenario(sid: str) -> Scenario:
    for split in ("demo", "dev", "test"):
        f = DATA / split / f"{sid}.json"
        if f.exists():
            return Scenario.model_validate_json(f.read_text(encoding="utf-8"))
    raise KeyError(f"scénario inconnu : {sid}")


class Controle:
    """Pilotage d'une exécution par l'interface : imprévus à injecter (None = terminer)."""

    def __init__(self):
        self.imprevus: asyncio.Queue = asyncio.Queue()


def nouvel_id(arch: str, scenario: str) -> str:
    return f"{datetime.now():%Y%m%d_%H%M%S}_{arch}_{scenario}"


def _planning_liste(p: Planning) -> list[dict]:
    return [a.model_dump() for _, a in sorted(p.affectations.items())]


async def _optimum(scn: Scenario) -> dict:
    plan, info = await asyncio.to_thread(solveur, scn, 15.0)
    m = metriques(scn, plan)
    return {"placees": m["placees"], "soutenances": m["soutenances"], "score_preferences": m["score_preferences"],
            "statut": info["statut"]}


def _delta(apres: dict, avant: dict) -> dict:
    return {k: round(apres[k] - avant[k], 3) for k in ("messages", "appels_llm", "tokens", "duree_llm_s", "duree_s")}


def _cible(ev: Evenement) -> str:
    return {"prof_malade": ev.prof, "salle_fermee": "salles"}.get(ev.type) or ev.soutenance.tuteur


async def demarrer_agents(ctx: Ctx, scn: Scenario, arch: str, transport: str, port_base: int,
                          serveurs: Serveurs) -> None:
    """Crée les agents de l'architecture, démarre leurs serveurs A2A (un port chacun) ou le transport en
    mémoire, et les annonce sur le bus. Commun aux exécutions complètes et à la démo « demande »."""
    bus = ctx.bus
    noms = {p.id: p.nom for p in scn.profs} | {"orchestrateur": "Orchestrateur", "salles": "Service des salles",
                                               "systeme": "Système"}
    resume = fabrique_resume(noms)
    agents: dict = {}
    if arch in ("p2p", "orchestrateur"):
        agents = {p.id: ProfAgent(p.id, ctx) for p in scn.profs}
        agents["salles"] = SallesAgent(ctx)
        if arch == "orchestrateur":
            agents["orchestrateur"] = OrchestrateurAgent(ctx)
        ids = (["orchestrateur"] if arch == "orchestrateur" else []) + ["salles"] + [p.id for p in scn.profs]
        if transport == "http":
            ports = {aid: port_base + i for i, aid in enumerate(ids)}
            urls = {aid: f"http://{HOTE}:{port}" for aid, port in ports.items()}
            apps = {}
            for aid, port in ports.items():
                desc = {"orchestrateur": "Responsable des soutenances : collecte, planifie, arbitre.",
                        "salles": "Service des salles : réservations et fermetures."}.get(aid, f"Agent de {noms[aid]}, enseignant(e).")
                comp = [("planifier_jurys", "Planification des jurys", "Négocie les jurys de soutenance (messages JSON).")]
                apps[port] = application(carte(noms[aid], desc, urls[aid], comp), agents[aid].recevoir)
            await serveurs.demarrer(apps)
            ctx.transport = HttpTransport(bus, resume, urls)
        else:
            urls = {aid: "memoire" for aid in ids}
            ctx.transport = MemoireTransport(bus, resume, {aid: a.recevoir for aid, a in agents.items()})
        bus.emit("agents", agents=[{"id": aid, "nom": noms[aid], "url": urls[aid],
                                    "role": aid if aid in ("orchestrateur", "salles") else "prof"} for aid in ids])
    else:
        bus.emit("agents", agents=[])


async def executer(scn: Scenario, arch: str, llm_mode: str = "faux", bus: Bus | None = None, controle: Controle | None = None,
                   imprevus: str = "auto", graine: int = 42, transport: str = "http", port_base: int = 9100,
                   modele: str = MODELE, llm_cfg: LLMConfig | None = None, ecrire: bool = True) -> dict:
    if arch not in ARCHS:
        raise ValueError(f"architecture inconnue {arch}")
    run_id = bus.run_id if bus else nouvel_id(arch, scn.id)
    bus = bus or Bus(run_id, RUNS_DIR / run_id if ecrire else None)
    cfg = llm_cfg or LLMConfig(modele=modele, graine=graine)
    llm = OllamaLLM(cfg) if llm_mode == "reel" else FakeLLM(cfg)
    ctx = Ctx(scn=scn, arch=arch, llm=llm, bus=bus)
    serveurs = Serveurs()
    resultat: dict = {"run_id": run_id, "arch": arch, "scenario": scn.id, "titre": scn.titre, "difficulte": scn.difficulte,
                      "llm": llm_mode, "modele": cfg.modele if llm_mode == "reel" else "faux", "graine": graine,
                      "transport": transport, "debut": datetime.now().isoformat(timespec="seconds"), "erreur": None}
    t0 = time.perf_counter()
    try:
        if llm_mode == "reel":
            resultat["ollama"] = await llm.verifier()
        bus.emit("run_start", run_id=run_id, arch=arch, mode=llm_mode, modele=resultat["modele"], graine=graine,
                 scenario=scn.model_dump())
        ctx.optimum = await _optimum(scn)
        resultat["optimum"] = dict(ctx.optimum)

        await demarrer_agents(ctx, scn, arch, transport, port_base, serveurs)

        # --- planification initiale ----------------------------------------------------------------------------
        bus.emit("phase", nom="planification initiale", detail=f"{len(scn.soutenances)} soutenances à organiser")
        ctx.mesurer()
        if arch == "p2p":
            await asyncio.gather(*(ctx.transport.envoyer("systeme", p.id, "demarrer", compte=False) for p in scn.profs))
            await ctx.attendre()
        elif arch == "orchestrateur":
            await ctx.transport.envoyer("systeme", "orchestrateur", "demarrer", compte=False)
            await ctx.attendre()
        else:
            plan = glouton(scn) if arch == "glouton" else (await asyncio.to_thread(solveur, scn, 15.0))[0]
            for a in plan.affectations.values():
                ctx.plan_ajout(a, arch, "calcul centralisé")
                await asyncio.sleep(0.03)
        m_init = ctx.mesures()
        resultat["initial"] = {**m_init, "valide": m_init["violations"] == 0, "planning": _planning_liste(ctx.planning),
                               "non_placees": sorted(ctx.non_placees)}
        bus.emit("phase", nom="planification initiale terminée",
                 detail=f"{m_init['placees']}/{m_init['soutenances']} soutenances placées, {m_init['violations']} violation(s)")

        # --- imprévus ------------------------------------------------------------------------------------------
        resultat["imprevus"] = []

        async def appliquer(ev: Evenement) -> None:
            avant = ctx.mesures()
            ctx.scn = appliquer_evenement(ctx.scn, ev)
            bus.emit("imprevu", evenement=ev.model_dump())
            bus.emit("phase", nom="imprévu", detail=ev.description)
            ctx.optimum = await _optimum(ctx.scn)
            if arch in ("p2p", "orchestrateur"):
                await ctx.transport.envoyer("systeme", _cible(ev), "imprevu", {"evenement": ev.model_dump()}, compte=False)
                await ctx.attendre()
            else:  # références : réparation centralisée en gardant les affectations encore valides
                garde = Planning()
                for sid, a in ctx.planning.affectations.items():
                    pb = problemes_affectation(ctx.scn, garde, a.model_copy(update={"salle": None}), verifier_salle=False)
                    if not pb:
                        garde.ajouter(a.model_copy())
                attribuer_salles(ctx.scn, garde)
                plan = glouton(ctx.scn, garde) if arch == "glouton" else (await asyncio.to_thread(solveur, ctx.scn, 15.0, garde))[0]
                for sid in list(ctx.planning.affectations):
                    if sid not in plan.affectations or plan.affectations[sid] != ctx.planning.affectations[sid]:
                        ctx.plan_retrait(sid, arch, "réparation")
                for sid, a in plan.affectations.items():
                    if sid not in ctx.planning.affectations:
                        ctx.plan_ajout(a, arch, "réparation")
            apres = ctx.mesures()
            resultat["imprevus"].append({"evenement": ev.model_dump(), **_delta(apres, avant),
                                         "placees": apres["placees"], "soutenances": apres["soutenances"],
                                         "violations": apres["violations"], "valide": apres["violations"] == 0,
                                         "score_preferences": apres["score_preferences"],
                                         "optimum_placees": ctx.optimum["placees"]})
            bus.emit("phase", nom="imprévu traité",
                     detail=f"{apres['placees']}/{apres['soutenances']} placées, {apres['violations']} violation(s), "
                            f"{apres['messages'] - avant['messages']} messages")

        if imprevus == "auto":
            for ev in scn.evenements:
                await appliquer(ev)
        elif imprevus == "manuel" and controle is not None:
            bus.emit("phase", nom="en attente", detail="déclenchez un imprévu ou terminez l'exécution")
            while True:
                ev = await controle.imprevus.get()
                if ev is None:
                    break
                await appliquer(ev)
                bus.emit("phase", nom="en attente", detail="déclenchez un autre imprévu ou terminez l'exécution")

        m_fin = ctx.mesures()
        resultat["final"] = {**m_fin, "valide": m_fin["violations"] == 0, "planning": _planning_liste(ctx.planning),
                             "non_placees": sorted(ctx.non_placees),
                             "detail_violations": metriques(ctx.scn, ctx.planning)["detail_violations"]}
        resultat["par_type"] = dict(bus.par_type)
        resultat["compteurs"] = dict(bus.counters)
    except Exception as e:  # noqa: BLE001
        resultat["erreur"] = f"{type(e).__name__}: {e}"
        bus.emit("phase", nom="erreur", detail=resultat["erreur"])
        raise
    finally:
        resultat["duree_s"] = round(time.perf_counter() - t0, 2)
        bus.emit("run_end", resultat={k: v for k, v in resultat.items() if k not in ("initial", "final")} |
                 {"final": {k: v for k, v in resultat.get("final", {}).items() if k != "planning"}})
        if ctx.transport:
            await ctx.transport.fermer()
        await serveurs.arreter()
        await llm.fermer()
        if bus.out_dir:
            (bus.out_dir / "resultat.json").write_text(json.dumps(resultat, ensure_ascii=False, indent=1, default=str),
                                                       encoding="utf-8")
        bus.close()
    return resultat


def main() -> None:
    ap = argparse.ArgumentParser(description="Exécute une architecture sur un scénario")
    ap.add_argument("--scenario", default="vitrine")
    ap.add_argument("--arch", choices=ARCHS, default="p2p")
    ap.add_argument("--llm", choices=["faux", "reel"], default="faux")
    ap.add_argument("--transport", choices=["http", "memoire"], default="http")
    ap.add_argument("--imprevus", choices=["auto", "aucun"], default="auto")
    ap.add_argument("--graine", type=int, default=42)
    ap.add_argument("--verbeux", action="store_true")
    args = ap.parse_args()
    scn = charger_scenario(args.scenario)
    bus = Bus(nouvel_id(args.arch, scn.id), None)
    bus.out_dir = RUNS_DIR / bus.run_id
    bus.out_dir.mkdir(parents=True, exist_ok=True)
    bus._file = (bus.out_dir / "trace.jsonl").open("w", encoding="utf-8")

    if args.verbeux:
        q = bus.subscribe()

        async def afficher():
            while (ev := await q.get()) is not None:
                if ev["kind"] == "message" and ev.get("compte", True):
                    print(f"[{ev['t']:7.1f}s] {ev['resume']}")
                elif ev["kind"] in ("phase", "imprevu"):
                    print(f"[{ev['t']:7.1f}s] === {ev.get('nom', 'imprévu')} : {ev.get('detail', '')}")
    else:
        afficher = None

    async def go():
        tache = asyncio.create_task(afficher()) if afficher else None
        r = await executer(scn, args.arch, args.llm, bus=bus, imprevus=args.imprevus, graine=args.graine,
                           transport=args.transport)
        if tache:
            await tache
        return r

    r = asyncio.run(go())
    i, f = r["initial"], r["final"]
    print(f"\n{r['arch']} sur {r['scenario']} ({r['llm']}) : {r['duree_s']} s")
    print(f"  initial : {i['placees']}/{i['soutenances']} placées (optimum {r['optimum']['placees']}), "
          f"{i['violations']} violation(s), préférences {i['score_preferences']}, {i['messages']} messages, "
          f"{i['appels_llm']} appels LLM")
    for ev in r["imprevus"]:
        print(f"  imprévu {ev['evenement']['type']} : {ev['placees']}/{ev['soutenances']} placées "
              f"(optimum {ev['optimum_placees']}), {ev['violations']} violation(s), {ev['messages']} messages")
    print(f"  final : {f['placees']}/{f['soutenances']}, valide={f['valide']}  -> {bus.out_dir}")


if __name__ == "__main__":
    main()
