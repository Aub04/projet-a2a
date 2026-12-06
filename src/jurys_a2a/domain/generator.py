"""Générateur de scénarios par « solution cachée ».

On tire d'abord un planning complet et valide (jamais montré aux agents), puis on construit les disponibilités et
les maximums de jurys autour de lui : il existe donc toujours une solution qui place toutes les soutenances.
La difficulté règle la marge : disponibilités en plus de la solution cachée et jurys en plus du strict nécessaire.

    uv run python -m jurys_a2a.domain.generator            # écrit data/scenarios/dev et test (refuse d'écraser)
"""

from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import random
from pathlib import Path

from jurys_a2a.domain.models import (
    Affectation,
    DOMAINES_LABEL,
    Evenement,
    Planning,
    Preferences,
    Prof,
    Salle,
    Scenario,
    Soutenance,
    slot_id,
    slot_jour,
)
from jurys_a2a.domain.rules import occupations, valider

DATA = Path(__file__).resolve().parents[3] / "data" / "scenarios"
DOMAINES = list(DOMAINES_LABEL)
JOURS = ["lun", "mar", "mer"]
HEURES = [9, 10, 11, 14, 15, 16]
SALLES = [Salle(id="turing", nom="Amphi Turing"), Salle(id="lovelace", nom="Salle Lovelace"),
          Salle(id="hopper", nom="Salle Hopper")]

NOMS = ["Mme Claire Martin", "M. Karim Benali", "Mme Sophie Durand", "M. Thomas Leroy", "Mme Awa Ndiaye",
        "M. Julien Moreau", "Mme Inès Garcia", "M. Hugo Lambert", "Mme Chloé Petit", "M. Malik Haddad",
        "Mme Lucie Fontaine", "M. Paul Girard"]
PRENOMS = ["Léa", "Yanis", "Emma", "Noah", "Jade", "Adam", "Louise", "Rayan", "Alice", "Sacha", "Inès", "Hugo",
           "Lina", "Nathan", "Zoé", "Ilyes", "Manon", "Lucas", "Sarah", "Enzo", "Maëlys", "Mehdi", "Camille", "Tom"]
SUJETS = {
    "ia": ["Détection de fraude bancaire par apprentissage automatique", "Assistant conversationnel pour le support client",
           "Vision par ordinateur pour le contrôle qualité", "Agents LLM pour l'automatisation de tâches"],
    "data": ["Prévision de la demande d'électricité", "Entrepôt de données pour une enseigne de distribution",
             "Tableau de bord de suivi de production", "Qualité des données d'un CRM"],
    "cyber": ["Pentest d'une application mobile", "Détection d'intrusions sur un réseau industriel",
              "Mise en place d'un SOC dans une PME", "Gestion des identités et des accès"],
    "reseaux": ["Supervision réseau d'un campus", "Migration vers le SD-WAN", "Wi-Fi haute densité pour un stade",
                "Automatisation d'un réseau avec Ansible"],
    "web": ["Refonte d'un site e-commerce", "Application web de réservation de salles", "Portail RH en React",
            "Accessibilité d'un site public"],
    "embarque": ["Drone autonome pour l'inspection d'ouvrages", "Capteurs connectés pour l'agriculture",
                 "Pilote de moteur pour robot mobile", "Boîtier de télémétrie automobile"],
    "logiciel": ["Industrialisation des tests d'un ERP", "Architecture microservices d'une banque",
                 "Refactoring d'un logiciel métier ancien", "Chaîne d'intégration continue pour une équipe mobile"],
    "systemes": ["Migration d'un datacenter vers le cloud", "Plateforme Kubernetes pour une PME",
                 "Plan de reprise d'activité", "Supervision d'infrastructures avec Prometheus"],
}
DIFFICULTES = {  # disponibilités en plus de la solution cachée, jurys en plus du strict nécessaire
    "facile": {"densite": 0.80, "marge_jurys": 3},
    "serre": {"densite": 0.55, "marge_jurys": 1},
    "tres_serre": {"densite": 0.35, "marge_jurys": 0},
}


