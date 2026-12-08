"""Les agents du système.

- `ProfAgent` : l'agent d'un enseignant. MÊME classe et MÊMES prompts dans les deux architectures. Il connaît le
  profil privé de son enseignant (disponibilités, expertises, maximum, préférences) et son propre agenda.
  En pair-à-pair il joue aussi le rôle de tuteur : il organise lui-même le jury de ses étudiants (Contract Net).
- `SallesAgent` : service des salles (ressource partagée, présent dans les deux architectures, sans LLM).
- `OrchestrateurAgent` : le responsable des soutenances (architecture centralisée seulement).

Règle commune : le code vérifie les contraintes dures AVANT de demander quoi que ce soit au LLM ; le LLM choisit
parmi des options faisables, argumente et négocie. Pas d'appel au LLM quand il n'y a pas de choix.
"""

from __future__ import annotations

import asyncio
import itertools
import string
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from jurys_a2a import prompts
from jurys_a2a.a2a_layer import Transport
from jurys_a2a.bus import Bus
from jurys_a2a.domain.models import (
    EXPERT_MIN,
    Affectation,
    Planning,
    Preferences,
    Scenario,
    Soutenance,
    demi_journee,
    slot_jour,
    slot_label,
)
from jurys_a2a.domain.rules import metriques, options_soutenance, problemes_affectation, salles_libres
from jurys_a2a.llm import LLM

MAX_TOURS = 3  # tours de relance (p2p) et de concertation (orchestrateur) : même limite pour les deux
K_OPTIONS = 5  # options présentées au LLM pour un choix de jury (p2p) ; 4 par soutenance pour l'orchestrateur
TAILLE_LOT = 4  # l'orchestrateur planifie par lots de 4 soutenances, des plus contraintes aux moins contraintes


@dataclass
class Ctx:
    """Contexte partagé d'une exécution (côté simulation) : vérité du scénario, planning officiel, mesures."""

    scn: Scenario
    arch: str
    llm: LLM
    bus: Bus
    transport: Transport | None = None
    planning: Planning = field(default_factory=Planning)
    taches: set = field(default_factory=set)
    non_placees: set = field(default_factory=set)
    optimum: dict = field(default_factory=dict)
    assouplir: bool = True  # dernier recours (se libérer grâce à une note privée) ; coupé pendant la préparation
    relais: bool = False  # option de la démo (pair-à-pair) : un expert à son maximum se fait remplacer par un collègue

    def nom(self, pid: str) -> str:
        if pid in ("orchestrateur", "salles", "systeme"):
            return {"orchestrateur": "Orchestrateur", "salles": "Service des salles", "systeme": "Système"}[pid]
        try:
            return self.scn.prof(pid).nom
        except StopIteration:
            return pid

    erreurs: list = field(default_factory=list)
    reparations: int = 0  # soutenances placées grâce à un déplacement (orchestrateur, vue globale)

    def lancer(self, coro) -> asyncio.Task:
        t = asyncio.create_task(coro)
        self.taches.add(t)
        t.add_done_callback(self._fin_tache)
        return t

    def _fin_tache(self, t: asyncio.Task) -> None:
        self.taches.discard(t)
        if not t.cancelled() and t.exception() is not None:
            self.erreurs.append(t.exception())

    async def attendre(self) -> None:
        """Attend que plus aucun agent ne travaille (fin d'une phase). Une erreur dans un agent est remontée."""
        while True:
            await asyncio.sleep(0)
            en_cours = [t for t in self.taches if not t.done()]
            if not en_cours:
                break
            await asyncio.wait(en_cours, return_when=asyncio.FIRST_COMPLETED)
        if self.erreurs:
            raise self.erreurs[0]

    async def envoyer(self, de: str, a: str, type_: str, contenu: dict | None = None) -> dict:
        return await self.transport.envoyer(de, a, type_, contenu)

    def plan_ajout(self, a: Affectation, par: str, raison: str = "") -> None:
        self.planning.ajouter(a.model_copy())
        self.non_placees.discard(a.soutenance)
        self.bus.emit("planning", action="ajout", affectation=a.model_dump(), par=par, raison=raison)
        self.mesurer()

    def plan_retrait(self, sid: str, par: str, raison: str = "") -> None:
        a = self.planning.retirer(sid)
        if a:
            self.bus.emit("planning", action="retrait", affectation=a.model_dump(), par=par, raison=raison)
            self.mesurer()

    def escalade(self, sid: str, par: str, raison: str) -> None:
        self.non_placees.add(sid)
        self.bus.emit("phase", nom="escalade", detail=f"{sid} n'a pas pu être placée ({raison}) : signalée à un humain",
                      soutenance=sid, par=par)

    def mesures(self) -> dict:
        m = metriques(self.scn, self.planning)
        c = self.bus.counters
        return {
            "placees": m["placees"], "soutenances": m["soutenances"], "taux_placement": m["taux_placement"],
            "violations": m["violations"], "score_preferences": m["score_preferences"], "ecart_charge": m["ecart_charge"],
            "messages": c["messages"], "appels_llm": c["appels_llm"], "tokens": c["tokens"],
            "duree_llm_s": c["duree_llm_s"], "replis": c["replis"],
            "revele_creneaux": len(self.bus.revele["creneaux"]), "revele_preferences": len(self.bus.revele["preferences"]), "revele_expositions": self.bus.expositions, "reparations": self.reparations,
            "duree_s": self.bus.now(), "optimum_placees": self.optimum.get("placees"),
            "optimum_preferences": self.optimum.get("score_preferences"),
        }

    def mesurer(self) -> None:
        self.bus.emit("metriques", **self.mesures())


def _rep(type_: str, de: str, a: str, contenu: dict | None = None) -> dict:
    return {"type": type_, "de": de, "a": a, "contenu": contenu or {}}


# =====================================================================================================================
# Agent enseignant
# =====================================================================================================================


