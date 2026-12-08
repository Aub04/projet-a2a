"""Accès au LLM local (Ollama) et faux LLM pour les tests.

Chaque décision d'agent passe par `LLM.decider(...)` : sortie JSON contrainte par un schéma, validation par le code,
2 relances au plus avec le message d'erreur, puis repli sur la réponse par défaut calculée par le code (journalisé
`repli: true`). La réflexion (« thinking » des modèles qui le proposent) est activée selon le type de décision (mode mixte) et plafonnée.
"""

from __future__ import annotations

import asyncio
import itertools
import json
import random
import time
from dataclasses import dataclass, field
from typing import Any, Callable

import httpx

from jurys_a2a.bus import Bus
from jurys_a2a.config import MODELE, OLLAMA

# Mode mixte (décision du 06/12) : réflexion pour relire ou construire un planning, rapide pour le reste.
REFLEXION_PAR_DECISION = {
    "candidature": False,
    "choix_jury": False,
    "assouplissement": False,  # se libérer en dernier recours (notes privées)
    "relais": False,  # remplacer un collègue dans un jury (option « échanges entre collègues » de la démo)
    "revue_planning": True,
    "planifier": False,  # mesuré le 06/12 : la réflexion dépasse 5000 tokens sans conclure (voir DECISIONS)
}
PLAFOND_TOKENS = {"revue_planning": 2500, "planifier": 5000}  # au-delà, on relance sans réflexion


@dataclass
class LLMConfig:
    modele: str = MODELE  # config.toml
    hote: str = OLLAMA
    temperature: float = 0.2
    graine: int = 42
    num_ctx: int = 12288
    relances: int = 2
    paralleles: int = 4  # requêtes simultanées envoyées à Ollama
    budget: int = 900  # appels au plus par exécution (sécurité) ; au-delà, réponse du code
    reflexion: dict[str, bool] = field(default_factory=lambda: dict(REFLEXION_PAR_DECISION))
    delai_faux: tuple[float, float] = (0.15, 0.6)  # faux LLM : délai simulé (pour voir l'animation)


class LLM:
    nom = "llm"

    def __init__(self, cfg: LLMConfig | None = None):
        self.cfg = cfg or LLMConfig()
        self._sem = asyncio.Semaphore(self.cfg.paralleles)
        self._ids = itertools.count(1)

    async def _appel(self, systeme: str, question: str, schema: dict, reflexion: bool, decision: str,
                     defaut: dict) -> dict:
        raise NotImplementedError

    async def decider(self, bus: Bus, agent: str, decision: str, systeme: str, question: str, schema: dict,
                      defaut: dict, valider: Callable[[dict], str | None] | None = None) -> tuple[dict, bool]:
        """Renvoie (réponse, repli). `defaut` est la réponse calculée par le code, utilisée par le faux LLM et en
        cas d'échec persistant du vrai LLM."""
        reflexion = self.cfg.reflexion.get(decision, False)
        cid = f"llm{next(self._ids)}"
        self.appels = getattr(self, "appels", 0) + 1
        if self.appels > self.cfg.budget:
            bus.emit("llm", id=cid, agent=agent, decision=decision, reflexion_activee=reflexion, systeme=systeme,
                     question=question, reflexion="", reponse=defaut, duree_s=0, tokens_entree=0, tokens_sortie=0,
                     erreur="budget d'appels dépassé", repli=True)
            return defaut, True
        bus.emit("llm_start", id=cid, agent=agent, decision=decision, reflexion_activee=reflexion)
        q = question
        derniere_erreur = None
        t0 = time.perf_counter()
        total_in = total_out = 0
        reflexion_txt = ""
        brut = ""
        for essai in range(self.cfg.relances + 1):
            async with self._sem:
                try:
                    r = await self._appel(systeme, q, schema, reflexion, decision, defaut)
                except Exception as e:  # noqa: BLE001 (panne d'infrastructure : on remonte)
                    bus.emit("llm", id=cid, agent=agent, decision=decision, reflexion_activee=reflexion, systeme=systeme,
                             question=question, reflexion="", reponse=None, duree_s=round(time.perf_counter() - t0, 2),
                             tokens_entree=0, tokens_sortie=0, erreur=f"panne : {e!r}"[:300], repli=True)
                    raise
            total_in += r.get("tokens_entree", 0)
            total_out += r.get("tokens_sortie", 0)
            reflexion_txt = r.get("reflexion", "") or reflexion_txt
            brut = r.get("contenu", "")
            if not brut.strip() and reflexion:
                reflexion = False  # plafond de réflexion atteint sans réponse : on relance sans réflexion
                derniere_erreur = "réflexion trop longue, relance sans réflexion"
                continue
            try:
                rep = json.loads(brut)
                if not isinstance(rep, dict):
                    raise ValueError("la réponse n'est pas un objet JSON")
                err = valider(rep) if valider else None
            except (json.JSONDecodeError, ValueError) as e:
                rep, err = None, f"JSON invalide : {e}"
            if err is None:
                bus.emit("llm", id=cid, agent=agent, decision=decision, reflexion_activee=self.cfg.reflexion.get(decision, False),
                         systeme=systeme, question=question, reflexion=reflexion_txt, reponse=rep,
                         duree_s=round(time.perf_counter() - t0, 2), tokens_entree=total_in, tokens_sortie=total_out,
                         erreur=derniere_erreur, relances=essai, repli=False)
                return rep, False
            derniere_erreur = err
            q = (f"{question}\n\nTa réponse précédente était invalide : {err}\n"
                 "Corrige-la et réponds de nouveau, uniquement en JSON conforme au schéma.")
        bus.emit("llm", id=cid, agent=agent, decision=decision, reflexion_activee=self.cfg.reflexion.get(decision, False),
                 systeme=systeme, question=question, reflexion=reflexion_txt, reponse=defaut, brut=brut[:2000],
                 duree_s=round(time.perf_counter() - t0, 2), tokens_entree=total_in, tokens_sortie=total_out,
                 erreur=derniere_erreur, relances=self.cfg.relances, repli=True)
        return defaut, True

    async def fermer(self) -> None:
        pass


