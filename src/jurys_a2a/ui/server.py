"""Serveur de l'interface « Labo » : lancer une exécution, la suivre en direct (Server-Sent Events), injecter des
imprévus, rejouer et comparer des exécutions passées, suivre la campagne de mesures.

    .venv/Scripts/python -m jurys_a2a.ui.server            # http://127.0.0.1:8000
    .venv/Scripts/python -m jurys_a2a.ui.server --ouvrir   # ouvre aussi le navigateur

Le serveur utilise le vrai moteur (`jurys_a2a.runner`) s'il est importable, sinon une simulation (`ui/mock.py`)
pour que l'interface reste utilisable pendant le développement. Une seule exécution à la fois (un seul GPU).
"""

from __future__ import annotations

import argparse
import asyncio
import importlib
import inspect
import json
import os
import time
import traceback
import webbrowser
from pathlib import Path
from typing import Any

import httpx
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from jurys_a2a.bus import Bus
from jurys_a2a.domain.models import DOMAINES_LABEL, EXPERT_MIN, JOURS_LABEL, Evenement

PORT_AGENTS_UI = 9200  # agents A2A lancés par l'interface (ligne de commande : 9100, campagne : 9300)

ROOT = Path(__file__).resolve().parents[3]
STATIC = Path(__file__).parent / "static"
REPLAYS_DIR = ROOT / "demo" / "replays"  # exécutions réelles gardées dans le dépôt pour la démo (plan B)
OLLAMA = os.environ.get("OLLAMA_HOST_UI", "http://localhost:11434")
ARCHS = ("p2p", "orchestrateur", "glouton", "solveur")


class Moteur:
    """Choisit le vrai runner s'il est disponible, sinon la simulation. Le vrai runner est retenté à chaque appel
    tant qu'il n'a pas pu être importé (il peut être écrit pendant que le serveur tourne)."""

    def __init__(self, force: Any | None = None):
        self.force = force
        self._runner = None
        self.erreur: str | None = None

    def get(self):
        if self.force is not None:
            return self.force
        if self._runner is None and os.environ.get("JURYS_UI_MOCK") != "1":
            try:
                self._runner = importlib.import_module("jurys_a2a.runner")
                self.erreur = None
            except Exception as e:  # noqa: BLE001
                self.erreur = f"{type(e).__name__}: {e}"[:300]
        if self._runner is not None:
            return self._runner
        return importlib.import_module("jurys_a2a.ui.mock")

    def nom(self) -> str:
        m = self.get()
        return "simulation" if getattr(m, "SIMULATION", False) else "moteur réel"


class Etat:
    def __init__(self, moteur: Moteur, runs_dir: Path | None, results_dir: Path):
        self.moteur = moteur
        self._runs_dir = runs_dir
        self.results_dir = results_dir
        self.courant: dict[str, Any] | None = None
        self.historique: dict[str, dict[str, Any]] = {}  # exécutions lancées depuis ce serveur (gardées en mémoire)
        self.demandes: dict[str, dict[str, Any]] = {}  # démo « demande de soutenance » (une ou deux architectures)

    @property
    def runs_dir(self) -> Path:
        d = self._runs_dir or Path(getattr(self.moteur.get(), "RUNS_DIR", ROOT / "runs"))
        d.mkdir(parents=True, exist_ok=True)
        return d

    def dossier_run(self, run_id: str) -> Path:
        """Dossier d'une exécution : runs/ (local) puis demo/replays/ (exécutions de secours versionnées)."""
        for base in (self.runs_dir, REPLAYS_DIR):
            if (base / run_id / "trace.jsonl").exists():
                return base / run_id
        return self.runs_dir / run_id

    def dossiers_runs(self) -> list[Path]:
        vus, out = set(), []
        for base in (self.runs_dir, REPLAYS_DIR):
            if base.is_dir():
                for d in base.iterdir():
                    if d.is_dir() and d.name not in vus:
                        vus.add(d.name)
                        out.append(d)
        return sorted(out, key=lambda d: d.name, reverse=True)

    def en_cours(self) -> bool:
        return bool(self.courant and not self.courant["tache"].done())

    def run(self, run_id: str) -> dict[str, Any] | None:
        if self.courant and self.courant["run_id"] == run_id:
            return self.courant
        return self.historique.get(run_id) or self.demandes.get(run_id)

    def demande_en_cours(self) -> bool:
        return any(not r["tache"].done() for r in self.demandes.values())