class ProfAgent:
    def __init__(self, pid: str, ctx: Ctx):
        self.id = pid
        self.ctx = ctx
        self.jurys: dict[str, str] = {}  # soutenance -> créneau (engagements de juré)
        self.presences: dict[str, str] = {}  # soutenance -> créneau (présence comme tuteur)
        self.provisoire: set[str] = set()  # créneaux bloqués pendant une négociation de tuteur (p2p)
        self.verrou = asyncio.Lock()

    @property
    def prof(self):
        return self.ctx.scn.prof(self.id)

    @property
    def oracle(self) -> bool:
        """Faux LLM : ses réponses par défaut lisent parfaitement les notes privées (test de la mécanique). Avec le
        vrai modèle, seul le LLM lit les notes ; le repli du code, lui, les ignore."""
        return getattr(self.ctx.llm, "nom", "") == "faux"

    async def _assouplir(self, s: Soutenance, demandeur: str, bloques: list[str]) -> list[str]:
        """Dernier recours : le LLM relit les notes privées pour savoir si l'enseignant peut se libérer à l'un de ces
        créneaux (indisponibles dans l'agenda officiel). S'il accepte, l'enseignant déplace son engagement : le
        créneau devient libre pour de bon."""
        q, schema, defaut, valider = prompts.assouplissement(self.prof, s, demandeur, bloques, self.oracle)
        rep, _ = await self.ctx.llm.decider(self.ctx.bus, self.id, "assouplissement", prompts.systeme_prof(self.prof),
                                            q, schema, defaut, valider)
        liberes = [sl for sl in dict.fromkeys(rep.get("creneaux") or []) if sl in bloques] if rep.get("liberer") else []
        if liberes:
            async with self.verrou:
                p = self.prof
                p.indisponibilites = [sl for sl in p.indisponibilites if sl not in liberes]
            self.ctx.bus.emit("phase", nom="assouplissement", prof=self.id, soutenance=s.id, creneaux=liberes,
                              motif=rep.get("motif", ""),
                              detail=f"{self.ctx.nom(self.id)} se libère exceptionnellement ({', '.join(map(slot_label, liberes))})")
        return liberes

    def _bloques(self, creneaux: list[str]) -> list[str]:
        """Créneaux où l'agenda officiel dit l'enseignant indisponible (mais pas déjà pris par un jury)."""
        return [sl for sl in creneaux if sl in self.prof.indisponibilites and sl not in self.occupes()]

    def occupes(self) -> set[str]:
        return set(self.jurys.values()) | set(self.presences.values()) | self.provisoire

    def libre(self, slot: str) -> bool:
        return slot not in self.prof.indisponibilites and slot not in self.occupes()

    async def recevoir(self, msg: dict[str, Any]) -> dict[str, Any]:
        h = getattr(self, "_sur_" + msg.get("type", ""), None)
        if h is None:
            return _rep("erreur", self.id, msg.get("de", "?"), {"motif": f"type inconnu {msg.get('type')}"})
        return await h(msg.get("de", "?"), msg.get("contenu", {}))

    # --- pair-à-pair : rôle de juré ------------------------------------------------------------------------------

    async def _sur_appel_candidatures(self, de: str, c: dict) -> dict:
        s = Soutenance.model_validate(c["soutenance"])
        if s.tuteur == self.id:
            return _rep("declin", self.id, de, {"soutenance": s.id, "motif": "je suis le tuteur"})
        async with self.verrou:
            plein = len(self.jurys) >= self.prof.max_jurys
            possibles = [] if plein else [sl for sl in c.get("creneaux_envisages", []) if self.libre(sl)]
            # relance du tuteur = dernier recours : seul un enseignant qui a des notes privées peut se libérer
            bloques = (self._bloques(c.get("creneaux_envisages", []))
                       if c.get("dernier_recours") and self.ctx.assouplir and self.prof.notes and not plein else [])
            jurys = dict(self.jurys)
            # option « échanges entre collègues » : expert du sujet, libre, mais à son maximum de jurys
            relayer = (plein and c.get("dernier_recours") and self.ctx.relais and self.prof.niveau(s.domaine) >= EXPERT_MIN
                       and any(self.libre(sl) for sl in c.get("creneaux_envisages", [])))
        if relayer and await self._passer_relais(s):
            async with self.verrou:
                plein = len(self.jurys) >= self.prof.max_jurys
                possibles = [] if plein else [sl for sl in c.get("creneaux_envisages", []) if self.libre(sl)]
                jurys = dict(self.jurys)
        liberes = await self._assouplir(s, self.ctx.nom(de), bloques) if bloques else []
        if not possibles and not liberes:
            motif = "maximum de jurys atteint" if plein else "aucun des créneaux envisagés n'est libre pour moi"
            return _rep("declin", self.id, de, {"soutenance": s.id, "motif": motif})
        if possibles:
            q, schema, defaut, valider = prompts.candidature(self.prof, s, self.ctx.nom(de), possibles, jurys, self.oracle)
            rep, _ = await self.ctx.llm.decider(self.ctx.bus, self.id, "candidature", prompts.systeme_prof(self.prof), q,
                                                schema, defaut, valider)
        else:  # seulement des créneaux libérés : la décision vient d'être prise, pas de second appel au LLM
            rep = {"candidat": True, "creneaux": [], "motif": "je me libère exceptionnellement"}
        if (not rep.get("candidat") or not rep.get("creneaux")) and not liberes:
            return _rep("declin", self.id, de, {"soutenance": s.id, "motif": rep.get("motif", "")})
        creneaux = list(dict.fromkeys([*(rep.get("creneaux") or []), *liberes]))[:4]
        self.ctx.bus.reveler(self.id, creneaux=creneaux)
        return _rep("candidature", self.id, de, {"soutenance": s.id, "creneaux": creneaux, "motif": rep.get("motif", ""),
                                                 "niveau": self.prof.niveau(s.domaine), "charge": len(jurys),
                                                 "max": self.prof.max_jurys})

    # --- option de la démo : échanges entre collègues (pair-à-pair) ------------------------------------------------

    async def _passer_relais(self, s: Soutenance) -> bool:
        """L'enseignant est expert et libre pour `s`, mais à son maximum de jurys : il demande directement à ses
        collègues de le remplacer dans un de ses jurys. Si l'un accepte et que le tuteur de ce jury valide (le code
        revérifie toutes les règles), il est libéré. Un seul niveau : un remplaçant ne relaie jamais à son tour."""
        ctx = self.ctx
        async with self.verrou:
            mes = list(self.jurys.items())
        essais = []
        for sid, slot in mes:
            a = ctx.planning.affectations.get(sid)
            co = next((j for j in a.jury if j != self.id), None) if a and self.id in a.jury else None
            if co is None:
                continue
            so = ctx.scn.soutenance(sid)
            essais.append((ctx.scn.prof(co).niveau(so.domaine) < EXPERT_MIN, slot, so, co))
        essais.sort(key=lambda e: (e[0], e[1]))  # d'abord les jurys où l'autre juré est déjà l'expert du sujet
        ctx.bus.emit("phase", nom="relais", prof=self.id, soutenance=s.id,
                     detail=f"{ctx.nom(self.id)} a son maximum de jurys : il demande à ses collègues de le remplacer")
        for expert_requis, slot, so, co in essais:
            collegues = [p.id for p in ctx.scn.profs if p.id not in (self.id, co, so.tuteur)]
            ctx.bus.reveler(self.id, creneaux=[slot], destinataires=len(collegues))
            reps = await asyncio.gather(*(ctx.envoyer(self.id, p, "demande_relais", {
                "soutenance": so.model_dump(), "slot": slot, "co_jure": co, "expert_requis": expert_requis,
                "pour": {"id": s.id, "etudiant": s.etudiant}}) for p in collegues))
            for r in reps:
                if r["type"] != "relais_accepte":
                    continue
                v = await ctx.envoyer(self.id, so.tuteur, "changement_jure",
                                      {"soutenance": so.id, "slot": slot, "sortant": self.id, "entrant": r["de"]})
                if v["type"] == "changement_accepte":
                    async with self.verrou:
                        self.jurys.pop(so.id, None)
                    return True
        return False

    async def _sur_demande_relais(self, de: str, c: dict) -> dict:
        """Un collègue me demande de le remplacer dans un de ses jurys. Le code vérifie d'abord que c'est possible
        (pas de LLM sinon) ; le modèle décide ensuite selon le profil."""
        so = Soutenance.model_validate(c["soutenance"])
        slot = c["slot"]
        async with self.verrou:
            if so.tuteur == self.id or so.id in self.jurys:
                motif = "je suis déjà dans cette soutenance"
            elif len(self.jurys) >= self.prof.max_jurys:
                motif = "j'ai déjà mon maximum de jurys"
            elif not self.libre(slot):
                motif = f"je ne suis pas libre {slot_label(slot)}"
            elif c.get("expert_requis") and self.prof.niveau(so.domaine) < EXPERT_MIN:
                motif = f"il faut un expert en {prompts.dom(so.domaine)}, je ne le suis pas"
            else:
                motif = None
            jurys = dict(self.jurys)
        if motif:
            return _rep("relais_refuse", self.id, de, {"soutenance": so.id, "slot": slot, "motif": motif})
        q, schema, defaut, valider = prompts.relais(self.prof, so, slot, self.ctx.nom(de), self.ctx.nom(c["co_jure"]),
                                                    (c.get("pour") or {}).get("etudiant", ""), jurys, self.oracle)
        rep, _ = await self.ctx.llm.decider(self.ctx.bus, self.id, "relais", prompts.systeme_prof(self.prof), q, schema,
                                            defaut, valider)
        return _rep("relais_accepte" if rep.get("accepte") else "relais_refuse", self.id, de,
                    {"soutenance": so.id, "slot": slot, "motif": rep.get("motif", "")})

    async def _sur_changement_jure(self, de: str, c: dict) -> dict:
        """Je suis le tuteur de cette soutenance : un juré se fait remplacer. Le code revérifie toutes les règles,
        puis le remplaçant confirme ; le planning est mis à jour."""
        ctx = self.ctx
        sid, sortant, entrant = c["soutenance"], c["sortant"], c["entrant"]
        a = ctx.planning.affectations.get(sid)
        if not a or sortant not in a.jury or ctx.scn.soutenance(sid).tuteur != self.id:
            return _rep("changement_refuse", self.id, de, {"soutenance": sid, "motif": "ce jury a changé entre-temps"})
        nouveau = a.model_copy(update={"jury": [entrant if j == sortant else j for j in a.jury]})
        pbs = problemes_affectation(ctx.scn, ctx.planning, nouveau)
        if pbs:
            return _rep("changement_refuse", self.id, de, {"soutenance": sid, "motif": pbs[0]})
        co = next(j for j in nouveau.jury if j != entrant)
        r = await ctx.envoyer(self.id, entrant, "attribution", {"soutenance": sid, "slot": a.slot, "co_jure": co})
        if r["type"] != "acceptation":
            return _rep("changement_refuse", self.id, de, {"soutenance": sid, "motif": r["contenu"].get("motif", "")})
        ctx.plan_ajout(nouveau, self.id, f"{ctx.nom(entrant)} remplace {ctx.nom(sortant)} (échange entre collègues)")
        return _rep("changement_accepte", self.id, de, {"soutenance": sid, "slot": a.slot, "sortant": sortant,
                                                        "entrant": entrant})

    async def _sur_attribution(self, de: str, c: dict) -> dict:
        sid, slot = c["soutenance"], c["slot"]
        async with self.verrou:
            if self.ctx.scn.soutenance(sid).tuteur == self.id:
                motif = "je suis le tuteur"
            elif len(self.jurys) >= self.prof.max_jurys:
                motif = "maximum de jurys atteint entre-temps"
            elif not self.libre(slot):
                motif = f"je ne suis plus libre {slot_label(slot)} (pris entre-temps)"
            else:
                self.jurys[sid] = slot
                return _rep("acceptation", self.id, de, {"soutenance": sid, "slot": slot})
        return _rep("refus", self.id, de, {"soutenance": sid, "slot": slot, "motif": motif})

    async def _sur_annulation(self, de: str, c: dict) -> dict:
        async with self.verrou:
            self.jurys.pop(c["soutenance"], None)
        return _rep("ack", self.id, de, {"soutenance": c["soutenance"]})

    # --- pair-à-pair : rôle de tuteur (initiateur du Contract Net) ---------------------------------------------

    async def _sur_demarrer(self, de: str, c: dict) -> dict:
        if self.ctx.arch == "p2p":
            self.ctx.lancer(self._organiser_tout())
        return _rep("ack", self.id, de)

    async def _organiser_tout(self) -> None:
        for s in [s for s in self.ctx.scn.soutenances if s.tuteur == self.id]:
            await self._organiser(s)

    def _options(self, s: Soutenance, offres: dict[str, dict]) -> list[dict]:
        opts = []
        for a, b in itertools.combinations(sorted(offres), 2):
            oa, ob = offres[a], offres[b]
            if max(oa["niveau"], ob["niveau"]) < 4:
                continue
            for sl in oa["creneaux"]:
                if sl not in ob["creneaux"] or not self.libre(sl):
                    continue
                ra, rb = oa["creneaux"].index(sl) + 1, ob["creneaux"].index(sl) + 1
                score = (max(oa["niveau"], ob["niveau"]) * 10 - (ra + rb)
                         - 3 * (oa["charge"] / oa["max"] + ob["charge"] / ob["max"]))
                opts.append({"jury": [a, b], "slot": sl, "rangs": [ra, rb], "charges": {a: oa["charge"], b: ob["charge"]},
                             "score": score})
        opts.sort(key=lambda o: (-o["score"], o["slot"], o["jury"]))
        return opts[:K_OPTIONS]

    async def _organiser(self, s: Soutenance, raison: str = "planification initiale") -> bool:
        ctx = self.ctx
        for tour in range(1, MAX_TOURS + 1):
            rep = await ctx.envoyer(self.id, "salles", "creneaux_libres", {"soutenance": s.id})
            async with self.verrou:
                envisages = [sl for sl in rep["contenu"].get("creneaux", []) if self.libre(sl) and s.accepte(sl)]
            if not envisages:
                ctx.escalade(s.id, self.id, "le tuteur n'a plus aucun créneau libre avec une salle")
                return False
            collegues = [p.id for p in ctx.scn.profs if p.id != self.id]
            ctx.bus.reveler(self.id, creneaux=envisages, destinataires=len(collegues))
            reps = await asyncio.gather(*(ctx.envoyer(self.id, c, "appel_candidatures", {
                "soutenance": s.model_dump(), "creneaux_envisages": envisages, "tour": tour,
                "dernier_recours": tour > 1}) for c in collegues))
            offres = {r["de"]: r["contenu"] for r in reps if r["type"] == "candidature"}
            async with self.verrou:
                options = self._options(s, offres)
            if not options:
                await asyncio.sleep(0.3 * tour)  # laisse les autres tuteurs avancer avant de relancer
                continue
            choix = 0
            if len(options) > 1:
                q, schema, defaut, valider = prompts.choix_jury(s, options, ctx.scn)
                r, _ = await ctx.llm.decider(ctx.bus, self.id, "choix_jury", prompts.systeme_prof(self.prof), q, schema,
                                             defaut, valider)
                choix = int(r["option"][1:]) - 1
            ordre = [options[choix]] + [o for i, o in enumerate(options) if i != choix]
            for o in ordre:
                if await self._conclure(s, o, raison):
                    return True
        ctx.escalade(s.id, self.id, f"aucun jury complet après {MAX_TOURS} tours")
        return False

    async def _conclure(self, s: Soutenance, o: dict, raison: str) -> bool:
        ctx = self.ctx
        async with self.verrou:
            if not self.libre(o["slot"]):
                return False
            self.provisoire.add(o["slot"])
        try:
            r = await ctx.envoyer(self.id, "salles", "reservation_salle", {"soutenance": s.id, "slot": o["slot"]})
            if r["type"] != "salle_reservee":
                return False
            salle = r["contenu"]["salle"]
            reps = await asyncio.gather(*(ctx.envoyer(self.id, j, "attribution", {
                "soutenance": s.id, "slot": o["slot"], "co_jure": [x for x in o["jury"] if x != j][0]}) for j in o["jury"]))
            if all(x["type"] == "acceptation" for x in reps):
                async with self.verrou:
                    self.presences[s.id] = o["slot"]
                ctx.plan_ajout(Affectation(soutenance=s.id, jury=o["jury"], slot=o["slot"], salle=salle), self.id, raison)
                return True
            for x, j in zip(reps, o["jury"]):
                if x["type"] == "acceptation":
                    await ctx.envoyer(self.id, j, "annulation", {"soutenance": s.id})
            await ctx.envoyer(self.id, "salles", "liberation_salle", {"soutenance": s.id})
            return False
        finally:
            async with self.verrou:
                self.provisoire.discard(o["slot"])

    async def _defaire(self, sid: str, sauf: str | None, raison: str) -> None:
        """Le tuteur défait une soutenance planifiée (avant de la replanifier)."""
        a = self.ctx.planning.affectations.get(sid)
        if a:
            self.ctx.plan_retrait(sid, self.id, raison)
            for j in a.jury:
                if j != sauf:
                    await self.ctx.envoyer(self.id, j, "annulation", {"soutenance": sid})
            await self.ctx.envoyer(self.id, "salles", "liberation_salle", {"soutenance": sid})
        async with self.verrou:
            self.presences.pop(sid, None)

    async def _replanifier(self, sid: str, sauf: str | None, raison: str) -> None:
        await self._defaire(sid, sauf, raison)
        await self._organiser(self.ctx.scn.soutenance(sid), raison)

    async def _sur_desistement(self, de: str, c: dict) -> dict:
        self.ctx.lancer(self._replanifier(c["soutenance"], de, f"désistement de {self.ctx.nom(de)}"))
        return _rep("ack", self.id, de, {"soutenance": c["soutenance"]})

    async def _sur_salle_annulee(self, de: str, c: dict) -> dict:
        self.ctx.lancer(self._reloger(c["soutenance"], c["slot"]))
        return _rep("ack", self.id, de, {"soutenance": c["soutenance"]})

    async def _reloger(self, sid: str, slot: str) -> None:
        r = await self.ctx.envoyer(self.id, "salles", "reservation_salle", {"soutenance": sid, "slot": slot})
        a = self.ctx.planning.affectations.get(sid)
        if r["type"] == "salle_reservee" and a:
            self.ctx.plan_ajout(a.model_copy(update={"salle": r["contenu"]["salle"]}), self.id, "changement de salle")
        else:
            await self._replanifier(sid, None, "salle fermée et aucune autre salle libre au même créneau")

    # --- imprévus reçus du système -------------------------------------------------------------------------------

    async def _sur_imprevu(self, de: str, c: dict) -> dict:
        ev = c["evenement"]
        ctx = self.ctx
        if ev["type"] == "prof_malade" and ev["prof"] == self.id:
            async with self.verrou:
                touches_j = [sid for sid, sl in self.jurys.items() if slot_jour(sl) == ev["jour"]]
                touches_t = [sid for sid, sl in self.presences.items() if slot_jour(sl) == ev["jour"]]
                for sid in touches_j:
                    self.jurys.pop(sid)
            if ctx.arch == "p2p":
                for sid in touches_j:
                    ctx.lancer(ctx.envoyer(self.id, ctx.scn.soutenance(sid).tuteur, "desistement",
                                           {"soutenance": sid, "motif": f"malade {ev['jour']}"}))
                for sid in touches_t:
                    ctx.lancer(self._replanifier(sid, None, "le tuteur est malade ce jour-là"))
            else:
                ind = [sl for sl in ctx.scn.slots if slot_jour(sl) == ev["jour"]]
                ctx.lancer(ctx.envoyer(self.id, "orchestrateur", "signalement_imprevu", {
                    "type": "prof_malade", "prof": self.id, "indisponibles": ind, "soutenances": touches_j + touches_t,
                    "detail": f"{ctx.nom(self.id)} est malade {ev['jour']}, {len(touches_j + touches_t)} soutenance(s) touchée(s)"}))
        elif ev["type"] == "soutenance_ajoutee":
            s = Soutenance.model_validate(ev["soutenance"])
            if ctx.arch == "p2p":
                ctx.lancer(self._organiser(s, "soutenance ajoutée"))
            else:
                ctx.lancer(ctx.envoyer(self.id, "orchestrateur", "signalement_imprevu", {
                    "type": "soutenance_ajoutee", "soutenance": s.model_dump(),
                    "detail": f"nouvelle soutenance {s.id} ({s.etudiant})"}))
        return _rep("ack", self.id, de)

    # --- architecture orchestrateur : rôle de membre ---------------------------------------------------------------

    async def _sur_demande_infos(self, de: str, c: dict) -> dict:
        async with self.verrou:
            dispos = [sl for sl in self.ctx.scn.slots if self.libre(sl)]
        prefs = self.prof.preferences
        self.ctx.bus.reveler(self.id, creneaux=dispos, preferences=prefs.textes())
        return _rep("infos", self.id, de, {
            "disponibilites": dispos, "expertises": self.prof.expertises, "max_jurys": self.prof.max_jurys,
            "preferences": prefs.model_dump(), "preferences_texte": prefs.textes()})

    async def _sur_demande_assouplissement(self, de: str, c: dict) -> dict:
        """L'orchestrateur ne trouve plus de jury : peux-tu te libérer à l'un de ces créneaux ? Sans note privée, la
        réponse est non, donnée par le code (pas d'appel au LLM)."""
        s = Soutenance.model_validate(c["soutenance"])
        async with self.verrou:
            bloques = self._bloques(c.get("creneaux", [])) if len(self.jurys) < self.prof.max_jurys else []
        liberes = (await self._assouplir(s, self.ctx.nom(de), bloques)
                   if bloques and self.prof.notes and self.ctx.assouplir else [])
        if liberes:
            self.ctx.bus.reveler(self.id, creneaux=liberes)
        return _rep("assouplissement", self.id, de, {"soutenance": s.id, "creneaux": liberes})

    async def _sur_proposition(self, de: str, c: dict) -> dict:
        part = c.get("part", [])
        p = self.prof
        dures = []
        compte = Counter(x["slot"] for x in part)
        jure = [x for x in part if x["role"] == "jure"]
        for x in jure:
            if x["slot"] in p.indisponibilites:
                dures.append({"creneau": x["slot"], "motif": "indisponible à ce créneau", "dure": True})
            elif compte[x["slot"]] > 1:
                dures.append({"creneau": x["slot"], "motif": "déjà pris à ce créneau", "dure": True})
        trop = c.get("total_jurys", len(jure)) - p.max_jurys  # total de la semaine, même si l'on ne relit qu'une journée
        if trop > 0:
            for x in sorted(jure, key=lambda x: x["slot"])[-trop:]:
                dures.append({"creneau": x["slot"], "motif": f"au-delà de mon maximum de {p.max_jurys} jurys", "dure": True})
        if dures:  # contrainte dure : objection envoyée par le code, sans LLM
            return _rep("avis", self.id, de, {"accepte": False, "objections": dures})
        if not jure:
            return _rep("avis", self.id, de, {"accepte": True, "objections": []})
        q, schema, defaut, valider = prompts.revue_planning(p, part, c.get("tour", 1), self.ctx.scn, self.oracle,
                                                            total=c.get("total_jurys"), jours=c.get("jours"))
        rep, _ = await self.ctx.llm.decider(self.ctx.bus, self.id, "revue_planning", prompts.systeme_prof(p), q, schema,
                                            defaut, valider)
        objections = [] if rep.get("accepte") else [o for o in rep.get("objections", []) if o.get("creneau") in {x["slot"] for x in jure}]
        return _rep("avis", self.id, de, {"accepte": not objections, "objections": objections})

    async def _sur_planning_final(self, de: str, c: dict) -> dict:
        async with self.verrou:
            self.jurys = {x["soutenance"]: x["slot"] for x in c.get("part", []) if x["role"] == "jure"}
            self.presences = {x["soutenance"]: x["slot"] for x in c.get("part", []) if x["role"] == "tuteur"}
        return _rep("ack", self.id, de)


