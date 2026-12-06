"""Prompts, schémas JSON de sortie, validations et réponses par défaut des décisions des agents.

Les agents enseignants utilisent EXACTEMENT les mêmes prompts dans les deux architectures. Les options présentées au
LLM ont toutes été vérifiées par le code ; les identifiants autorisés sont imposés par le schéma (enum), le LLM ne peut
donc ni inventer un créneau ni un jury. La réponse par défaut (heuristique du code) sert au faux LLM et au repli.
"""

from __future__ import annotations

from collections import Counter

from jurys_a2a.domain.models import (
    DOMAINES_LABEL,
    EXPERT_MIN,
    Prof,
    Scenario,
    Soutenance,
    demi_journee,
    slot_heure,
    slot_jour,
    slot_label,
)


def dom(d: str) -> str:
    return DOMAINES_LABEL.get(d, d)


# --- agent enseignant -------------------------------------------------------------------------------------------


def systeme_prof(p: Prof) -> str:
    exp = ", ".join(f"{dom(k)} {v}/5" for k, v in sorted(p.expertises.items(), key=lambda kv: -kv[1]))
    prefs = "\n".join(f"- {t}" for t in p.preferences.textes()) or "- aucune préférence particulière"
    return (
        f"Tu es l'agent IA de {p.nom}, enseignant(e) dans une école d'ingénieurs. Tu le/la représentes dans "
        "l'organisation de la session des soutenances de fin d'études : chaque soutenance a un jury de deux "
        "enseignants, dont au moins un expert du sujet ; le tuteur de l'étudiant assiste mais ne juge pas.\n\n"
        f"Profil de {p.nom} :\n- expertises : {exp}\n- nombre maximal de jurys sur la session : {p.max_jurys}\n"
        f"- préférences :\n{prefs}\n" + (f"- personnalité : {p.bio}\n" if p.bio else "") + "\n"
        "Règles :\n"
        "- Les contraintes dures (disponibilités, conflits d'intérêts, maximum de jurys, salles) sont déjà vérifiées "
        "par le système : toutes les options qu'on te présente sont faisables.\n"
        "- Tu choisis uniquement parmi les options proposées, avec leurs identifiants exacts.\n"
        "- Tu défends les préférences de ton enseignant(e), mais tu n'inventes jamais une préférence absente du "
        "profil, et tu coopères quand rien dans le profil ne s'y oppose : la session doit pouvoir se tenir.\n"
        "- Réponds uniquement en JSON conforme au schéma. Le motif est en français, en une phrase courte."
    )


def _jurys_txt(jurys: dict[str, str]) -> str:
    if not jurys:
        return "aucun"
    return ", ".join(f"{sid} ({slot_label(sl)})" for sid, sl in sorted(jurys.items(), key=lambda kv: kv[1]))


def score_creneau(p: Prof, slot: str, jurys: dict[str, str]) -> float:
    """Heuristique du code (réponse par défaut) : plus c'est haut, plus le créneau convient au profil."""
    pr = p.preferences
    sc = -0.01 * slot_heure(slot)
    jours = Counter(slot_jour(s) for s in jurys.values())
    if pr.matin:
        sc += 2 if slot_heure(slot) < 12 else -1
    if demi_journee(slot) in pr.eviter:
        sc -= 4
    if pr.max_par_jour and jours[slot_jour(slot)] >= pr.max_par_jour:
        sc -= 3
    if pr.enchainer and jours:
        sc += 2 if jours[slot_jour(slot)] else -1
    return sc


SCHEMA_CANDIDATURE_BASE = {"candidat": {"type": "boolean"}, "motif": {"type": "string"}}


