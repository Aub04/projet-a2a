"""Faux runner pour développer et tester l'interface sans le moteur réel.

Il respecte le même contrat que `jurys_a2a.runner` (catalogue, charger_scenario, Controle, executer, RUNS_DIR) et
produit des événements réalistes (agents, messages A2A, décisions LLM, planning, mesures). Le planning simulé est
construit avec les vraies règles du domaine, donc les mesures affichées sont cohérentes. Aucun agent A2A n'est lancé :
c'est une simulation, marquée comme telle dans `resultat.json` (`simulation: true`).
"""

from __future__ import annotations

import asyncio
import functools
import json
import random
from pathlib import Path

from jurys_a2a.bus import Bus
from jurys_a2a.domain.generator import generer
from jurys_a2a.domain.models import (
    Affectation,
    DOMAINES_LABEL,
    Evenement,
    Planning,
    Scenario,
    appliquer_evenement,
    slot_jour,
    slot_label,
)
from jurys_a2a.domain.rules import (charges, metriques, occupations, options_soutenance, prof_libre, problemes_affectation,
                                    salles_libres)

ROOT = Path(__file__).resolve().parents[3]
RUNS_DIR = ROOT / "runs"
SIMULATION = True


class Controle:
    def __init__(self) -> None:
        self.imprevus: asyncio.Queue = asyncio.Queue()


@functools.lru_cache(maxsize=1)
def _scenarios() -> dict[str, tuple[str, Scenario]]:
    out: dict[str, tuple[str, Scenario]] = {}
    base = ROOT / "data" / "scenarios"
    for split in ("demo", "dev", "test"):
        d = base / split
        if d.exists():
            for f in sorted(d.glob("*.json")):
                try:
                    scn = Scenario.model_validate_json(f.read_text(encoding="utf-8"))
                except Exception:  # noqa: BLE001
                    continue
                out[scn.id] = (split, scn)
    if not any(s == "demo" for s, _ in out.values()):
        scn, _ = generer(7, "serre", n_soutenances=12, prefixe="demo")
        scn.id, scn.titre = "demo_simulation", "Session vitrine (simulation de l'interface)"
        out[scn.id] = ("demo", scn)
    if not any(s == "dev" for s, _ in out.values()):
        for seed, diff in [(100, "facile"), (101, "serre"), (102, "tres_serre")]:
            scn, _ = generer(seed, diff, prefixe="dev")
            out[scn.id] = ("dev", scn)
    return out


def catalogue() -> list[dict]:
    return [{"id": sid, "titre": scn.titre, "difficulte": scn.difficulte, "split": split,
             "nb_profs": len(scn.profs), "nb_soutenances": len(scn.soutenances)}
            for sid, (split, scn) in _scenarios().items()]


def charger_scenario(sid: str) -> Scenario:
    try:
        return _scenarios()[sid][1].model_copy(deep=True)
    except KeyError:
        raise KeyError(f"scénario inconnu : {sid}") from None


# --- simulation ----------------------------------------------------------------------------------------------