# =====================================================================================================================
# Service des salles (ressource partagée, sans LLM)
# =====================================================================================================================


class SallesAgent:
    id = "salles"

    def __init__(self, ctx: Ctx):
        self.ctx = ctx
        self.resa: dict[str, tuple[str, str]] = {}  # soutenance -> (salle, créneau)
        self.verrou = asyncio.Lock()

    def _libres(self, slot: str) -> list[str]:
        prises = {r for r, s in self.resa.values() if s == slot}
        return [r.id for r in self.ctx.scn.salles if r.id not in prises and self.ctx.scn.salle_ouverte(r.id, slot)]

    def _nom(self, rid: str) -> str:
        return next((r.nom for r in self.ctx.scn.salles if r.id == rid), rid)

    async def recevoir(self, msg: dict[str, Any]) -> dict[str, Any]:
        t, de, c = msg.get("type"), msg.get("de", "?"), msg.get("contenu", {})
        async with self.verrou:
            if t == "creneaux_libres":
                return _rep("salles_libres", self.id, de, {"soutenance": c.get("soutenance"),
                                                             "creneaux": [sl for sl in self.ctx.scn.slots if self._libres(sl)]})
            if t == "reservation_salle":
                self.resa.pop(c["soutenance"], None)
                libres = self._libres(c["slot"])
                voulue = c.get("salle")
                salle = voulue if voulue in libres else (libres[0] if libres else None)
                if not salle:
                    return _rep("salle_indisponible", self.id, de, {"soutenance": c["soutenance"], "slot": c["slot"]})
                self.resa[c["soutenance"]] = (salle, c["slot"])
                return _rep("salle_reservee", self.id, de, {"soutenance": c["soutenance"], "slot": c["slot"], "salle": salle,
                                                            "nom_salle": self._nom(salle)})
            if t == "liberation_salle":
                self.resa.pop(c["soutenance"], None)
                return _rep("ack", self.id, de, {"soutenance": c["soutenance"]})
            if t == "etat_salles":
                return _rep("salles_etat", self.id, de, {"fermetures": list(self.ctx.scn.fermetures),
                                                         "salles": [r.id for r in self.ctx.scn.salles]})
            if t == "reservation_lot":
                res = {}
                for a in c.get("affectations", []):
                    self.resa.pop(a["soutenance"], None)
                for a in c.get("affectations", []):
                    libres = self._libres(a["slot"])
                    salle = a.get("salle") if a.get("salle") in libres else (libres[0] if libres else None)
                    if salle:
                        self.resa[a["soutenance"]] = (salle, a["slot"])
                    res[a["soutenance"]] = salle
                return _rep("salles_reservees", self.id, de, {"salles": res})
            if t == "imprevu":
                ev = c["evenement"]
                touchees = [(sid, sl) for sid, (r, sl) in self.resa.items() if r == ev["salle"] and slot_jour(sl) == ev["jour"]]
                for sid, _ in touchees:
                    self.resa.pop(sid)
        if t == "imprevu":
            ctx = self.ctx
            if ctx.arch == "p2p":
                for sid, sl in touchees:
                    ctx.lancer(ctx.envoyer(self.id, ctx.scn.soutenance(sid).tuteur, "salle_annulee", {"soutenance": sid, "slot": sl}))
            else:
                ctx.lancer(ctx.envoyer(self.id, "orchestrateur", "signalement_imprevu", {
                    "type": "salle_fermee", "salle": ev["salle"], "jour": ev["jour"], "soutenances": [s for s, _ in touchees],
                    "detail": f"{self._nom(ev['salle'])} fermée {ev['jour']}, {len(touchees)} soutenance(s) à reloger"}))
            return _rep("ack", self.id, de)
        return _rep("erreur", self.id, de, {"motif": f"type inconnu {t}"})