def candidature(p: Prof, s: Soutenance, tuteur_nom: str, possibles: list[str], jurys: dict[str, str]):
    niveau = p.niveau(s.domaine)
    q = (
        f"Appel à candidatures de {tuteur_nom} pour le jury de la soutenance {s.id} de {s.etudiant}, "
        f"« {s.sujet} » (domaine : {dom(s.domaine)}). Niveau de ton enseignant(e) dans ce domaine : {niveau}/5"
        f"{' (expert)' if niveau >= EXPERT_MIN else ''}.\n"
        f"Jurys déjà acceptés : {_jurys_txt(jurys)} ({len(jurys)} sur {p.max_jurys} au maximum, il en reste "
        f"{p.max_jurys - len(jurys)}). Les experts sont rares : si la capacité restante est faible et que ton "
        "enseignant(e) n'est pas expert de ce sujet, mieux vaut la garder pour les soutenances de ses domaines.\n"
        "Créneaux possibles (déjà vérifiés : ton enseignant(e), le tuteur et une salle sont libres) :\n"
        + "\n".join(f"- {sl} ({slot_label(sl)})" for sl in possibles)
        + "\n\nIndique si tu te portes candidat et, si oui, propose au plus 4 de ces créneaux, du préféré au moins "
        "préféré, selon les préférences du profil."
    )
    schema = {"type": "object", "properties": {
        "candidat": {"type": "boolean"},
        "creneaux": {"type": "array", "items": {"type": "string", "enum": possibles}, "maxItems": 4},
        "motif": {"type": "string"}}, "required": ["candidat", "creneaux", "motif"]}
    tri = sorted(possibles, key=lambda sl: -score_creneau(p, sl, jurys))
    if p.max_jurys - len(jurys) <= 1 and niveau < EXPERT_MIN and p.max_jurys >= 3:
        defaut = {"candidat": False, "creneaux": [], "motif": "je garde mon dernier jury pour un sujet de mon expertise"}
    else:
        defaut = {"candidat": True, "creneaux": tri[:4], "motif": "créneaux classés selon le profil (réponse du code)"}

    def valider(r: dict) -> str | None:
        cr = r.get("creneaux")
        if not isinstance(cr, list) or any(c not in possibles for c in cr):
            return "les créneaux doivent être choisis dans la liste"
        if r.get("candidat") and not cr:
            return "un candidat doit proposer au moins un créneau"
        return None

    return q, schema, defaut, valider


def choix_jury(s: Soutenance, options: list[dict], scn: Scenario):
    lignes = []
    for i, o in enumerate(options, 1):
        parts = []
        for pid, rang in zip(o["jury"], o["rangs"]):
            pr = scn.prof(pid)
            parts.append(f"{pr.nom} ({dom(s.domaine)} {pr.niveau(s.domaine)}/5, {o['charges'][pid]} jurys sur "
                         f"{pr.max_jurys}, a classé ce créneau en position {rang})")
        lignes.append(f"- o{i} : {' + '.join(parts)}, {slot_label(o['slot'])}")
    ids = [f"o{i}" for i in range(1, len(options) + 1)]
    q = (
        f"Tu es tuteur/tutrice de {s.etudiant} (soutenance {s.id}, « {s.sujet} », domaine {dom(s.domaine)}). "
        "Voici les jurys possibles, tous faisables (au moins un expert, tout le monde libre) :\n" + "\n".join(lignes)
        + "\n\nChoisis le meilleur jury : privilégie l'expertise dans le domaine, les créneaux bien classés par les "
        "jurés et une charge équilibrée entre collègues. Réponds avec l'identifiant de l'option."
    )
    schema = {"type": "object", "properties": {"option": {"type": "string", "enum": ids}, "motif": {"type": "string"}},
              "required": ["option", "motif"]}
    defaut = {"option": "o1", "motif": "meilleure option selon le classement du code"}

    def valider(r: dict) -> str | None:
        return None if r.get("option") in ids else f"l'option doit être parmi {', '.join(ids)}"

    return q, schema, defaut, valider


def revue_planning(p: Prof, part: list[dict], tour: int, scn: Scenario):
    """part : [{soutenance, slot, role: 'jure'|'tuteur'}]"""
    lignes = []
    for x in sorted(part, key=lambda x: x["slot"]):
        s = scn.soutenance(x["soutenance"])
        if x["role"] == "jure":
            lignes.append(f"- {x['slot']} ({slot_label(x['slot'])}) : juré pour {s.id} ({s.etudiant}, {dom(s.domaine)})")
        else:
            lignes.append(f"- {x['slot']} ({slot_label(x['slot'])}) : présent comme tuteur de {s.etudiant} ({s.id})")
    jure = sorted({x["slot"] for x in part if x["role"] == "jure"})
    q = (
        f"Le responsable des soutenances propose à ton enseignant(e) la partie suivante du planning (tour {tour}) :\n"
        + "\n".join(lignes)
        + f"\nTotal : {len(jure)} jurys (maximum {p.max_jurys}). Les disponibilités ont été vérifiées par le système.\n\n"
        "Acceptes-tu cette proposition ? Si un jury va contre une préférence du profil, objecte sur ce créneau en "
        "citant la préférence. N'objecte jamais sans raison tirée du profil. On ne peut pas objecter à une présence "
        "de tuteur."
    )
    schema = {"type": "object", "properties": {
        "accepte": {"type": "boolean"},
        "objections": {"type": "array", "items": {"type": "object", "properties": {
            "creneau": {"type": "string", "enum": jure or ["aucun"]}, "motif": {"type": "string"}},
            "required": ["creneau", "motif"]}}}, "required": ["accepte", "objections"]}
    defaut = {"accepte": True, "objections": []}

    def valider(r: dict) -> str | None:
        obj = r.get("objections") or []
        if not r.get("accepte") and not obj:
            return "un refus doit citer au moins un créneau"
        if any(o.get("creneau") not in jure for o in obj if not r.get("accepte")):
            return "on ne peut objecter que sur ses créneaux de juré"
        return None

    return q, schema, defaut, valider


