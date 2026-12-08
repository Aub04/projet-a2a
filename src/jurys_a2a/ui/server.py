"""Serveur de la démonstration « Organiser une soutenance ».

    .venv/Scripts/python -m jurys_a2a.ui.server            # http://127.0.0.1:8000
    .venv/Scripts/python -m jurys_a2a.ui.server --ouvrir   # ouvre aussi le navigateur
    .venv/Scripts/python -m jurys_a2a.ui.server --scenario vitrine --port 8001   # l'ancien scénario, sans notes

Scénario par défaut : « confidentiel » (notes privées que seul l'agent de chaque enseignant connaît, voir
domain/confidentiel.py). Le scénario « vitrine » reste disponible pour comparer. Le modèle vient de config.toml.

On tape une demande (étudiant, sujet, jour) ; le serveur la comprend (`demande.interpreter`), puis lance le
pair-à-pair, l'orchestrateur ou les deux (`demande.demander`). La page suit chaque architecture en direct par
Server-Sent Events. Une seule démonstration à la fois : il n'y a qu'un GPU pour le modèle. Le bouton « Arrêter »
de la page annule la négociation en cours (`/api/demande/arreter`) : les agents s'arrêtent et le modèle est libéré.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time
import webbrowser
from pathlib import Path
from typing import Any

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from jurys_a2a import demande as dm
from jurys_a2a.bus import Bus
from jurys_a2a.config import MODELE, OLLAMA
from jurys_a2a.domain.models import DOMAINES_LABEL, EXPERT_MIN, JOURS_LABEL
from jurys_a2a.runner import RUNS_DIR, charger_scenario

STATIC = Path(__file__).parent / "static"
ARCHS = ("p2p", "orchestrateur")
SCENARIO_DEFAUT = "confidentiel"
EXEMPLES = {  # demandes proposées sous le champ de saisie, propres à chaque scénario
    "confidentiel": ["Inès Dubois, cybersécurité, mardi", "Yanis Morel, cybersécurité, lundi", "Léo Fournier, IA, mardi"],
    "vitrine": ["Inès Dubois, cybersécurité, mardi", "Léo Fournier, IA, lundi", "Yanis Morel, cybersécurité, lundi",
                # pair-à-pair avec l'option « échanges entre collègues » : un expert à son maximum se fait remplacer
                # et une note privée de M. Leroy (part à 16 h le lundi), que le solveur ne voit pas
                {"texte": "Yanis Morel, cybersécurité, lundi", "relais": True, "note_privee": True,
                 "libelle": "Yanis Morel, cybersécurité, lundi + échanges entre collègues"}],
}


def _json(data: Any, status: int = 200) -> JSONResponse:
    return JSONResponse(json.loads(json.dumps(data, ensure_ascii=False, default=str)), status_code=status)


def _erreur(msg: str, status: int) -> JSONResponse:
    return JSONResponse({"erreur": msg}, status_code=status)


async def _demander(run: dict[str, Any], transport: str) -> None:
    """Une architecture d'une démonstration. Les erreurs sont notées sur le bus, sans planter le serveur."""
    bus: Bus = run["bus"]
    try:
        run["resultat"] = await dm.demander(run["scenario"], run["arch"], run["demande"], run["llm"], bus,
                                            transport=transport, relais=run.get("relais", False))
    except Exception as e:  # noqa: BLE001
        run["erreur"] = f"{type(e).__name__}: {e}"
        if not bus.closed:
            bus.emit("phase", nom="erreur", detail=run["erreur"])
            bus.close()