class OllamaLLM(LLM):
    nom = "ollama"

    def __init__(self, cfg: LLMConfig | None = None):
        super().__init__(cfg)
        self.http = httpx.AsyncClient(base_url=self.cfg.hote, timeout=httpx.Timeout(600.0))

    async def _appel(self, systeme: str, question: str, schema: dict, reflexion: bool, decision: str,
                     defaut: dict) -> dict:
        options: dict[str, Any] = {"temperature": self.cfg.temperature, "seed": self.cfg.graine, "num_ctx": self.cfg.num_ctx}
        if reflexion:
            options["num_predict"] = PLAFOND_TOKENS.get(decision, 3000)
        payload = {
            "model": self.cfg.modele, "stream": False, "think": reflexion, "format": schema, "options": options,
            "keep_alive": "30m",
            "messages": [{"role": "system", "content": systeme}, {"role": "user", "content": question}],
        }
        r = await self.http.post("/api/chat", json=payload)
        r.raise_for_status()
        d = r.json()
        msg = d.get("message", {})
        contenu, pensee = msg.get("content", ""), msg.get("thinking") or ""
        # Avec un format JSON imposé, Ollama 0.21 ne compte dans eval_count que la réponse, pas la réflexion (vérifié
        # le 06/12 : 6 tokens annoncés pour 992 caractères de réflexion). On ajoute une estimation (4 caractères par
        # token). Quand la réflexion atteint le plafond sans réponse, eval_count la compte déjà.
        estimes = round(len(pensee) / 4) if contenu.strip() else 0
        return {"contenu": contenu, "reflexion": pensee, "tokens_entree": d.get("prompt_eval_count", 0),
                "tokens_sortie": d.get("eval_count", 0) + estimes}

    async def verifier(self) -> dict:
        """Vérifie qu'Ollama répond et que le modèle est installé (appelé avant une exécution réelle)."""
        r = await self.http.get("/api/tags")
        r.raise_for_status()
        noms = [m["name"] for m in r.json().get("models", [])]
        if self.cfg.modele not in noms:
            raise RuntimeError(f"modèle {self.cfg.modele} absent d'Ollama (installés : {', '.join(noms)})")
        v = (await self.http.get("/api/version")).json().get("version")
        return {"ollama": v, "modele": self.cfg.modele}

    async def fermer(self) -> None:
        await self.http.aclose()


class FakeLLM(LLM):
    """Faux LLM : répond la réponse par défaut calculée par le code, après un petit délai. Sert aux tests, aux
    essais rapides dans l'interface et à l'essai technique de la campagne. Aucune dépendance à Ollama."""

    nom = "faux"

    def __init__(self, cfg: LLMConfig | None = None, delai: bool = True):
        super().__init__(cfg)
        self.delai = delai
        self._rng = random.Random(self.cfg.graine)

    async def _appel(self, systeme, question, schema, reflexion, decision, defaut):
        if self.delai:
            await asyncio.sleep(self._rng.uniform(*self.cfg.delai_faux) * (2 if reflexion else 1))
        return {"contenu": json.dumps(defaut, ensure_ascii=False), "reflexion": "(faux LLM : réponse du code)" if reflexion else "",
                "tokens_entree": 0, "tokens_sortie": 0}