# =====================================================================================================================
# Orchestrateur (responsable des soutenances)
# =====================================================================================================================


def _jours_changes(avant: dict[str, list[dict]], apres: dict[str, list[dict]]) -> set[str]:
    """Les journées où la part d'au moins un enseignant a changé (ajout, retrait ou déplacement)."""
    return {slot_jour(x["slot"]) for p in apres for x in [*avant.get(p, []), *apres[p]]
            if x not in avant.get(p, []) or x not in apres[p]}


class OrchestrateurAgent:
    id = "orchestrateur"

    def __init__(self, ctx: Ctx):
        self.ctx = ctx
        self.vue: Scenario | None = None  # ce que l'orchestrateur sait (uniquement par les messages reçus)
        self.plan = Planning()
        self.interdits: set[tuple[str, str]] = set()
        self.objections: list[str] = []
        self.verrou = asyncio.Lock()

    async def recevoir(self, msg: dict[str, Any]) -> dict[str, Any]:
        t, de, c = msg.get("type"), msg.get("de", "?"), msg.get("contenu", {})
        if t == "demarrer":
            self.ctx.lancer(self._organiser())
        elif t == "signalement_imprevu":
            self.ctx.lancer(self._reagir(c))
        return _rep("ack", self.id, de)

    def _part(self, pid: str, jours: set[str] | None = None) -> list[dict]:
        out = []
        for sid, a in self.plan.affectations.items():
            if pid in a.jury:
                out.append({"soutenance": sid, "slot": a.slot, "role": "jure"})
            elif self.vue.soutenance(sid).tuteur == pid:
                out.append({"soutenance": sid, "slot": a.slot, "role": "tuteur"})
        out = [x for x in out if jours is None or slot_jour(x["slot"]) in jours]
        return sorted(out, key=lambda x: (x["slot"], x["soutenance"]))

    def _proposition(self, pid: str, tour: int, jours: set[str] | None) -> dict:
        """Ce que l'enseignant doit relire. Après un imprévu (jours donnés), seulement les journées touchées : le reste
        de sa semaine ne change pas, inutile de le faire relire au modèle."""
        c = {"tour": tour, "part": self._part(pid, jours)}
        if jours is not None:
            c["jours"] = sorted(jours)
            c["total_jurys"] = sum(1 for x in self._part(pid) if x["role"] == "jure")
        return c

    async def _organiser(self) -> None:
        ctx = self.ctx
        async with self.verrou:
            profs = [p.id for p in ctx.scn.profs]
            infos = await asyncio.gather(*(ctx.envoyer(self.id, p, "demande_infos") for p in profs))
            etat = await ctx.envoyer(self.id, "salles", "etat_salles")
            vue = ctx.scn.model_copy(deep=True)  # structure (soutenances, salles, créneaux) connue de l'école
            for p, r in zip(vue.profs, infos):
                c = r["contenu"]
                p.indisponibilites = [sl for sl in vue.slots if sl not in set(c["disponibilites"])]
                p.expertises, p.max_jurys = c["expertises"], c["max_jurys"]
                p.preferences = Preferences.model_validate(c["preferences"])
                p.notes = []  # les notes privées ne sortent jamais de l'agent de l'enseignant
            vue.fermetures = etat["contenu"].get("fermetures", [])
            self.vue = vue
            await self._planifier([s.id for s in vue.soutenances])
            await self._concerter(profs)
            await self._finaliser(profs)

    async def _planifier(self, sids: list[str], passes: int = 3, escalader: bool = True) -> list[str]:
        """Planifie par lots, des soutenances les plus contraintes aux moins contraintes.

        Les options sont recalculées après chaque lot (elles tiennent compte de ce qui vient d'être placé). Une
        soutenance proposée `passes` fois sans pouvoir être placée, ou qui n'a plus aucune option, n'est pas placée.
        Renvoie les soutenances non placées (escaladées si `escalader`)."""
        ctx, vue = self.ctx, self.vue
        restants = [s for s in sids if s not in self.plan.affectations]
        essais: Counter = Counter()
        echecs: list[str] = []
        while restants:
            options, nb_faisables = {}, {}
            for sid in restants:
                nb_faisables[sid] = len(options_soutenance(vue, self.plan, sid, self.interdits))
                opts = options_soutenance(vue, self.plan, sid, self.interdits, limite=4)
                if opts:
                    options[sid] = [{"lettre": string.ascii_lowercase[i], "jury": o.jury, "slot": o.slot} for i, o in enumerate(opts)]
            echecs += [sid for sid in restants if sid not in options]
            if not options:
                break
            lot = sorted(options, key=lambda x: (nb_faisables[x], x))[:TAILLE_LOT]
            options = {sid: options[sid] for sid in lot}
            charges = Counter(j for a in self.plan.affectations.values() for j in a.jury)
            occupes: dict[str, list[str]] = {}
            for sid, a in self.plan.affectations.items():
                for p in [*a.jury, vue.soutenance(sid).tuteur]:
                    occupes.setdefault(p, []).append(a.slot)
            q, schema, defaut, valider = prompts.planifier(vue, options, dict(charges), self.objections, occupes)
            rep, _ = await ctx.llm.decider(ctx.bus, self.id, "planifier", prompts.systeme_orchestrateur(len(vue.salles)),
                                           q, schema, defaut, valider)
            choisis = {a["soutenance"]: a["option"] for a in rep.get("affectations", [])}
            # le code applique les choix (soutenances les plus contraintes d'abord) et écarte ceux qui créent un conflit
            for sid in lot:
                o = next((o for o in options[sid] if o["lettre"] == choisis.get(sid)), None)
                if o is None:
                    continue
                a = Affectation(soutenance=sid, jury=o["jury"], slot=o["slot"])
                libres = salles_libres(vue, self.plan, a.slot)
                if problemes_affectation(vue, self.plan, a, verifier_salle=False) or not libres:
                    continue
                a.salle = libres[0]
                self.plan.ajouter(a)
                ctx.plan_ajout(a, self.id, "planification")
            en_conflit = [sid for sid in lot if sid not in self.plan.affectations]
            essais.update(en_conflit)
            echecs += [sid for sid in en_conflit if essais[sid] >= passes]
            restants = [s for s in sids if s not in self.plan.affectations and s not in echecs]
            if en_conflit and restants:
                ctx.bus.emit("phase", nom="correction",
                             detail=f"{len(en_conflit)} soutenance(s) en conflit : l'orchestrateur les replanifie")
        echecs = [s for s in dict.fromkeys(echecs) if s not in self.plan.affectations]
        if escalader:
            for sid in list(echecs):
                if await self._assouplir(sid) and not await self._planifier([sid], escalader=False):
                    echecs.remove(sid)
                elif self._reparer(sid):
                    echecs.remove(sid)
                else:
                    ctx.escalade(sid, self.id, "aucune option sans conflit, même en déplaçant une autre soutenance")
        return echecs

    async def _assouplir(self, sid: str) -> bool:
        """Dernier recours : demander aux enseignants qui pourraient juger s'ils peuvent se libérer à un créneau où
        leur agenda officiel les dit indisponibles. Renvoie True si au moins un créneau a été libéré."""
        ctx, vue = self.ctx, self.vue
        if not ctx.assouplir:
            return False
        s = vue.soutenance(sid)
        occ = {p: set() for p in (q.id for q in vue.profs)}
        for x, a in self.plan.affectations.items():
            for p in [*a.jury, vue.soutenance(x).tuteur]:
                occ[p].add(a.slot)
        tut = vue.prof(s.tuteur)
        creneaux = [sl for sl in vue.slots if s.accepte(sl) and sl not in tut.indisponibilites and sl not in occ[tut.id]
                    and salles_libres(vue, self.plan, sl)]
        charges = Counter(j for a in self.plan.affectations.values() for j in a.jury)
        cibles = [p.id for p in vue.profs if p.id != s.tuteur and (p.id, sid) not in self.interdits
                  and charges[p.id] < p.max_jurys and any(sl in p.indisponibilites for sl in creneaux)]
        if not creneaux or not cibles:
            return False
        ctx.bus.emit("phase", nom="dernier recours", soutenance=sid,
                     detail=f"aucun jury possible pour {sid} : l'orchestrateur demande qui peut se libérer")
        reps = await asyncio.gather(*(ctx.envoyer(self.id, p, "demande_assouplissement",
                                                  {"soutenance": s.model_dump(), "creneaux": creneaux}) for p in cibles))
        ok = False
        for r in reps:
            liberes = r["contenu"].get("creneaux", []) if r["type"] == "assouplissement" else []
            if liberes:
                p = vue.prof(r["de"])
                p.indisponibilites = [sl for sl in p.indisponibilites if sl not in liberes]
                ok = True
        return ok

    def _reparer(self, sid: str) -> bool:
        """Vue globale : déplacer une soutenance déjà placée pour libérer la place d'une soutenance bloquée."""
        ctx, vue, plan = self.ctx, self.vue, self.plan

        def poser(a: Affectation) -> bool:
            libres = salles_libres(vue, plan, a.slot)
            if problemes_affectation(vue, plan, a, verifier_salle=False) or not libres:
                return False
            a.salle = libres[0]
            plan.ajouter(a)
            return True

        for xid, ax in sorted(plan.affectations.items()):
            plan.retirer(xid)
            for o in options_soutenance(vue, plan, sid, self.interdits):
                if not poser(o):
                    continue
                for b in options_soutenance(vue, plan, xid, self.interdits):
                    if b.slot == ax.slot and b.jury == ax.jury:
                        continue
                    if poser(b):
                        ctx.bus.emit("phase", nom="réparation", detail=f"{xid} déplacée pour libérer la place de {sid}")
                        ctx.plan_retrait(xid, self.id, f"déplacée pour libérer la place de {sid}")
                        ctx.plan_ajout(b, self.id, f"réparation : déplacée pour placer {sid}")
                        ctx.plan_ajout(o, self.id, "réparation (vue globale)")
                        ctx.reparations += 1
                        return True
                plan.retirer(sid)
            plan.ajouter(ax)
        return False

    async def _concerter(self, a_consulter: list[str], jours: set[str] | None = None) -> None:
        """jours : après un imprévu, les seules journées à faire relire (None : toute la semaine)."""
        ctx = self.ctx
        jours = set(jours) if jours is not None else None
        for tour in range(1, MAX_TOURS + 1):
            a_consulter = [p for p in a_consulter if self._part(p, jours)]
            if not a_consulter:
                return
            avant = {p.id: self._part(p.id) for p in self.vue.profs}
            avis = await asyncio.gather(*(ctx.envoyer(self.id, p, "proposition", self._proposition(p, tour, jours))
                                          for p in a_consulter))
            objections = [(r["de"], o) for r in avis if not r["contenu"].get("accepte") for o in r["contenu"].get("objections", [])]
            if not objections:
                return
            if tour == MAX_TOURS:
                ctx.bus.emit("phase", nom="arbitrage", detail=f"{len(objections)} objection(s) restantes après {MAX_TOURS} tours : l'orchestrateur tranche")
                for pid, o in objections:  # un jury déclaré impossible n'est jamais imposé
                    sid = next((s for s, a in self.plan.affectations.items() if pid in a.jury and a.slot == o.get("creneau")), None)
                    if sid and (o.get("impossible") or o.get("portee") == "soutenance"):
                        self.plan.retirer(sid)
                        ctx.plan_retrait(sid, self.id, f"objection de {ctx.nom(pid)} : jury impossible")
                        ctx.escalade(sid, self.id, "aucun jury possible une fois les objections prises en compte")
                return
            touchees: dict[str, Affectation] = {}
            impossibles: set[str] = set()
            for pid, o in objections:
                sl = o.get("creneau")
                sid = next((s for s, a in self.plan.affectations.items() if pid in a.jury and a.slot == sl), None)
                if sid is None:
                    continue
                portee = o.get("portee") if o.get("portee") in prompts.PORTEES else "creneau"
                if portee == "soutenance":
                    self.interdits.add((pid, sid))
                    self.objections.append(f"{ctx.nom(pid)} ne peut pas juger {sid} : {o.get('motif', '')}")
                else:
                    zone = {"creneau": [sl], "demi_journee": [x for x in self.vue.slots if demi_journee(x) == demi_journee(sl)],
                            "journee": [x for x in self.vue.slots if slot_jour(x) == slot_jour(sl)]}[portee]
                    self.interdits |= {(pid, x) for x in zone}
                    quand = slot_label(sl) if portee == "creneau" else (
                        f"le {slot_jour(sl)} {'matin' if demi_journee(sl).endswith('am') else 'après-midi'}"
                        if portee == "demi_journee" else f"le {slot_jour(sl)}")
                    self.objections.append(f"{ctx.nom(pid)} ne veut pas de jury {quand} : {o.get('motif', '')}")
                impossible = bool(o.get("impossible")) or portee == "soutenance"
                if impossible:
                    impossibles.add(sid)
                a = self.plan.retirer(sid)
                if not options_soutenance(self.vue, self.plan, sid, self.interdits, limite=1) and impossible:
                    await self._assouplir(sid)
                if not options_soutenance(self.vue, self.plan, sid, self.interdits, limite=1):
                    if impossible:  # jury impossible en réalité : on ne le maintient pas
                        ctx.plan_retrait(sid, self.id, f"objection de {ctx.nom(pid)} : jury impossible")
                        ctx.escalade(sid, self.id, "aucun jury possible une fois les objections prises en compte")
                        continue
                    self.plan.ajouter(a)  # aucune autre solution : l'orchestrateur maintient ce jury
                    ctx.bus.emit("phase", nom="maintien", detail=f"{sid} : objection de {ctx.nom(pid)} notée, mais aucune "
                                 "autre solution sans conflit : l'orchestrateur maintient ce jury")
                    continue
                ctx.plan_retrait(sid, self.id, f"objection de {ctx.nom(pid)}")
                touchees[sid] = a
            for sid in await self._planifier(list(touchees), escalader=False):
                a = touchees[sid]
                if sid in impossibles:
                    if not (await self._assouplir(sid) and not await self._planifier([sid], escalader=False)):
                        ctx.escalade(sid, self.id, "aucun jury possible une fois les objections prises en compte")
                elif not problemes_affectation(self.vue, self.plan, a, verifier_salle=False) and salles_libres(self.vue, self.plan, a.slot):
                    a.salle = salles_libres(self.vue, self.plan, a.slot)[0]
                    self.plan.ajouter(a)  # le remplacement a échoué : retour au jury d'origine
                    ctx.plan_ajout(a, self.id, "objection non satisfaite : jury d'origine maintenu")
                elif not self._reparer(sid):
                    ctx.escalade(sid, self.id, "aucune option sans conflit après objection")
            apres = {p.id: self._part(p.id) for p in self.vue.profs}
            if jours is not None:  # une soutenance replanifiée peut changer de jour : ce jour-là est à relire aussi
                jours |= _jours_changes(avant, apres)
            a_consulter = sorted({p for p in apres if apres[p] != avant[p]} | {pid for pid, _ in objections})

    async def _finaliser(self, profs: list[str]) -> None:
        ctx = self.ctx
        aff = [{"soutenance": sid, "slot": a.slot, "salle": a.salle} for sid, a in sorted(self.plan.affectations.items())]
        r = await ctx.envoyer(self.id, "salles", "reservation_lot", {"affectations": aff})
        for sid, salle in r["contenu"].get("salles", {}).items():
            a = self.plan.affectations.get(sid)
            if a and salle and salle != a.salle:
                a.salle = salle
                ctx.plan_ajout(a, self.id, "salle confirmée")
        await asyncio.gather(*(ctx.envoyer(self.id, p, "planning_final", {"part": self._part(p)}) for p in profs))

    async def _reagir(self, c: dict) -> None:
        ctx = self.ctx
        async with self.verrou:
            vue = self.vue
            touchees: list[str] = []
            if c["type"] == "prof_malade":
                p = vue.prof(c["prof"])
                p.indisponibilites = sorted(set(p.indisponibilites) | set(c["indisponibles"]))
                touchees = [sid for sid in c["soutenances"] if sid in self.plan.affectations]
            elif c["type"] == "salle_fermee":
                vue.fermetures = sorted(set(vue.fermetures) | {f"{c['salle']}@{c['jour']}"})
                for sid in c["soutenances"]:
                    a = self.plan.affectations.get(sid)
                    if not a:
                        continue
                    self.plan.retirer(sid)
                    libres = salles_libres(vue, self.plan, a.slot)
                    if libres:  # simple changement de salle, rien à renégocier
                        a.salle = libres[0]
                        self.plan.ajouter(a)
                        ctx.plan_ajout(a, self.id, "changement de salle")
                    else:
                        self.plan.ajouter(a)
                        touchees.append(sid)
            elif c["type"] == "soutenance_ajoutee":
                s = Soutenance.model_validate(c["soutenance"])
                if all(x.id != s.id for x in vue.soutenances):
                    vue.soutenances.append(s)
            avant = {p.id: self._part(p.id) for p in vue.profs}
            for sid in touchees:
                a = self.plan.retirer(sid)
                ctx.plan_retrait(sid, self.id, c.get("detail", "imprévu"))
                for j in a.jury:
                    if j != c.get("prof"):
                        await ctx.envoyer(self.id, j, "annulation", {"soutenance": sid})
            a_placer = touchees + ([c["soutenance"]["id"]] if c["type"] == "soutenance_ajoutee" else [])
            if a_placer:
                await self._planifier(a_placer)
            apres = {p.id: self._part(p.id) for p in vue.profs}
            changes = sorted(p for p in apres if apres[p] != avant[p])
            if changes:
                await self._concerter(changes, _jours_changes(avant, apres))
                apres = {p.id: self._part(p.id) for p in vue.profs}
                changes = sorted(p for p in apres if apres[p] != avant[p])
            await self._finaliser(changes)