def create_app(runs_dir: Path | None = None, transport: str = "http", scenario_id: str = SCENARIO_DEFAUT) -> Starlette:
    """`transport="memoire"` fait parler les agents sans ouvrir de ports (tests)."""
    runs_dir = runs_dir or RUNS_DIR
    demandes: dict[str, dict[str, Any]] = {}  # run_id -> une architecture d'une démonstration

    def en_cours() -> bool:
        return any(not r["tache"].done() for r in demandes.values())

    def scenario():
        return dm.scenario_demo(charger_scenario(scenario_id))

    async def corps(request: Request) -> dict:
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001
            return {}
        return body if isinstance(body, dict) else {}

    async def index(request: Request) -> Response:
        return FileResponse(STATIC / "demo.html", headers={"Cache-Control": "no-cache"})

    async def contexte(request: Request) -> Response:
        scn = scenario()
        return _json({
            "titre": scn.titre, "scenario": scn.id, "modele": MODELE, "exemples": EXEMPLES.get(scn.id, []),
            "notes": any(p.notes for p in scn.profs),
            "jours": {j: JOURS_LABEL[j] for j in scn.jours}, "heures": scn.heures,
            "salles": [x.nom for x in scn.salles], "nb_soutenances": len(scn.soutenances),
            "domaines": DOMAINES_LABEL,
            "profs": [{"id": p.id, "nom": p.nom, "expertises": [DOMAINES_LABEL[d] for d, n in
                                                                 sorted(p.expertises.items(), key=lambda x: -x[1]) if n >= EXPERT_MIN],
                       "max_jurys": p.max_jurys, "preferences": p.preferences.textes(),
                       "notes": [n.texte for n in p.notes]} for p in scn.profs],
            "semaine": [{"id": x.id, "etudiant": x.etudiant, "domaine": DOMAINES_LABEL[x.domaine]} for x in scn.soutenances]})

    async def page_enseignants(request: Request) -> Response:
        return FileResponse(STATIC / "enseignants.html", headers={"Cache-Control": "no-cache"})

    async def enseignants(request: Request) -> Response:
        """Ce que l'école sait de chaque enseignant (agenda officiel), pour la page « Les enseignants ». Les notes
        privées n'y figurent que pour la démonstration : on les montre au public, pas aux autres agents."""
        scn = scenario()
        variante = dm.avec_note_privee(scn) if scn.id == "vitrine" else scn  # 4e exemple de la démo
        tutores: dict[str, list] = {}
        for s in scn.soutenances:
            tutores.setdefault(s.tuteur, []).append({"etudiant": s.etudiant, "domaine": DOMAINES_LABEL[s.domaine]})

        def notes(pid: str) -> list[dict]:
            propres = [{"texte": n.texte} for n in scn.prof(pid).notes]
            deja = {n["texte"] for n in propres}
            return propres + [{"texte": n.texte, "exemple": True} for n in variante.prof(pid).notes if n.texte not in deja]

        return _json({
            "scenario": scn.id, "titre": scn.titre, "nb_soutenances": len(scn.soutenances),
            "jours": [{"id": j, "label": JOURS_LABEL[j]} for j in scn.jours], "heures": scn.heures,
            "domaines": DOMAINES_LABEL,
            "profs": [{"id": p.id, "nom": p.nom, "bio": p.bio, "max_jurys": p.max_jurys,
                       "expertises": [{"domaine": DOMAINES_LABEL.get(d, d), "niveau": n}
                                      for d, n in sorted(p.expertises.items(), key=lambda x: -x[1]) if n > 0],
                       "indisponibilites": p.indisponibilites, "preferences": {"textes": p.preferences.textes()},
                       "tutores": tutores.get(p.id, []), "notes": notes(p.id)} for p in scn.profs]})

    async def interpreter(request: Request) -> Response:
        body = await corps(request)
        texte = str(body.get("texte", "")).strip()
        if not texte:
            return _erreur("écrivez une demande, par exemple : Inès Dubois, cybersécurité, mardi", 400)
        llm = "faux" if body.get("llm") == "faux" else "reel"
        return _json(await dm.interpreter(scenario(), texte, llm, ollama=OLLAMA))

    async def lancer(request: Request) -> Response:
        if en_cours():
            return _erreur("une démonstration est déjà en cours : attendez qu'elle se termine", 409)
        body = await corps(request)
        archs = [a for a in body.get("archs", list(ARCHS)) if a in ARCHS]
        if not archs:
            return _erreur("choisissez pair-à-pair, orchestrateur ou les deux", 400)
        scn = scenario()
        if body.get("note_privee"):  # 4e exemple : la même semaine, plus une note privée de M. Leroy
            scn = dm.avec_note_privee(scn)
        d = body.get("demande") or {}
        demande = dm._completer(scn, d, str(d.get("texte", "")))  # revalide les valeurs envoyées par la page
        llm = "faux" if body.get("llm") == "faux" else "reel"
        horo = time.strftime("%Y%m%d_%H%M%S")
        out = []
        for arch in archs:
            run_id = f"{horo}_{arch}_demande"
            run = {"run_id": run_id, "arch": arch, "llm": llm, "scenario": scn, "demande": demande,
                   "relais": bool(body.get("relais")),
                   "bus": Bus(run_id, runs_dir / run_id), "resultat": None, "erreur": None}
            demandes[run_id] = run
            run["tache"] = asyncio.create_task(_demander(run, transport))
            out.append({"arch": arch, "run_id": run_id})
        try:  # ce qu'aurait fait un solveur sans IA, avec le seul agenda officiel (moins d'une seconde)
            reference = await asyncio.to_thread(dm.reference_sans_ia, scn, demande)
        except Exception as e:  # noqa: BLE001 (la démonstration continue sans la référence)
            reference = {"erreur": f"{type(e).__name__}: {e}"}
        return _json({"runs": out, "demande": demande, "reference": reference})

    async def arreter(request: Request) -> Response:
        """Annule la démonstration en cours et attend que les agents soient vraiment arrêtés (ports et GPU libérés)."""
        taches = [r["tache"] for r in demandes.values() if not r["tache"].done()]
        for t in taches:
            t.cancel()
        if taches:
            await asyncio.wait(taches, timeout=20)
        for r in demandes.values():  # annulée avant même d'avoir démarré : on ferme son flux nous-mêmes
            if not r["bus"].closed:
                r["bus"].emit("phase", nom="arrêt", detail="arrêtée par l'utilisateur")
                r["bus"].close()
        return _json({"arretees": len(taches)})

    async def flux(request: Request) -> Response:
        """Événements d'une architecture, en direct. `?depuis=n` reprend après une coupure sans rejouer le début."""
        run = demandes.get(request.path_params["rid"])
        if run is None:
            return _erreur("démonstration inconnue", 404)
        try:
            depuis = max(0, int(request.query_params.get("depuis", "0")))
        except ValueError:
            depuis = 0

        def sse(ev: dict) -> str:
            return f"data: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n"

        async def gen():
            bus: Bus = run["bus"]
            if bus.closed:
                for ev in list(bus.events)[depuis:]:
                    yield sse(ev)
            else:
                q = bus.subscribe()  # rejoue les événements déjà émis, puis les nouveaux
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
                        if i > depuis:
                            yield sse(ev)
                finally:
                    bus.unsubscribe(q)
            yield sse({"kind": "fin_flux"})

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    routes = [
        Route("/", index),
        Route("/api/demande/contexte", contexte),
        Route("/enseignants", page_enseignants),
        Route("/api/enseignants", enseignants),
        Route("/api/demande/interpreter", interpreter, methods=["POST"]),
        Route("/api/demande/lancer", lancer, methods=["POST"]),
        Route("/api/demande/arreter", arreter, methods=["POST"]),
        Route("/api/demande/{rid}/flux", flux),
        Mount("/static", app=StaticFiles(directory=STATIC), name="static"),
    ]
    return Starlette(routes=routes)


def main() -> None:
    import uvicorn

    ap = argparse.ArgumentParser(description="Démonstration « Organiser une soutenance » (jurys A2A)")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--hote", default="127.0.0.1")
    ap.add_argument("--ouvrir", action="store_true", help="ouvre le navigateur")
    ap.add_argument("--scenario", default=SCENARIO_DEFAUT, help="confidentiel (défaut, notes privées) ou vitrine")
    args = ap.parse_args()
    charger_scenario(args.scenario)  # erreur claire tout de suite si le scénario n'existe pas
    url = f"http://{args.hote}:{args.port}"
    print(f"Démonstration des jurys A2A : {url}  (scénario {args.scenario}, modèle {MODELE} ; Ctrl+C pour arrêter)")
    if args.ouvrir:
        import threading

        threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    uvicorn.run(create_app(scenario_id=args.scenario), host=args.hote, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