class _Sim:
    def __init__(self, scn: Scenario, arch: str, llm_mode: str, bus: Bus, graine: int):
        self.scn = scn
        self.arch = arch
        self.bus = bus
        self.rng = random.Random(graine)
        self.rapide = llm_mode == "faux"
        self.plan = Planning()
        self.mid = 0
        self.lid = 0
        self.optimum = None

    def nom(self, pid: str) -> str:
        try:
            return self.scn.prof(pid).nom
        except StopIteration:
            return {"orchestrateur": "l'orchestrateur", "salles": "le service des salles"}.get(pid, pid)

    async def pause(self, a: float, b: float) -> None:
        k = 0.12 if self.rapide else 1.0
        await asyncio.sleep(self.rng.uniform(a, b) * k)

    def msg(self, de: str, a: str, type_: str, contenu: dict, resume: str, reponse_a: str | None = None,
            compte: bool = True) -> str:
        self.mid += 1
        mid = f"m{self.mid}"
        self.bus.emit("message", id=mid, de=de, a=a, type=type_, contenu=contenu, resume=resume,
                      reponse_a=reponse_a, compte=compte)
        return mid

    async def llm(self, agent: str, decision: str, question: str, reponse: dict, reflexion: bool = False) -> None:
        self.lid += 1
        lid = f"llm{self.lid}"
        self.bus.emit("llm_start", id=lid, agent=agent, decision=decision, reflexion_activee=reflexion)
        await self.pause(1.2, 3.0) if not reflexion else await self.pause(3.0, 7.0)
        tin, tout = self.rng.randint(450, 900), self.rng.randint(40, 160) + (self.rng.randint(300, 900) if reflexion else 0)
        self.bus.emit("llm", id=lid, agent=agent, decision=decision, reflexion_activee=reflexion,
                      systeme=f"Tu es l'agent IA de {self.nom(agent)} (simulation de l'interface).",
                      question=question,
                      reflexion=("Je regarde les préférences du profil, puis les options faisables proposées par le code. "
                                 "Aucune option n'est en conflit, je choisis la plus cohérente avec le profil.") if reflexion else "",
                      reponse=reponse, duree_s=round(self.rng.uniform(1.5, 4.0) * (3 if reflexion else 1), 2),
                      tokens_entree=tin, tokens_sortie=tout, erreur=None, repli=False)

    def mesurer(self) -> None:
        m = metriques(self.scn, self.plan)
        c = self.bus.counters
        self.bus.emit("metriques", placees=m["placees"], soutenances=m["soutenances"], taux_placement=m["taux_placement"],
                      violations=m["violations"], score_preferences=m["score_preferences"], ecart_charge=m["ecart_charge"],
                      messages=c["messages"], appels_llm=c["appels_llm"], tokens=c["tokens"],
                      duree_llm_s=c["duree_llm_s"], revele_creneaux=len(self.bus.revele["creneaux"]),
                      revele_preferences=len(self.bus.revele["preferences"]), revele_expositions=self.bus.expositions, duree_s=self.bus.now(),
                      optimum_placees=self.optimum)

    def ajouter(self, a: Affectation, par: str, raison: str = "") -> None:
        if a.salle is None:
            libres = salles_libres(self.scn, self.plan, a.slot, sauf=a.soutenance)
            a.salle = libres[0] if libres else None
        self.plan.ajouter(a)
        self.bus.emit("planning", action="ajout", affectation=a.model_dump(), par=par, raison=raison)
        self.mesurer()

    def retirer(self, sid: str, par: str, raison: str) -> None:
        a = self.plan.retirer(sid)
        if a:
            self.bus.emit("planning", action="retrait", affectation=a.model_dump(), par=par, raison=raison)
            self.mesurer()

    def creneaux_possibles(self, pid: str, sid: str) -> list[str]:
        s = self.scn.soutenance(sid)
        if pid == s.tuteur or charges(self.plan)[pid] >= self.scn.prof(pid).max_jurys:
            return []
        occ = occupations(self.scn, self.plan)
        return [sl for sl in self.scn.slots if prof_libre(self.scn, pid, sl, occ)]

    # --- pair-à-pair -----------------------------------------------------------------------------------------

    async def p2p_placer(self, sid: str) -> None:
        s = self.scn.soutenance(sid)
        tut = s.tuteur
        autres = [p.id for p in self.scn.profs if p.id != tut]
        dom = DOMAINES_LABEL.get(s.domaine, s.domaine)

        async def candidature(pid: str) -> None:
            mid = self.msg(tut, pid, "appel_candidatures", {"soutenance": sid, "domaine": s.domaine},
                           f"{self.nom(tut)} cherche un juré pour {sid} ({s.etudiant}, {dom}).")
            await self.pause(0.05, 0.3)
            cr = self.creneaux_possibles(pid, sid)
            if not cr:
                self.msg(pid, tut, "declin", {"soutenance": sid, "motif": "aucun créneau faisable"},
                         f"{self.nom(pid)} décline : aucun créneau faisable.", reponse_a=mid)
                return
            choix = cr[:3]
            self.bus.reveler(pid, creneaux=choix)
            await self.llm(pid, "candidature", f"Appel à candidatures pour {sid} ({dom}). Créneaux faisables : {', '.join(cr[:8])}.",
                           {"candidat": True, "creneaux": choix, "motif": "créneaux compatibles avec mes préférences"})
            self.msg(pid, tut, "candidature", {"soutenance": sid, "creneaux": choix},
                     f"{self.nom(pid)} se propose pour {sid} : {', '.join(slot_label(c) for c in choix)}.", reponse_a=mid)

        await asyncio.gather(*(candidature(p) for p in autres))
        options = options_soutenance(self.scn, self.plan, sid, limite=4)
        if not options:
            self.bus.emit("phase", nom="Escalade", detail=f"{sid} : aucune combinaison possible, soutenance non placée")
            return
        if len(options) > 1:
            await self.llm(tut, "choix_jury", f"Choisis le jury de {sid} parmi {len(options)} options faisables.",
                           {"option": "o1", "motif": "meilleure expertise et charge la mieux répartie"})
        for i, opt in enumerate(options):
            mid = self.msg(tut, "salles", "reservation_salle", {"soutenance": sid, "slot": opt.slot},
                           f"{self.nom(tut)} demande une salle pour {sid} le {slot_label(opt.slot)}.")
            await self.pause(0.05, 0.2)
            libres = salles_libres(self.scn, self.plan, opt.slot, sauf=sid)
            if not libres:
                self.msg("salles", tut, "salle_indisponible", {"slot": opt.slot},
                         f"Plus de salle libre le {slot_label(opt.slot)}.", reponse_a=mid)
                continue
            salle = libres[0]
            self.msg("salles", tut, "salle_reservee", {"slot": opt.slot, "salle": salle},
                     f"Salle {salle} réservée pour {sid} le {slot_label(opt.slot)}.", reponse_a=mid)
            refus = i == 0 and self.rng.random() < 0.12 and len(options) > 1
            ok = True
            for j, pid in enumerate(opt.jury):
                mid = self.msg(tut, pid, "attribution", {"soutenance": sid, "slot": opt.slot},
                               f"{self.nom(tut)} attribue à {self.nom(pid)} le jury de {sid} ({slot_label(opt.slot)}).")
                await self.pause(0.05, 0.25)
                aff = Affectation(soutenance=sid, jury=opt.jury, slot=opt.slot, salle=salle)
                pris = bool(problemes_affectation(self.scn, self.plan, aff))  # un autre tuteur a pu passer avant
                if (refus and j == 1) or pris:
                    self.msg(pid, tut, "refus", {"soutenance": sid, "motif": "créneau pris entre-temps"},
                             f"{self.nom(pid)} refuse : le créneau a été pris entre-temps par un autre jury.", reponse_a=mid)
                    ok = False
                    break
                else:
                    self.msg(pid, tut, "acceptation", {"soutenance": sid},
                             f"{self.nom(pid)} confirme le jury de {sid}.", reponse_a=mid)
            if ok and not problemes_affectation(self.scn, self.plan, Affectation(soutenance=sid, jury=opt.jury, slot=opt.slot, salle=salle)):
                self.ajouter(Affectation(soutenance=sid, jury=opt.jury, slot=opt.slot, salle=salle), par=tut,
                             raison="jury confirmé par les deux jurés")
                return
            self.msg(tut, opt.jury[0], "annulation", {"soutenance": sid}, f"{self.nom(tut)} annule l'attribution de {sid}.")
            self.msg(tut, "salles", "liberation_salle", {"slot": opt.slot, "salle": salle},
                     f"{self.nom(tut)} libère la salle {salle}.")
        self.bus.emit("phase", nom="Escalade", detail=f"{sid} n'a pas pu être placée")

    async def p2p(self, sids: list[str]) -> None:
        par_tuteur: dict[str, list[str]] = {}
        for sid in sids:
            par_tuteur.setdefault(self.scn.soutenance(sid).tuteur, []).append(sid)

        async def tuteur(ts: list[str]) -> None:
            for sid in ts:
                await self.p2p_placer(sid)

        await asyncio.gather(*(tuteur(ts) for ts in par_tuteur.values()))

    # --- orchestrateur ---------------------------------------------------------------------------------------

    async def orchestrateur(self, sids: list[str], premiere: bool = True) -> None:
        if premiere:
            async def infos(pid: str) -> None:
                mid = self.msg("orchestrateur", pid, "demande_infos", {}, f"L'orchestrateur demande ses disponibilités à {self.nom(pid)}.")
                await self.pause(0.05, 0.3)
                p = self.scn.prof(pid)
                libres = [sl for sl in self.scn.slots if sl not in p.indisponibilites]
                self.bus.reveler(pid, creneaux=libres, preferences=p.preferences.textes())
                self.msg(pid, "orchestrateur", "infos", {"creneaux_libres": libres, "preferences": p.preferences.textes()},
                         f"{self.nom(pid)} transmet {len(libres)} créneaux libres et ses préférences.", reponse_a=mid)

            await asyncio.gather(*(infos(p.id) for p in self.scn.profs))
        await self.llm("orchestrateur", "planifier", f"Construis le planning de {len(sids)} soutenances à partir des options faisables.",
                       {"affectations": [{"soutenance": s, "option": "a"} for s in sids], "motif": "planning sans conflit"},
                       reflexion=True)
        for sid in sids:
            opts = options_soutenance(self.scn, self.plan, sid, limite=1)
            if opts:
                self.ajouter(opts[0], par="orchestrateur", raison="proposition de l'orchestrateur")
        concernes = sorted({p for a in self.plan.affectations.values() for p in a.jury})
        objecteur = self.rng.choice(concernes) if concernes and premiere else None

        async def revue(pid: str) -> None:
            mid = self.msg("orchestrateur", pid, "proposition", {"jurys": [a.soutenance for a in self.plan.affectations.values() if pid in a.jury]},
                           f"L'orchestrateur propose sa partie du planning à {self.nom(pid)}.")
            obj = pid == objecteur
            await self.llm(pid, "revue_planning", "Relis ta partie du planning proposé.",
                           {"accepte": not obj, "objections": [{"creneau": "mer-16", "motif": "préférence non respectée"}] if obj else []},
                           reflexion=True)
            self.msg(pid, "orchestrateur", "avis", {"accepte": not obj},
                     f"{self.nom(pid)} {'objecte : une préférence n est pas respectée' if obj else 'accepte la proposition'}.".replace("n est", "n'est"),
                     reponse_a=mid)

        await asyncio.gather(*(revue(p) for p in concernes))
        if objecteur:
            sid = next((a.soutenance for a in self.plan.affectations.values() if objecteur in a.jury), None)
            if sid:
                self.retirer(sid, par="orchestrateur", raison=f"objection de {self.nom(objecteur)}")
                await self.llm("orchestrateur", "planifier", f"Révise la place de {sid} après l'objection.",
                               {"affectations": [{"soutenance": sid, "option": "b"}], "motif": "objection prise en compte"},
                               reflexion=True)
                opts = [o for o in options_soutenance(self.scn, self.plan, sid, limite=6) if objecteur not in o.jury]
                if opts:
                    self.ajouter(opts[0], par="orchestrateur", raison="révision après objection")
        for p in self.scn.profs:
            self.msg("orchestrateur", p.id, "planning_final", {}, f"L'orchestrateur envoie le planning final à {self.nom(p.id)}.")
        await self.pause(0.05, 0.2)

    async def placer(self, sids: list[str], premiere: bool = True) -> None:
        if self.arch == "p2p":
            await self.p2p(sids)
        elif self.arch == "orchestrateur":
            await self.orchestrateur(sids, premiere)
        else:
            for sid in sids:
                opts = options_soutenance(self.scn, self.plan, sid, limite=1)
                if opts:
                    self.ajouter(opts[0], par=self.arch, raison="algorithme de référence")
                await self.pause(0.01, 0.05)

    async def imprevu(self, ev: Evenement) -> None:
        self.bus.emit("imprevu", evenement=ev.model_dump())
        self.bus.emit("phase", nom="Imprévu", detail=ev.description or ev.type)
        self.msg("systeme", ev.prof or (ev.soutenance.tuteur if ev.soutenance else "salles"), "imprevu", ev.model_dump(),
                 f"Le système annonce l'imprévu : {ev.description or ev.type}.", compte=False)
        self.scn = appliquer_evenement(self.scn, ev)
        touchees = []
        for sid, a in list(self.plan.affectations.items()):
            tut = self.scn.soutenance(sid).tuteur
            if ev.type == "prof_malade" and slot_jour(a.slot) == ev.jour and (ev.prof in a.jury or ev.prof == tut):
                touchees.append(sid)
            elif ev.type == "salle_fermee" and a.salle == ev.salle and slot_jour(a.slot) == ev.jour:
                touchees.append(sid)
        for sid in touchees:
            if ev.type == "prof_malade" and self.arch == "p2p":
                self.msg(ev.prof, self.scn.soutenance(sid).tuteur, "desistement", {"soutenance": sid},
                         f"{self.nom(ev.prof)} se désiste du jury de {sid} (malade).")
            elif self.arch == "orchestrateur":
                self.msg(ev.prof or "salles", "orchestrateur", "signalement_imprevu", {"soutenance": sid},
                         f"L'orchestrateur est prévenu que {sid} est touchée par l'imprévu.")
            self.retirer(sid, par="systeme", raison=ev.description or ev.type)
        nouvelles = [ev.soutenance.id] if ev.type == "soutenance_ajoutee" and ev.soutenance else []
        await self.placer(touchees + nouvelles, premiere=False)
        self.mesurer()


