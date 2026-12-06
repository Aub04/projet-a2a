"""Traduction de chaque message A2A en une phrase française lisible (journal de l'interface et du rapport)."""

from __future__ import annotations

from typing import Any, Callable

from jurys_a2a.domain.models import DOMAINES_LABEL, slot_label


def fabrique_resume(noms: dict[str, str]) -> Callable[[dict[str, Any]], str]:
    def n(x: str) -> str:
        return noms.get(x, x)

    def sl(x: str | None) -> str:
        return slot_label(x) if x else "?"

    def f(p: dict[str, Any]) -> str:
        t, de, a, c = p.get("type"), n(p.get("de", "?")), n(p.get("a", "?")), p.get("contenu", {}) or {}
        sout = c.get("soutenance")
        sid = sout.get("id") if isinstance(sout, dict) else sout
        if t == "appel_candidatures":
            s = c["soutenance"]
            relance = f" (tour {c.get('tour')})" if c.get("tour", 1) > 1 else ""
            return (f"{de} cherche un jury pour {s['id']} ({s['etudiant']}, {DOMAINES_LABEL.get(s['domaine'], s['domaine'])})"
                    f" : {len(c.get('creneaux_envisages', []))} créneaux possibles{relance}")
        if t == "candidature":
            cr = ", ".join(sl(x) for x in c.get("creneaux", []))
            return f"{de} se propose pour {sid} : {cr}. « {c.get('motif', '')} »"
        if t == "declin":
            return f"{de} ne se propose pas pour {sid} : {c.get('motif', '')}"
        if t == "attribution":
            return f"{de} attribue à {a} le jury de {sid}, {sl(c.get('slot'))}"
        if t == "acceptation":
            return f"{de} confirme le jury de {sid} ({sl(c.get('slot'))})"
        if t == "refus":
            return f"{de} refuse le jury de {sid} : {c.get('motif', '')}"
        if t == "annulation":
            return f"{de} annule le jury de {sid} pour {a}"
        if t == "ack":
            return f"{de} : bien reçu"
        if t == "creneaux_libres":
            return f"{de} demande au service des salles les créneaux où une salle est libre"
        if t == "salles_libres":
            return f"Service des salles : {len(c.get('creneaux', []))} créneaux ont encore une salle libre"
        if t == "reservation_salle":
            return f"{de} réserve une salle pour {sid}, {sl(c.get('slot'))}"
        if t == "salle_reservee":
            return f"Service des salles : {c.get('nom_salle', c.get('salle'))} réservée pour {sid}"
        if t == "salle_indisponible":
            return f"Service des salles : plus de salle libre pour {sid} à ce créneau"
        if t == "liberation_salle":
            return f"{de} libère la salle de {sid}"
        if t == "desistement":
            return f"{de} se désiste du jury de {sid} : {c.get('motif', '')}"
        if t == "salle_annulee":
            return f"Service des salles : la salle de {sid} est fermée, {a} doit trouver une solution"
        if t == "demande_infos":
            return f"{de} demande à {a} ses disponibilités, expertises et préférences"
        if t == "infos":
            return (f"{de} transmet {len(c.get('disponibilites', []))} créneaux libres et "
                    f"{len(c.get('preferences_texte', []))} préférences")
        if t == "etat_salles":
            return f"{de} demande l'état des salles"
        if t == "salles_etat":
            return f"Service des salles : état transmis ({len(c.get('fermetures', []))} fermeture(s))"
        if t == "proposition":
            nj = sum(1 for x in c.get("part", []) if x.get("role") == "jure")
            return f"{de} propose à {a} {nj} jury(s) (tour {c.get('tour', 1)})"
        if t == "avis":
            if c.get("accepte"):
                return f"{de} accepte la proposition"
            obj = "; ".join(f"{sl(o.get('creneau'))} : {o.get('motif', '')}" for o in c.get("objections", []))
            return f"{de} objecte : {obj}"
        if t == "planning_final":
            nj = sum(1 for x in c.get("part", []) if x.get("role") == "jure")
            return f"{de} envoie à {a} son planning définitif ({nj} jury(s))"
        if t == "reservation_lot":
            return f"{de} réserve les salles de {len(c.get('affectations', []))} soutenance(s)"
        if t == "salles_reservees":
            return f"Service des salles : {sum(1 for v in c.get('salles', {}).values() if v)} salle(s) réservée(s)"
        if t == "signalement_imprevu":
            return f"{de} signale un imprévu à {a} : {c.get('detail', c.get('type', ''))}"
        if t == "imprevu":
            return f"Imprévu : {c.get('evenement', {}).get('description', '')}"
        if t == "demarrer":
            return f"Le système demande à {a} de commencer"
        return f"{de} → {a} : {t}"

    return f