# --- agent orchestrateur ------------------------------------------------------------------------------------------


def systeme_orchestrateur(nb_salles: int) -> str:
    return (
        "Tu es l'agent orchestrateur : le responsable de la session des soutenances d'une école d'ingénieurs. Tu as "
        "collecté auprès des agents des enseignants leurs disponibilités, expertises et préférences. Tu construis le "
        "planning : pour chaque soutenance, tu choisis une option parmi celles proposées (chacune est faisable seule).\n"
        "Contraintes entre options : un enseignant ne peut pas être à deux endroits au même créneau (comme juré ou "
        f"comme tuteur qui assiste), il y a au plus {nb_salles} soutenances par créneau (salles), et chaque enseignant "
        "a un maximum de jurys.\nObjectifs, dans l'ordre : placer toutes les soutenances sans conflit, respecter les "
        "objections et les préférences des enseignants, équilibrer la charge.\n"
        "Réponds uniquement en JSON conforme au schéma."
    )


def planifier(scn_vue: Scenario, options: dict[str, list[dict]], charges: dict[str, int], objections: list[str],
              occupes: dict[str, list[str]]):
    """options : sid -> [{lettre, jury, slot}] ; occupes : prof -> créneaux déjà pris dans le planning conservé."""
    profs = []
    for p in scn_vue.profs:
        prefs = "; ".join(p.preferences.textes()) or "aucune préférence"
        deja = ", ".join(occupes.get(p.id, [])) or "rien"
        profs.append(f"- {p.nom} ({p.id}) : {charges.get(p.id, 0)}/{p.max_jurys} jurys, déjà pris : {deja} ; {prefs}")
    blocs = []
    for sid, opts in options.items():
        s = scn_vue.soutenance(sid)
        lignes = [f"  {o['lettre']}) {' + '.join(scn_vue.prof(j).nom for j in o['jury'])}, {o['slot']} ({slot_label(o['slot'])})"
                  for o in opts]
        blocs.append(f"{sid} ({s.etudiant}, {dom(s.domaine)}, tuteur {scn_vue.prof(s.tuteur).nom}) :\n" + "\n".join(lignes))
    q = (
        "Enseignants :\n" + "\n".join(profs) + "\n\nSoutenances à placer et options possibles :\n" + "\n".join(blocs)
        + ("\n\nObjections reçues des enseignants (à respecter) :\n" + "\n".join(f"- {o}" for o in objections) if objections else "")
        + "\n\nChoisis exactement une option par soutenance, sans qu'un enseignant soit à deux endroits au même "
        "créneau. Réponds avec la liste des affectations."
    )
    sids = list(options)
    lettres = sorted({o["lettre"] for opts in options.values() for o in opts})
    schema = {"type": "object", "properties": {
        "affectations": {"type": "array", "items": {"type": "object", "properties": {
            "soutenance": {"type": "string", "enum": sids}, "option": {"type": "string", "enum": lettres}},
            "required": ["soutenance", "option"]}},
        "motif": {"type": "string"}}, "required": ["affectations", "motif"]}
    pris = {(p, sl) for p, sls in occupes.items() for sl in sls}
    ch = Counter(charges)
    choix = []
    for sid in sorted(options, key=lambda x: len(options[x])):  # glouton sans conflit, plus contraintes d'abord
        tut = scn_vue.soutenance(sid).tuteur
        for o in options[sid]:
            gens = [*o["jury"], tut]
            if any((p, o["slot"]) in pris for p in gens) or any(ch[j] >= scn_vue.prof(j).max_jurys for j in o["jury"]):
                continue
            choix.append({"soutenance": sid, "option": o["lettre"]})
            pris |= {(p, o["slot"]) for p in gens}
            ch.update(o["jury"])
            break
    defaut = {"affectations": choix, "motif": "choix sans conflit calculé par le code (réponse par défaut)"}

    def valider(r: dict) -> str | None:
        aff = r.get("affectations")
        if not isinstance(aff, list):
            return "il manque la liste des affectations"
        for a in aff:
            sid, let = a.get("soutenance"), a.get("option")
            if sid not in options:
                return f"soutenance inconnue {sid}"
            if let not in {o["lettre"] for o in options[sid]}:
                return f"l'option {let} n'existe pas pour {sid}"
        return None

    return q, schema, defaut, valider
