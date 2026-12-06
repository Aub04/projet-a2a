"""Scénario vitrine de la démonstration : une session de soutenances d'une école d'ingénieurs fictive.

8 enseignants avec une personnalité, 12 soutenances, 3 salles, 3 jours, 3 imprévus. Écrit à la main pour être
lisible devant un jury, et vérifié par le solveur exact (une solution complète existe, avant et après imprévus).

    uv run python -m jurys_a2a.domain.vitrine
"""

from __future__ import annotations

from jurys_a2a.domain.generator import DATA, HEURES, JOURS, SALLES
from jurys_a2a.domain.models import Evenement, Preferences, Prof, Scenario, Soutenance, appliquer_evenement, slot_id


def _jour(j: str, heures=HEURES) -> list[str]:
    return [slot_id(j, h) for h in heures]


def vitrine() -> Scenario:
    profs = [
        Prof(id="martin", nom="Mme Claire Martin", expertises={"ia": 5, "data": 4, "web": 2}, max_jurys=4,
             indisponibilites=_jour("mar", [14, 15, 16]),
             preferences=Preferences(matin=True, eviter=["mer-pm"], domaines_aimes=["ia"]),
             bio="Responsable de l'option IA, toujours partante pour un sujet sur les LLM."),
        Prof(id="benali", nom="M. Karim Benali", expertises={"cyber": 5, "reseaux": 4, "systemes": 3}, max_jurys=4,
             indisponibilites=_jour("lun"), preferences=Preferences(enchainer=True),
             bio="Expert en sécurité, en mission chez un client le lundi ; aime bloquer une journée entière."),
        Prof(id="durand", nom="Mme Sophie Durand", expertises={"web": 5, "logiciel": 4, "data": 2}, max_jurys=3,
             indisponibilites=_jour("mer") + ["lun-16"], preferences=Preferences(max_par_jour=2),
             bio="Enseigne le développement web, emploi du temps très chargé."),
        Prof(id="leroy", nom="M. Thomas Leroy", expertises={"embarque": 5, "reseaux": 3, "systemes": 2}, max_jurys=3,
             indisponibilites=_jour("mar", [9, 10, 11]), preferences=Preferences(),
             bio="Arrangeant, aucune préférence particulière."),
        Prof(id="ndiaye", nom="Mme Awa Ndiaye", expertises={"data": 5, "ia": 4, "logiciel": 2}, max_jurys=4,
             indisponibilites=["lun-09"], preferences=Preferences(eviter=["lun-am"], domaines_aimes=["data"]),
             bio="Data scientist, dépose ses enfants à l'école le lundi matin."),
        Prof(id="moreau", nom="M. Julien Moreau", expertises={"reseaux": 5, "systemes": 4, "cyber": 3}, max_jurys=3,
             indisponibilites=_jour("mer", [14, 15, 16]), preferences=Preferences(matin=True),
             bio="Responsable du parc réseau de l'école, plus efficace le matin."),
        Prof(id="garcia", nom="Mme Inès Garcia", expertises={"logiciel": 5, "web": 4, "ia": 2}, max_jurys=4,
             indisponibilites=["lun-14", "lun-15"], preferences=Preferences(eviter=["mar-pm"], domaines_aimes=["logiciel"]),
             bio="Ancienne développeuse, passionnée d'architecture logicielle."),
        Prof(id="lambert", nom="M. Hugo Lambert", expertises={"systemes": 5, "cyber": 4, "embarque": 4}, max_jurys=3,
             indisponibilites=_jour("mar"), preferences=Preferences(max_par_jour=2),
             bio="Administre le cloud de l'école, absent le mardi (formation)."),
    ]
    s = [
        ("E01", "Léa B.", "Agents LLM pour l'automatisation du support client", "ia", "martin"),
        ("E02", "Yanis K.", "Détection d'intrusions sur un réseau industriel", "cyber", "benali"),
        ("E03", "Emma R.", "Refonte d'un site e-commerce", "web", "durand"),
        ("E04", "Noah T.", "Drone autonome pour l'inspection d'ouvrages", "embarque", "leroy"),
        ("E05", "Jade M.", "Prévision de la demande d'électricité", "data", "ndiaye"),
        ("E06", "Adam L.", "Migration vers le SD-WAN", "reseaux", "moreau"),
        ("E07", "Louise D.", "Architecture microservices d'une banque", "logiciel", "garcia"),
        ("E08", "Rayan S.", "Plateforme Kubernetes pour une PME", "systemes", "lambert"),
        ("E09", "Alice P.", "Vision par ordinateur pour le contrôle qualité", "ia", "ndiaye"),
        ("E10", "Sacha G.", "Mise en place d'un SOC dans une PME", "cyber", "lambert"),
        ("E11", "Inès V.", "Tableau de bord de suivi de production", "data", "martin"),
        ("E12", "Hugo F.", "Chaîne d'intégration continue pour une équipe mobile", "logiciel", "durand"),
    ]
    souts = [Soutenance(id=i, etudiant=e, sujet=t, domaine=d, tuteur=tu) for i, e, t, d, tu in s]
    nouvelle = Soutenance(id="E13", etudiant="Maëlys C.", sujet="Assistant conversationnel pour un service RH",
                          domaine="ia", tuteur="garcia")
    evs = [
        Evenement(id="ev1", type="prof_malade", prof="ndiaye", jour="mar",
                  description="Mme Ndiaye est malade mardi : ses jurys du mardi sont à remplacer"),
        Evenement(id="ev2", type="salle_fermee", salle="turing", jour="lun",
                  description="L'amphi Turing est fermé lundi (dégât des eaux)"),
        Evenement(id="ev3", type="soutenance_ajoutee", soutenance=nouvelle,
                  description="Soutenance ajoutée en dernière minute : Maëlys C. (IA), tutrice Mme Garcia"),
    ]
    return Scenario(id="vitrine", titre="Session de soutenances de l'école (démo)", difficulte="demo",
                    description="Scénario de démonstration : 8 enseignants, 12 soutenances, 3 salles, 3 jours.",
                    jours=JOURS, heures=HEURES, salles=SALLES, profs=profs, soutenances=souts, evenements=evs)


def main() -> None:
    from jurys_a2a.domain.reference import glouton, solveur
    from jurys_a2a.domain.rules import metriques

    scn = vitrine()
    cur = scn
    for etape in ["initial"] + [e.id for e in scn.evenements]:
        if etape != "initial":
            cur = appliquer_evenement(cur, next(e for e in scn.evenements if e.id == etape))
        p, info = solveur(cur)
        m, g = metriques(cur, p), metriques(cur, glouton(cur))
        print(f"{etape:8s} solveur {m['placees']}/{m['soutenances']} pref={m['score_preferences']:.2f} ({info['statut']}) | "
              f"glouton {g['placees']}/{g['soutenances']} pref={g['score_preferences']:.2f}")
    d = DATA / "demo"
    d.mkdir(parents=True, exist_ok=True)
    (d / "vitrine.json").write_text(scn.model_dump_json(indent=1), encoding="utf-8", newline="\n")
    print("écrit", d / "vitrine.json")


if __name__ == "__main__":
    main()
