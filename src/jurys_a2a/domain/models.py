"""Modèle de données : enseignants, soutenances, créneaux, salles, imprévus, planning."""

from __future__ import annotations

import unicodedata
from typing import Literal

from pydantic import BaseModel, Field

JOURS_LABEL = {"lun": "lundi", "mar": "mardi", "mer": "mercredi", "jeu": "jeudi", "ven": "vendredi"}
DOMAINES_LABEL = {
    "ia": "IA",
    "data": "data",
    "cyber": "cybersécurité",
    "reseaux": "réseaux",
    "web": "développement web",
    "embarque": "systèmes embarqués",
    "logiciel": "génie logiciel",
    "systemes": "systèmes et cloud",
}
EXPERT_MIN = 4  # niveau d'expertise (sur 5) à partir duquel un enseignant est « expert » du domaine


def slot_id(jour: str, heure: int) -> str:
    return f"{jour}-{heure:02d}"


def slot_jour(sid: str) -> str:
    return sid.split("-")[0]


def slot_heure(sid: str) -> int:
    return int(sid.split("-")[1])


def slot_label(sid: str) -> str:
    return f"{JOURS_LABEL.get(slot_jour(sid), slot_jour(sid))} {slot_heure(sid)}h"


def demi_journee(sid: str) -> str:
    """'mar-09' -> 'mar-am' ; 'mar-14' -> 'mar-pm'."""
    return f"{slot_jour(sid)}-{'am' if slot_heure(sid) < 12 else 'pm'}"


def demi_journee_label(dj: str) -> str:
    j, p = dj.split("-")
    return f"{JOURS_LABEL.get(j, j)} {'matin' if p == 'am' else 'après-midi'}"


class Preferences(BaseModel):
    """Préférences « souples » : elles ne rendent pas un planning invalide, mais sont mesurées."""

    matin: bool = False  # préfère les créneaux du matin
    eviter: list[str] = Field(default_factory=list)  # demi-journées à éviter, ex. ["mer-pm"]
    max_par_jour: int | None = None  # souhaite au plus N jurys par jour
    enchainer: bool = False  # préfère regrouper ses jurys sur peu de jours
    domaines_aimes: list[str] = Field(default_factory=list)  # sujets appréciés (non noté)

    def textes(self) -> list[str]:
        out = []
        if self.matin:
            out.append("préfère les créneaux du matin")
        for dj in self.eviter:
            out.append(f"évite le {demi_journee_label(dj)}")
        if self.max_par_jour:
            out.append(f"préfère ne pas faire plus de {self.max_par_jour} jurys dans la même journée")
        if self.enchainer:
            out.append("préfère enchaîner ses jurys sur une même journée pour libérer les autres jours")
        if self.domaines_aimes:
            out.append("aime juger les sujets de " + ", ".join(DOMAINES_LABEL.get(d, d) for d in self.domaines_aimes))
        return out

    def nb_criteres(self) -> int:
        return int(self.matin) + len(self.eviter) + int(bool(self.max_par_jour)) + int(self.enchainer)