async def executer(scn: Scenario, arch: str, llm_mode: str, bus: Bus, controle: Controle | None = None,
                   imprevus: str = "manuel", graine: int = 42) -> dict:
    sim = _Sim(scn, arch, llm_mode, bus, graine)
    try:
        from jurys_a2a.domain.reference import solveur

        plan_opt, _ = await asyncio.to_thread(solveur, scn, 10.0)
        sim.optimum = len(plan_opt.affectations)
    except Exception:  # noqa: BLE001
        sim.optimum = None
    bus.emit("run_start", run_id=bus.run_id, arch=arch, mode=llm_mode, modele="simulation", scenario=scn.model_dump(),
             simulation=True)
    agents = [{"id": p.id, "nom": p.nom, "role": "prof", "url": f"http://127.0.0.1:{9101 + i}"} for i, p in enumerate(scn.profs)]
    if arch == "orchestrateur":
        agents.append({"id": "orchestrateur", "nom": "Orchestrateur", "role": "orchestrateur", "url": "http://127.0.0.1:9100"})
    if arch in ("p2p", "orchestrateur"):
        agents.append({"id": "salles", "nom": "Service des salles", "role": "salles", "url": "http://127.0.0.1:9099"})
    bus.emit("agents", agents=agents)
    sim.mesurer()
    bus.emit("phase", nom="Planification initiale", detail=f"{len(scn.soutenances)} soutenances à placer")
    await sim.placer([s.id for s in scn.soutenances])
    sim.mesurer()
    if imprevus == "auto":
        for ev in scn.evenements:
            await sim.imprevu(ev)
    elif imprevus == "manuel" and controle is not None:
        bus.emit("phase", nom="En attente d'imprévus", detail="Planification initiale terminée : déclenchez un imprévu ou terminez")
        while True:
            ev = await controle.imprevus.get()
            if ev is None:
                break
            await sim.imprevu(ev)
            bus.emit("phase", nom="En attente d'imprévus", detail="Imprévu traité : déclenchez-en un autre ou terminez")
    m = metriques(sim.scn, sim.plan)
    resultat = {"run_id": bus.run_id, "arch": arch, "llm": llm_mode, "simulation": True,
                "scenario": scn.id, "titre": scn.titre, "difficulte": scn.difficulte, "erreur": None,
                "final": {**{k: v for k, v in m.items() if k != "detail_violations"}, **bus.counters,
                              "revele_creneaux": len(bus.revele["creneaux"]), "revele_preferences": len(bus.revele["preferences"]),
                              "duree_s": bus.now(), "optimum_placees": sim.optimum},
                "planning": sim.plan.model_dump()}
    bus.emit("phase", nom="Terminé", detail=f"{m['placees']}/{m['soutenances']} soutenances placées")
    bus.emit("run_end", resultat=resultat)
    if bus.out_dir:
        (bus.out_dir / "resultat.json").write_text(json.dumps(resultat, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    bus.close()
    return resultat