def _profs(rng: random.Random, n: int) -> list[Prof]:
    noms = rng.sample(NOMS, n)
    doms = DOMAINES[:]
    rng.shuffle(doms)
    profs = []
    for i in range(n):
        e = {d: rng.choice([0, 0, 1, 1, 2]) for d in DOMAINES}
        e[doms[i % len(doms)]] = 5  # chaque domaine a au moins deux experts (5 puis 4)
        e[doms[(i + 3) % len(doms)]] = max(e[doms[(i + 3) % len(doms)]], 4)
        d3 = rng.choice(DOMAINES)
        e[d3] = max(e[d3], 3)
        profs.append(Prof(id=f"p{i + 1}", nom=noms[i], expertises={k: v for k, v in e.items() if v > 0}, max_jurys=0))
    return profs


def _preferences(rng: random.Random, prof: Prof) -> Preferences:
    p = Preferences()
    if rng.random() < 0.35:
        p.matin = True
    if rng.random() < 0.4:
        p.eviter = [f"{rng.choice(JOURS)}-{rng.choice(['am', 'pm'])}"]
        if p.matin and p.eviter[0].endswith("am"):
            p.eviter = [p.eviter[0][:-2] + "pm"]
    if rng.random() < 0.3:
        p.max_par_jour = 2
    elif rng.random() < 0.25:
        p.enchainer = True
    if rng.random() < 0.5:
        p.domaines_aimes = [max(prof.expertises, key=prof.expertises.get)]
    return p


def _solution_cachee(rng: random.Random, scn: Scenario, max_essais: int = 200) -> Planning | None:
    plan = Planning()
    slots = scn.slots
    for s in rng.sample(scn.soutenances, len(scn.soutenances)):
        occ = occupations(scn, plan)
        cands = [(a, b) for a, b in itertools.combinations([p for p in scn.profs if p.id != s.tuteur], 2)
                 if a.expert(s.domaine) or b.expert(s.domaine)]
        rng.shuffle(cands)
        charge = {p.id: sum(p.id in x.jury for x in plan.affectations.values()) for p in scn.profs}
        cands.sort(key=lambda ab: charge[ab[0].id] + charge[ab[1].id])  # répartit la charge
        placed = False
        for a, b in cands[:max_essais]:
            for sl in rng.sample(slots, len(slots)):
                if any(sl in occ.get(p, {}) for p in (a.id, b.id, s.tuteur)):
                    continue
                used = sum(1 for x in plan.affectations.values() if x.slot == sl)
                if used >= len(scn.salles):
                    continue
                plan.ajouter(Affectation(soutenance=s.id, jury=[a.id, b.id], slot=sl, salle=scn.salles[used].id))
                placed = True
                break
            if placed:
                break
        if not placed:
            return None
    return plan


