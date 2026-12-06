"""Journal d'une exécution : chaque message A2A, chaque appel au LLM, chaque changement du planning et chaque
mesure devient un événement horodaté. Le journal est écrit en JSONL (trace complète, rejouable) et diffusé en direct
à l'interface (abonnés asyncio).

Types d'événements (`kind`) :
  run_start   {run_id, arch, mode, modele, scenario}
  agents      {agents: [{id, nom, role, url}]}
  phase       {nom, detail}
  message     {id, de, a, type, contenu, resume, reponse_a, compte}
  llm_start   {id, agent, decision}
  llm         {id, agent, decision, reflexion_activee, systeme, question, reflexion, reponse, duree_s,
               tokens_entree, tokens_sortie, erreur, repli}
  planning    {action: ajout|retrait, affectation, par, raison}
  imprevu     {evenement}
  metriques   {...}
  run_end     {resultat}
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any


class Bus:
    def __init__(self, run_id: str, out_dir: Path | None = None):
        self.run_id = run_id
        self.t0 = time.perf_counter()
        self.events: list[dict[str, Any]] = []
        self.subscribers: list[asyncio.Queue] = []
        self.out_dir = out_dir
        self._file = None
        if out_dir:
            out_dir.mkdir(parents=True, exist_ok=True)
            self._file = (out_dir / "trace.jsonl").open("w", encoding="utf-8")
        self.counters = {"messages": 0, "messages_systeme": 0, "appels_llm": 0, "tokens": 0, "duree_llm_s": 0.0,
                         "replis": 0, "reflexions": 0}
        self.par_type: dict[str, int] = {}
        self.revele: dict[str, set] = {"creneaux": set(), "preferences": set()}
        self.expositions = 0  # nombre d'informations privées reçues par un autre agent (une par destinataire)
        self.closed = False

    def now(self) -> float:
        return round(time.perf_counter() - self.t0, 3)

    def emit(self, kind: str, **data: Any) -> dict[str, Any]:
        ev = {"t": self.now(), "kind": kind, **data}
        if kind == "message":
            if data.get("compte", True):
                self.counters["messages"] += 1
                self.par_type[data["type"]] = self.par_type.get(data["type"], 0) + 1
            else:
                self.counters["messages_systeme"] += 1
        elif kind == "llm":
            self.counters["appels_llm"] += 1
            self.counters["tokens"] += (data.get("tokens_entree") or 0) + (data.get("tokens_sortie") or 0)
            self.counters["duree_llm_s"] = round(self.counters["duree_llm_s"] + (data.get("duree_s") or 0), 3)
            self.counters["replis"] += int(bool(data.get("repli")))
            self.counters["reflexions"] += int(bool(data.get("reflexion_activee")))
        self.events.append(ev)
        if self._file:
            self._file.write(json.dumps(ev, ensure_ascii=False, default=str) + "\n")
            self._file.flush()
        for q in list(self.subscribers):
            q.put_nowait(ev)
        return ev

    def reveler(self, prof: str, creneaux: list[str] | None = None, preferences: list[str] | None = None,
                destinataires: int = 1) -> None:
        """Note les informations privées qu'un agent a dû révéler à d'autres (mesure de confidentialité).

        revele : informations distinctes sorties de l'agent ; expositions : copies reçues par d'autres agents."""
        self.expositions += (len(creneaux or []) + len(preferences or [])) * destinataires
        for c in creneaux or []:
            self.revele["creneaux"].add((prof, c))
        for p in preferences or []:
            self.revele["preferences"].add((prof, p))

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        for ev in self.events:
            q.put_nowait(ev)
        self.subscribers.append(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        if q in self.subscribers:
            self.subscribers.remove(q)

    def close(self) -> None:
        self.closed = True
        for q in list(self.subscribers):
            q.put_nowait(None)
        if self._file:
            self._file.close()
            self._file = None
