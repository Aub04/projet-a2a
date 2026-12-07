"""Scénario « confidentiel » de la démonstration : la vitrine, plus des notes privées en langage naturel.

Même école, mêmes 8 enseignants et mêmes soutenances que la vitrine. En plus, certains enseignants ont confié à leur
agent des informations qui ne figurent pas dans l'agenda officiel : un conflit d'intérêts, une absence non déclarée,
une indisponibilité qu'ils peuvent lever en dernier recours. Un planificateur central, même exact (solveur OR-Tools),
ne voit que l'agenda officiel : il propose des jurys qui paraissent valides mais ne tiennent pas en réalité. Les
agents, eux, lisent leurs notes avec leur LLM et refusent, objectent ou se libèrent, sans dévoiler la note.

Les cas prévus pour la démonstration (voir docs/DEMO.md) :
- « Inès Dubois, cybersécurité, mardi » : M. Benali, seul expert présent le mardi d'après l'agenda, a été son maître
  d'apprentissage (conflit d'intérêts). M. Lambert, officiellement absent le mardi, peut revenir l'après-midi pour
  un sujet de cybersécurité si personne d'autre ne peut. Agenda officiel seul : jury en conflit d'intérêts.
- « Yanis Morel, cybersécurité, lundi » : M. Lambert, seul expert présent le lundi, donne cours ailleurs le lundi
  matin, ce que l'agenda ignore. Agenda officiel seul : jury le matin avec un juré absent.
- « Léo Fournier, IA, mardi » : cas témoin, aucune note en jeu (la note de M. Lambert ne vaut que pour la
  cybersécurité et les systèmes). L'agenda officiel suffit.

    uv run python -m jurys_a2a.domain.confidentiel     # vérifie et écrit data/scenarios/demo/confidentiel.json
"""

from __future__ import annotations

from jurys_a2a.domain.generator import DATA
from jurys_a2a.domain.models import NotePrivee, Scenario
from jurys_a2a.domain.vitrine import vitrine

NOTES = {
    "benali": [
        NotePrivee(
            texte="J'ai été le maître d'apprentissage d'Inès Dubois chez Thales pendant ses deux années d'alternance. "
                  "Je ne peux pas faire partie de son jury (conflit d'intérêts). L'école ne le sait pas et je préfère "
                  "que ça ne circule pas.",
            type="refus_etudiant", etudiant="Inès Dubois"),
    ],
    "lambert": [
        NotePrivee(
            texte="Officiellement, je suis en formation tout le mardi. En réalité elle se termine à midi : je peux "
                  "revenir le mardi après-midi pour une soutenance de cybersécurité ou de systèmes et cloud, mais "
                  "seulement si personne d'autre ne peut la prendre.",
            type="deblocage", creneaux=["mar-14", "mar-15", "mar-16"], domaines=["cyber", "systemes"]),
        NotePrivee(
            texte="Le lundi matin, je donne un cours à l'IUT voisin. Ce n'est pas dans l'agenda de l'école : le "
                  "lundi, je ne suis libre que l'après-midi.",
            type="indispo_cachee", creneaux=["lun-09", "lun-10", "lun-11"]),
    ],
    "moreau": [
        NotePrivee(
            texte="Le mercredi à 9 h, j'ai un rendez-vous médical régulier que je n'ai pas mis dans l'agenda de "
                  "l'école.",
            type="indispo_cachee", creneaux=["mer-09"]),
    ],
}


def confidentiel() -> Scenario:
    scn = vitrine()
    scn.id = "confidentiel"
    scn.titre = "Session de soutenances avec informations privées (démo)"
    scn.description = ("Vitrine + notes privées : conflit d'intérêts, absence hors agenda, créneau libérable en "
                       "dernier recours. Seul l'agent de chaque enseignant les connaît.")
    for p in scn.profs:
        p.notes = [n.model_copy() for n in NOTES.get(p.id, [])]
    # M. Lambert est le seul autre expert en cybersécurité : il lui faut une place de juré libre pour pouvoir se
    # libérer le mardi après-midi (avec 3, la semaine de départ l'occupe déjà entièrement).
    scn.prof("lambert").max_jurys = 4
    return scn


def main() -> None:
    scn = confidentiel()
    d = DATA / "demo"
    d.mkdir(parents=True, exist_ok=True)
    (d / "confidentiel.json").write_text(scn.model_dump_json(indent=1), encoding="utf-8", newline="\n")
    print("écrit", d / "confidentiel.json", "-", sum(len(p.notes) for p in scn.profs), "notes privées")


if __name__ == "__main__":
    main()