def generer(seed: int, difficulte: str, n_profs: int = 8, n_soutenances: int = 18, prefixe: str = "scn") -> tuple[Scenario, Planning]:
    rng = random.Random(seed)
    for _ in range(50):
        profs = _profs(rng, n_profs)
        prenoms = rng.sample(PRENOMS, n_soutenances + 1)
        souts = []
        for i in range(n_soutenances):
            tut = rng.choice(profs)
            dom = rng.choice([d for d, v in tut.expertises.items() if v >= 4]) if rng.random() < 0.7 else rng.choice(DOMAINES)
            souts.append(Soutenance(id=f"E{i + 1:02d}", etudiant=f"{prenoms[i]} {chr(65 + rng.randrange(26))}.",
                                    sujet=rng.choice(SUJETS[dom]), domaine=dom, tuteur=tut.id))
        scn = Scenario(id=f"{prefixe}_{seed}", titre=f"Session générée {seed} ({difficulte})", difficulte=difficulte,
                       seed=seed, jours=JOURS, heures=HEURES, salles=SALLES, profs=profs, soutenances=souts)
        plan = _solution_cachee(rng, scn)
        if plan is not None:
            break
    else:
        raise RuntimeError(f"impossible de générer le scénario {seed}")

    cfg = DIFFICULTES[difficulte]
    occ = occupations(scn, plan)
    for p in scn.profs:
        n = sum(p.id in a.jury for a in plan.affectations.values())
        p.max_jurys = max(2, n + cfg["marge_jurys"])
        requis = set(occ.get(p.id, {}))
        p.indisponibilites = [sl for sl in scn.slots if sl not in requis and rng.random() > cfg["densite"]]
        p.preferences = _preferences(rng, p)

    # imprévus (appliqués après la planification initiale, dans l'ordre)
    juge = [p for p in scn.profs if any(p.id in a.jury for a in plan.affectations.values())]
    malade = rng.choice(juge)
    jours_malade = sorted({slot_jour(a.slot) for a in plan.affectations.values() if malade.id in a.jury})
    jour_m = rng.choice(jours_malade)
    salle_f, jour_f = rng.choice(SALLES), rng.choice(JOURS)
    tut = rng.choice(scn.profs)
    dom = rng.choice([d for d, v in tut.expertises.items() if v >= 4])
    nouvelle = Soutenance(id=f"E{n_soutenances + 1:02d}", etudiant=f"{prenoms[-1]} {chr(65 + rng.randrange(26))}.",
                          sujet=rng.choice(SUJETS[dom]), domaine=dom, tuteur=tut.id)
    scn.evenements = [
        Evenement(id="ev1", type="prof_malade", prof=malade.id, jour=jour_m,
                  description=f"{malade.nom} est malade {jour_m} : ses jurys de la journée sont à remplacer"),
        Evenement(id="ev2", type="salle_fermee", salle=salle_f.id, jour=jour_f,
                  description=f"La salle {salle_f.nom} est fermée {jour_f} (dégât des eaux)"),
        Evenement(id="ev3", type="soutenance_ajoutee", soutenance=nouvelle,
                  description=f"Soutenance ajoutée en dernière minute : {nouvelle.etudiant} ({DOMAINES_LABEL[dom]})"),
    ]
    assert not valider(scn, plan), valider(scn, plan)
    return scn, plan


SPLITS = {
    "dev": [(100 + i, d) for i, d in enumerate(["facile", "serre", "tres_serre"] * 2)],
    "test": [(1000 + i, ["facile", "serre", "tres_serre"][i % 3]) for i in range(21)],
}


def hash_split(split: str) -> str:
    h = hashlib.sha256()
    for f in sorted((DATA / split).glob("*.json")):
        h.update(f.name.encode())
        h.update(f.read_bytes().replace(b"\r\n", b"\n"))
    return h.hexdigest()


def charger(split: str) -> list[Scenario]:
    return [Scenario.model_validate_json(f.read_text(encoding="utf-8")) for f in sorted((DATA / split).glob("*.json"))]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--splits", nargs="+", default=["dev", "test"])
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    for split in args.splits:
        d = DATA / split
        if d.exists() and any(d.glob("*.json")) and not args.force:
            print(f"{split} existe déjà (figé) : rien à faire. SHA-256 = {hash_split(split)}")
            continue
        (d / "cachee").mkdir(parents=True, exist_ok=True)
        for seed, diff in SPLITS[split]:
            scn, plan = generer(seed, diff, prefixe=split)
            (d / f"{scn.id}.json").write_text(scn.model_dump_json(indent=1), encoding="utf-8", newline="\n")
            (d / "cachee" / f"{scn.id}.json").write_text(plan.model_dump_json(indent=1), encoding="utf-8", newline="\n")
        print(f"{split} : {len(SPLITS[split])} scénarios écrits. SHA-256 = {hash_split(split)}")


if __name__ == "__main__":
    main()