def _json(data: Any, status: int = 200) -> JSONResponse:
    return JSONResponse(json.loads(json.dumps(data, ensure_ascii=False, default=str)), status_code=status)


def _erreur(msg: str, status: int) -> JSONResponse:
    return JSONResponse({"erreur": msg}, status_code=status)


def _lire_trace(path: Path) -> list[dict]:
    out = []
    if not path.exists():
        return out
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
    return out


def _resume_run(run_dir: Path) -> dict | None:
    trace = run_dir / "trace.jsonl"
    res_f = run_dir / "resultat.json"
    if not trace.exists() and not res_f.exists():
        return None
    res: dict = {}
    if res_f.exists():
        try:
            res = json.loads(res_f.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            res = {}
    arch, mode, simulation = res.get("arch"), res.get("llm") or res.get("mode"), res.get("simulation", False)
    scn_id, scn_titre = None, res.get("titre")
    scn = res.get("scenario")
    if isinstance(scn, dict):
        scn_id, scn_titre = scn.get("id"), scn.get("titre")
    elif isinstance(scn, str):
        scn_id = scn
    if (arch is None or scn_id is None) and trace.exists():
        with trace.open(encoding="utf-8") as f:
            for _ in range(5):
                line = f.readline()
                if not line:
                    break
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if ev.get("kind") == "run_start":
                    arch = arch or ev.get("arch")
                    mode = mode or ev.get("mode")
                    simulation = simulation or ev.get("simulation", False)
                    s = ev.get("scenario") or {}
                    scn_id = scn_id or s.get("id")
                    scn_titre = scn_titre or s.get("titre")
                    break
    met = next((res[k] for k in ("final", "metriques") if isinstance(res.get(k), dict)), {})
    met = {k: v for k, v in met.items() if not isinstance(v, (dict, list))}
    return {"run_id": run_dir.name, "arch": arch, "mode": mode, "scenario_id": scn_id, "scenario_titre": scn_titre,
            "simulation": simulation, "termine": res_f.exists(), "en_cours": False, "erreur": res.get("erreur"),
            "metriques": met, "date": time.strftime("%d/%m %H:%M", time.localtime(run_dir.stat().st_mtime))}


async def _executer(etat: Etat, run: dict[str, Any]) -> None:
    bus: Bus = run["bus"]
    moteur = run["moteur"]
    try:
        extra = {"port_base": PORT_AGENTS_UI} if "port_base" in inspect.signature(moteur.executer).parameters else {}
        res = await moteur.executer(run["scenario"], run["arch"], run["llm"], bus, controle=run["controle"],
                                    imprevus=run["imprevus"], graine=run["graine"], **extra)
        run["resultat"] = res
    except asyncio.CancelledError:
        run["erreur"] = "exécution arrêtée depuis l'interface"
        if not bus.closed:
            bus.emit("phase", nom="Arrêtée", detail=run["erreur"])
    except Exception as e:  # noqa: BLE001 (le moteur a déjà émis sa phase « erreur » et fermé le journal)
        run["erreur"] = f"{type(e).__name__}: {e}"
        run["trace_erreur"] = traceback.format_exc()[-3000:]
        if not bus.closed:
            bus.emit("phase", nom="Erreur", detail=run["erreur"])
            bus.emit("erreur", message=run["erreur"], trace=run["trace_erreur"])
    finally:
        out = bus.out_dir
        if out and not (out / "resultat.json").exists():
            data = {"run_id": run["run_id"], "arch": run["arch"], "llm": run["llm"], "scenario": run["scenario"].id,
                    "titre": run["scenario"].titre, "erreur": run.get("erreur"), "trace_erreur": run.get("trace_erreur")}
            try:
                (out / "resultat.json").write_text(json.dumps(data, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
            except OSError:
                pass
        if not bus.closed:
            bus.close()
        etat.historique[run["run_id"]] = run


async def _demander(run: dict[str, Any]) -> None:
    """Tâche d'une démo « demande » (une architecture). Les erreurs sont notées sur le bus, sans planter le serveur."""
    from jurys_a2a import demande as dm

    bus: Bus = run["bus"]
    try:
        run["resultat"] = await dm.demander(run["scenario"], run["arch"], run["demande"], run["llm"], bus)
    except Exception as e:  # noqa: BLE001
        run["erreur"] = f"{type(e).__name__}: {e}"
        if not bus.closed:
            bus.emit("phase", nom="erreur", detail=run["erreur"])
            bus.close()


def create_app(moteur: Any | None = None, runs_dir: Path | None = None, results_dir: Path | None = None) -> Starlette:
    etat = Etat(Moteur(force=moteur), runs_dir, results_dir or ROOT / "results")

    async def index(request: Request) -> Response:
        return FileResponse(STATIC / "demo.html", headers={"Cache-Control": "no-cache"})

    async def labo(request: Request) -> Response:
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    # --- démo « demande de soutenance » ----------------------------------------------------------------------------

    def _scn_demo():
        from jurys_a2a import demande as dm
        from jurys_a2a.runner import charger_scenario

        return dm.scenario_demo(charger_scenario("vitrine"))

    async def demande_contexte(request: Request) -> Response:
        scn = _scn_demo()
        return _json({
            "titre": scn.titre, "jours": {j: JOURS_LABEL[j] for j in scn.jours}, "heures": scn.heures,
            "salles": [x.nom for x in scn.salles], "nb_soutenances": len(scn.soutenances),
            "domaines": DOMAINES_LABEL,
            "profs": [{"id": p.id, "nom": p.nom, "expertises": [DOMAINES_LABEL[d] for d, n in
                                                                 sorted(p.expertises.items(), key=lambda x: -x[1]) if n >= EXPERT_MIN],
                       "max_jurys": p.max_jurys, "preferences": p.preferences.textes()} for p in scn.profs],
            "semaine": [{"id": x.id, "etudiant": x.etudiant, "domaine": DOMAINES_LABEL[x.domaine]} for x in scn.soutenances]})

    async def demande_interpreter(request: Request) -> Response:
        from jurys_a2a import demande as dm

        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            body = {}
        texte = str(body.get("texte", "")).strip()
        if not texte:
            return _erreur("écrivez une demande, par exemple : Inès Dubois, cybersécurité, mardi", 400)
        llm = "faux" if body.get("llm") == "faux" else "reel"
        return _json(await dm.interpreter(_scn_demo(), texte, llm, ollama=OLLAMA))

    async def demande_lancer(request: Request) -> Response:
        from jurys_a2a import demande as dm

        if etat.demande_en_cours() or etat.en_cours():
            return _erreur("une démonstration est déjà en cours : attendez qu'elle se termine", 409)
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            body = {}
        archs = [a for a in body.get("archs", ["p2p", "orchestrateur"]) if a in ("p2p", "orchestrateur")]
        if not archs:
            return _erreur("choisissez pair-à-pair, orchestrateur ou les deux", 400)
        scn = _scn_demo()
        d = body.get("demande") or {}
        demande = dm._completer(scn, d, str(d.get("texte", "")))  # revalide les valeurs envoyées par la page
        llm = "faux" if body.get("llm") == "faux" else "reel"
        out = []
        horo = time.strftime("%Y%m%d_%H%M%S")
        for arch in archs:
            run_id = f"{horo}_{arch}_demande"
            bus = Bus(run_id, etat.runs_dir / run_id)
            run = {"run_id": run_id, "arch": arch, "llm": llm, "scenario": scn, "demande": demande, "bus": bus,
                   "resultat": None, "erreur": None, "debut": time.time()}
            etat.demandes[run_id] = run
            run["tache"] = asyncio.create_task(_demander(run))
            out.append({"arch": arch, "run_id": run_id})
        return _json({"runs": out, "demande": demande})

    async def meta(request: Request) -> Response:
        return _json({"domaines": DOMAINES_LABEL, "jours": JOURS_LABEL, "expert_min": EXPERT_MIN, "archs": ARCHS})

    async def sante(request: Request) -> Response:
        out: dict[str, Any] = {"ollama": False, "version": None, "modeles_charges": [], "moteur": etat.moteur.nom(),
                               "erreur_moteur": etat.moteur.erreur, "run_en_cours": etat.courant["run_id"] if etat.en_cours() else None}
        try:
            async with httpx.AsyncClient(base_url=OLLAMA, timeout=1.5) as http:
                v = await http.get("/api/version")
                out["version"] = v.json().get("version")
                out["ollama"] = True
                ps = await http.get("/api/ps")
                for m in ps.json().get("models", []):
                    size = m.get("size") or 1
                    out["modeles_charges"].append({"nom": m.get("name"), "gpu_pct": round(100 * (m.get("size_vram") or 0) / size)})
        except Exception:  # noqa: BLE001 (Ollama arrêté : on le dit, sans planter)
            pass
        return _json(out)

    async def scenarios(request: Request) -> Response:
        try:
            return _json(etat.moteur.get().catalogue())
        except Exception as e:  # noqa: BLE001
            return _erreur(f"catalogue indisponible : {e}", 500)

    async def scenario(request: Request) -> Response:
        try:
            scn = etat.moteur.get().charger_scenario(request.path_params["sid"])
        except Exception:  # noqa: BLE001
            return _erreur("scénario inconnu", 404)
        return _json(scn.model_dump())

    async def lancer(request: Request) -> Response:
        if etat.en_cours():
            return _erreur(f"une exécution est déjà en cours ({etat.courant['run_id']}) : attendez la fin ou terminez-la", 409)
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            body = {}
        arch = body.get("arch", "p2p")
        llm = body.get("llm", "faux")
        imprevus = body.get("imprevus", "manuel")
        if arch not in ARCHS or llm not in ("reel", "faux") or imprevus not in ("manuel", "auto", "aucun"):
            return _erreur("paramètres invalides", 400)
        moteur = etat.moteur.get()
        try:
            scn = moteur.charger_scenario(body.get("scenario", ""))
        except Exception:  # noqa: BLE001
            return _erreur("scénario inconnu", 404)
        run_id = f"{time.strftime('%Y%m%d_%H%M%S')}_{arch}_{scn.id}"
        bus = Bus(run_id, etat.runs_dir / run_id)
        run = {"run_id": run_id, "arch": arch, "llm": llm, "imprevus": imprevus, "scenario": scn, "bus": bus,
               "controle": moteur.Controle(), "moteur": moteur, "graine": int(body.get("graine", 42)),
               "injectes": [], "debut": time.time(), "resultat": None, "erreur": None}
        etat.courant = run
        run["tache"] = asyncio.create_task(_executer(etat, run))
        return _json({"run_id": run_id, "moteur": etat.moteur.nom()})

    async def runs(request: Request) -> Response:
        out = []
        cur_id = etat.courant["run_id"] if etat.en_cours() else None
        for d in etat.dossiers_runs():
            r = _resume_run(d)
            if r is None:
                continue
            if d.name == cur_id:
                r["en_cours"], r["termine"] = True, False
            out.append(r)
        return _json(out)

    def _evenements(run_id: str) -> list[dict] | None:
        run = etat.run(run_id)
        if run is not None:
            return list(run["bus"].events)
        path = etat.dossier_run(run_id) / "trace.jsonl"
        if not path.exists():
            return None
        return _lire_trace(path)

    async def trace(request: Request) -> Response:
        evs = _evenements(request.path_params["rid"])
        if evs is None:
            return _erreur("exécution inconnue", 404)
        return _json(evs)

    async def flux(request: Request) -> Response:
        rid = request.path_params["rid"]
        try:
            depuis = max(0, int(request.query_params.get("depuis", "0")))
        except ValueError:
            depuis = 0
        run = etat.run(rid)
        if run is None and not (etat.dossier_run(rid) / "trace.jsonl").exists():
            return _erreur("exécution inconnue", 404)

        def sse(ev: dict) -> str:
            return f"data: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n"

        async def gen():
            if run is not None and not run["bus"].closed:
                bus: Bus = run["bus"]
                q = bus.subscribe()
                if bus.closed:
                    q.put_nowait(None)
                i = 0
                try:
                    while True:
                        try:
                            ev = await asyncio.wait_for(q.get(), timeout=15)
                        except asyncio.TimeoutError:
                            yield ": ping\n\n"
                            continue
                        if ev is None:
                            break
                        i += 1
                        if i <= depuis:
                            continue
                        yield sse(ev)
                finally:
                    bus.unsubscribe(q)
            else:
                evs = list(run["bus"].events) if run is not None else _lire_trace(etat.dossier_run(rid) / "trace.jsonl")
                for ev in evs[depuis:]:
                    yield sse(ev)
            yield sse({"kind": "fin_flux"})

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    def _courant_actif(rid: str) -> dict | Response:
        run = etat.courant
        if not run or run["run_id"] != rid or run["tache"].done():
            return _erreur("cette exécution n'est pas en cours", 409)
        return run

    async def imprevu(request: Request) -> Response:
        run = _courant_actif(request.path_params["rid"])
        if isinstance(run, Response):
            return run
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            body = {}
        scn = run["scenario"]
        if body.get("evenement_id"):
            ev = next((e for e in scn.evenements if e.id == body["evenement_id"]), None)
            if ev is None:
                return _erreur("imprévu inconnu pour ce scénario", 404)
            if ev.id in run["injectes"]:
                return _erreur("cet imprévu a déjà été déclenché", 409)
            ev = ev.model_copy(deep=True)
        else:
            type_ = body.get("type")
            n = len(run["injectes"]) + 1
            try:
                if type_ == "prof_malade":
                    p = scn.prof(body["prof"])
                    jour = body["jour"]
                    desc = f"{p.nom} est malade {JOURS_LABEL.get(jour, jour)} : ses jurys de la journée sont à remplacer"
                    ev = Evenement(id=f"libre{n}", type="prof_malade", prof=p.id, jour=jour, description=desc)
                elif type_ == "salle_fermee":
                    salle = next(s for s in scn.salles if s.id == body["salle"])
                    jour = body["jour"]
                    ev = Evenement(id=f"libre{n}", type="salle_fermee", salle=salle.id, jour=jour,
                                   description=f"La salle {salle.nom} est fermée {JOURS_LABEL.get(jour, jour)}")
                else:
                    return _erreur("type d'imprévu non pris en charge (prof_malade ou salle_fermee)", 400)
            except (KeyError, StopIteration):
                return _erreur("paramètres d'imprévu invalides", 400)
        run["injectes"].append(ev.id)
        run["controle"].imprevus.put_nowait(ev)
        return _json({"ok": True, "evenement": ev.model_dump()})

    async def terminer(request: Request) -> Response:
        run = _courant_actif(request.path_params["rid"])
        if isinstance(run, Response):
            return run
        run["controle"].imprevus.put_nowait(None)
        return _json({"ok": True})

    async def arreter(request: Request) -> Response:
        run = _courant_actif(request.path_params["rid"])
        if isinstance(run, Response):
            return run
        run["tache"].cancel()
        return _json({"ok": True})

    async def campagne(request: Request) -> Response:
        d = etat.results_dir / "campagne"
        out: dict[str, Any] = {"existe": d.exists(), "etat": None, "resume": None, "figures": []}
        for nom in ("etat", "resume"):
            f = d / f"{nom}.json"
            if f.exists():
                try:
                    out[nom] = json.loads(f.read_text(encoding="utf-8"))
                except (json.JSONDecodeError, OSError):
                    out[nom] = None
        fig = d / "figures"
        if fig.exists():
            out["figures"] = sorted(p.name for p in fig.glob("*.png"))
        md = d / "resume.md"
        if md.exists():
            out["resume_md"] = md.read_text(encoding="utf-8")
        return _json(out)

    async def figure(request: Request) -> Response:
        nom = Path(request.path_params["nom"]).name
        f = etat.results_dir / "campagne" / "figures" / nom
        if not f.exists() or f.suffix.lower() != ".png":
            return _erreur("figure inconnue", 404)
        return FileResponse(f)

    routes = [
        Route("/", index),
        Route("/labo", labo),
        Route("/api/demande/contexte", demande_contexte),
        Route("/api/demande/interpreter", demande_interpreter, methods=["POST"]),
        Route("/api/demande/lancer", demande_lancer, methods=["POST"]),
        Route("/api/meta", meta),
        Route("/api/sante", sante),
        Route("/api/scenarios", scenarios),
        Route("/api/scenarios/{sid}", scenario),
        Route("/api/runs", runs, methods=["GET"]),
        Route("/api/runs", lancer, methods=["POST"]),
        Route("/api/runs/{rid}/trace", trace),
        Route("/api/runs/{rid}/flux", flux),
        Route("/api/runs/{rid}/imprevu", imprevu, methods=["POST"]),
        Route("/api/runs/{rid}/terminer", terminer, methods=["POST"]),
        Route("/api/runs/{rid}/arreter", arreter, methods=["POST"]),
        Route("/api/campagne", campagne),
        Route("/api/campagne/figures/{nom}", figure),
        Mount("/static", app=StaticFiles(directory=STATIC), name="static"),
    ]
    app = Starlette(routes=routes)
    app.state.etat = etat
    return app


def main() -> None:
    import uvicorn

    ap = argparse.ArgumentParser(description="Interface Labo des jurys A2A")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--hote", default="127.0.0.1")
    ap.add_argument("--ouvrir", action="store_true", help="ouvre le navigateur")
    args = ap.parse_args()
    url = f"http://{args.hote}:{args.port}"
    print(f"Labo des jurys A2A : {url}  (Ctrl+C pour arrêter)")
    if args.ouvrir:
        import threading

        threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    uvicorn.run(create_app(), host=args.hote, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