def sans_accents(t: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", t.lower()) if unicodedata.category(c) != "Mn").strip()


class NotePrivee(BaseModel):
    """Information que seul l'agent de l'enseignant connaît, écrite en langage naturel (`texte`).

    Ni l'agenda officiel, ni l'orchestrateur, ni un solveur ne la voient : seul l'agent la lit, avec son LLM. Les
    autres champs en sont la traduction codée, CACHÉE aux agents LLM. Elle sert seulement à évaluer le résultat
    (contrainte respectée ou non) et au faux LLM, qui joue un lecteur parfait des notes pour tester la mécanique.
      - refus_etudiant : ne peut pas juger cet étudiant (conflit d'intérêts) ;
      - indispo_cachee : absent à ces créneaux, alors que l'agenda officiel le dit libre ;
      - deblocage : indisponible à ces créneaux dans l'agenda officiel, mais peut se libérer pour ces domaines en
        dernier recours.
    """

    texte: str
    type: Literal["refus_etudiant", "indispo_cachee", "deblocage"]
    etudiant: str | None = None
    creneaux: list[str] = Field(default_factory=list)
    domaines: list[str] = Field(default_factory=list)

    def concerne_etudiant(self, nom: str) -> bool:
        return self.type == "refus_etudiant" and bool(self.etudiant) and sans_accents(self.etudiant) in sans_accents(nom)


class Prof(BaseModel):
    id: str
    nom: str
    expertises: dict[str, int]  # domaine -> niveau 0..5
    max_jurys: int
    indisponibilites: list[str] = Field(default_factory=list)  # créneaux où l'enseignant n'est pas là (agenda officiel)
    preferences: Preferences = Field(default_factory=Preferences)
    bio: str = ""  # une phrase de personnalité, pour la démo
    notes: list[NotePrivee] = Field(default_factory=list)  # connues de son seul agent (voir NotePrivee)

    def niveau(self, domaine: str) -> int:
        return self.expertises.get(domaine, 0)

    def expert(self, domaine: str) -> bool:
        return self.niveau(domaine) >= EXPERT_MIN


class Soutenance(BaseModel):
    id: str
    etudiant: str
    sujet: str
    domaine: str
    tuteur: str  # id de l'enseignant tuteur : il assiste à la soutenance mais ne peut pas être juré
    jour: str | None = None  # jour imposé (soutenance demandée dans la démo) ; None = n'importe quel jour

    def accepte(self, slot: str) -> bool:
        """Le créneau respecte-t-il le jour imposé (s'il y en a un) ?"""
        return self.jour is None or slot_jour(slot) == self.jour


class Salle(BaseModel):
    id: str
    nom: str


class Evenement(BaseModel):
    id: str
    type: Literal["prof_malade", "salle_fermee", "soutenance_ajoutee"]
    prof: str | None = None
    jour: str | None = None
    salle: str | None = None
    soutenance: Soutenance | None = None
    description: str = ""


class Affectation(BaseModel):
    soutenance: str
    jury: list[str]  # deux enseignants, triés
    slot: str
    salle: str | None = None  # None tant que la salle n'est pas réservée (plan intermédiaire)


class Scenario(BaseModel):
    id: str
    titre: str
    description: str = ""
    difficulte: str = "demo"
    seed: int | None = None
    jours: list[str]
    heures: list[int]
    salles: list[Salle]
    profs: list[Prof]
    soutenances: list[Soutenance]
    evenements: list[Evenement] = Field(default_factory=list)
    fermetures: list[str] = Field(default_factory=list)  # "salle@jour" : salle fermée ce jour-là

    @property
    def slots(self) -> list[str]:
        return [slot_id(j, h) for j in self.jours for h in self.heures]

    def prof(self, pid: str) -> Prof:
        return next(p for p in self.profs if p.id == pid)

    def soutenance(self, sid: str) -> Soutenance:
        return next(s for s in self.soutenances if s.id == sid)

    def salle_ouverte(self, salle: str, slot: str) -> bool:
        return f"{salle}@{slot_jour(slot)}" not in self.fermetures

    def tutores(self, pid: str) -> list[str]:
        return [s.id for s in self.soutenances if s.tuteur == pid]


class Planning(BaseModel):
    affectations: dict[str, Affectation] = Field(default_factory=dict)

    def ajouter(self, a: Affectation) -> None:
        a.jury = sorted(a.jury)
        self.affectations[a.soutenance] = a

    def retirer(self, sid: str) -> Affectation | None:
        return self.affectations.pop(sid, None)

    def copie(self) -> "Planning":
        return Planning.model_validate(self.model_dump())


def appliquer_evenement(scn: Scenario, ev: Evenement) -> Scenario:
    """Renvoie une copie du scénario modifiée par l'imprévu (les agents reçoivent ensuite la version à jour)."""
    new = scn.model_copy(deep=True)
    if ev.type == "prof_malade":
        p = new.prof(ev.prof)
        p.indisponibilites = sorted(set(p.indisponibilites) | {slot_id(ev.jour, h) for h in new.heures})
    elif ev.type == "salle_fermee":
        new.fermetures = sorted(set(new.fermetures) | {f"{ev.salle}@{ev.jour}"})
    elif ev.type == "soutenance_ajoutee":
        if all(s.id != ev.soutenance.id for s in new.soutenances):
            new.soutenances.append(ev.soutenance.model_copy())
    return new
