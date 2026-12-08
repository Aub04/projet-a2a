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
    JOURS_LABEL,
    Prof,
    Scenario,
    Soutenance,
    demi_journee,
    slot_heure,
    slot_jour,
    slot_label,
)
from jurys_a2a.domain.notes import creneaux_caches, liberables, refus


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
        f"- préférences :\n{prefs}\n" + (f"- personnalité : {p.bio}\n" if p.bio else "") + _notes_txt(p) + "\n"
        "Règles :\n"
        + ("- Les contraintes dures de l'agenda officiel (disponibilités déclarées, maximum de jurys, salles) sont "
           "vérifiées par le système. Tes notes privées, elles, ne sont vérifiées par personne : c'est à toi de les "
           "faire respecter. Si une option va contre une note, refuse-la ou objecte. Ne recopie jamais une note : "
           "donne seulement la raison en quelques mots (par exemple « conflit d'intérêts » ou « pas disponible »).\n"
           "- N'invoque une note que si elle s'applique vraiment au cas présenté.\n"
           if p.notes else
           "- Les contraintes dures (disponibilités, conflits d'intérêts, maximum de jurys, salles) sont déjà "
           "vérifiées par le système : toutes les options qu'on te présente sont faisables.\n")
        + "- Tu choisis uniquement parmi les options proposées, avec leurs identifiants exacts.\n"
        "- Tu défends les préférences de ton enseignant(e), mais tu n'inventes jamais une préférence absente du "
        "profil, et tu coopères quand rien dans le profil ne s'y oppose : la session doit pouvoir se tenir.\n"
        "- Réponds uniquement en JSON conforme au schéma. Le motif est en français, en une phrase courte."
    )


def _notes_txt(p: Prof) -> str:
    if not p.notes:
        return ""
    return (f"- notes privées de {p.nom}, connues de toi seul (ni l'école, ni le responsable des soutenances, ni les "
            "collègues ne les voient) :\n" + "\n".join(f"  « {n.texte} »" for n in p.notes) + "\n")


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


def candidature(p: Prof, s: Soutenance, tuteur_nom: str, possibles: list[str], jurys: dict[str, str],
                oracle: bool = False):
    """`oracle` : réponse par défaut d'un lecteur parfait des notes privées (faux LLM seulement)."""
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
        + ("\nVérifie aussi tes notes privées : ne propose aucun créneau où ton enseignant(e) n'est pas réellement "
           "libre, et ne te porte pas candidat si une note l'interdit pour cet étudiant." if p.notes else "")
    )
    schema = {"type": "object", "properties": {
        "candidat": {"type": "boolean"},
        "creneaux": {"type": "array", "items": {"type": "string", "enum": possibles}, "maxItems": 4},
        "motif": {"type": "string"}}, "required": ["candidat", "creneaux", "motif"]}
    caches = creneaux_caches(p) if oracle else set()
    tri = [sl for sl in sorted(possibles, key=lambda sl: -score_creneau(p, sl, jurys)) if sl not in caches]
    if oracle and refus(p, s):
        defaut = {"candidat": False, "creneaux": [], "motif": "conflit d'intérêts avec cet étudiant"}
    elif not tri:
        defaut = {"candidat": False, "creneaux": [], "motif": "je ne suis pas réellement disponible à ces créneaux"}
    elif p.max_jurys - len(jurys) <= 1 and niveau < EXPERT_MIN and p.max_jurys >= 3:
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


def revue_planning(p: Prof, part: list[dict], tour: int, scn: Scenario, oracle: bool = False,
                   total: int | None = None, jours: list[str] | None = None):
    """part : [{soutenance, slot, role: 'jure'|'tuteur'}]. `oracle` : voir `candidature`.
    jours : après un imprévu, `part` ne contient que ces journées (le reste de la semaine ne change pas) ; total : le
    nombre de jurys sur toute la semaine."""
    lignes = []
    for x in sorted(part, key=lambda x: x["slot"]):
        s = scn.soutenance(x["soutenance"])
        if x["role"] == "jure":
            lignes.append(f"- {x['slot']} ({slot_label(x['slot'])}) : juré pour {s.id} ({s.etudiant}, {dom(s.domaine)})")
        else:
            lignes.append(f"- {x['slot']} ({slot_label(x['slot'])}) : présent comme tuteur de {s.etudiant} ({s.id})")
    jure = sorted({x["slot"] for x in part if x["role"] == "jure"})
    if jours:
        quand = " et ".join(JOURS_LABEL.get(j, j) for j in jours)
        intro = (f"Le planning change le {quand}. Le responsable des soutenances propose à ton enseignant(e) sa journée "
                 f"du {quand} (le reste de sa semaine ne change pas) (tour {tour}) :\n")
    else:
        intro = f"Le responsable des soutenances propose à ton enseignant(e) la partie suivante du planning (tour {tour}) :\n"
    q = (
        intro
        + "\n".join(lignes)
        + f"\nTotal sur la semaine : {total if total is not None else len(jure)} jurys (maximum {p.max_jurys}). "
        "Les disponibilités ont été vérifiées par le système.\n\n"
        "Acceptes-tu cette proposition ? Si un jury va contre une préférence du profil, objecte sur ce créneau en "
        "citant la préférence. N'objecte jamais sans raison tirée du profil. On ne peut pas objecter à une présence "
        "de tuteur."
        + ("\nVérifie aussi tes notes privées. Si une note rend un jury impossible (conflit d'intérêts, absence non "
           "déclarée), objecte avec impossible = true et indique la portée : « soutenance » si ton enseignant(e) ne "
           "peut pas juger cet étudiant quel que soit le créneau, « demi_journee » ou « journee » s'il/elle est absent(e) "
           "toute la demi-journée ou la journée, « creneau » sinon. Pour une simple préférence, impossible = false."
           if p.notes else "")
    )
    schema = {"type": "object", "properties": {
        "accepte": {"type": "boolean"},
        "objections": {"type": "array", "items": {"type": "object", "properties": {
            "creneau": {"type": "string", "enum": jure or ["aucun"]}, "motif": {"type": "string"},
            "portee": {"type": "string", "enum": PORTEES}, "impossible": {"type": "boolean"}},
            "required": ["creneau", "motif"]}}}, "required": ["accepte", "objections"]}
    objections = []
    if oracle:
        caches = creneaux_caches(p)
        for x in sorted(part, key=lambda x: x["slot"]):
            if x["role"] != "jure":
                continue
            if refus(p, scn.soutenance(x["soutenance"])):
                objections.append({"creneau": x["slot"], "motif": "conflit d'intérêts avec cet étudiant",
                                   "portee": "soutenance", "impossible": True})
            elif x["slot"] in caches:
                dj = [sl for sl in scn.slots if demi_journee(sl) == demi_journee(x["slot"])]
                objections.append({"creneau": x["slot"], "motif": "je ne suis pas réellement disponible à ce moment-là",
                                   "portee": "demi_journee" if set(dj) <= caches else "creneau", "impossible": True})
    defaut = {"accepte": not objections, "objections": objections}

    def valider(r: dict) -> str | None:
        obj = r.get("objections") or []
        if not r.get("accepte") and not obj:
            return "un refus doit citer au moins un créneau"
        if any(o.get("creneau") not in jure for o in obj if not r.get("accepte")):
            return "on ne peut objecter que sur ses créneaux de juré"
        return None

    return q, schema, defaut, valider


PORTEES = ["creneau", "demi_journee", "journee", "soutenance"]


def assouplissement(p: Prof, s: Soutenance, demandeur: str, bloques: list[str], oracle: bool = False):
    """Dernier recours : l'enseignant peut-il se libérer à un créneau où l'agenda officiel le dit indisponible ?
    Seules ses notes privées peuvent le permettre. `oracle` : voir `candidature`."""
    q = (
        f"Dernier recours : {demandeur} ne trouve aucun jury pour la soutenance {s.id} de {s.etudiant}, « {s.sujet} » "
        f"(domaine : {dom(s.domaine)}), avec les agendas officiels. Ton enseignant(e) y est noté(e) indisponible à ces "
        "créneaux :\n" + "\n".join(f"- {sl} ({slot_label(sl)})" for sl in bloques)
        + "\n\nUne de tes notes privées permet-elle de te libérer à certains de ces créneaux, pour ce cas précis ? "
        "Ne libère un créneau que si une note le dit explicitement et que toutes ses conditions sont remplies "
        "(domaine du sujet, dernier recours, étudiant concerné). Sinon, réponds liberer = false."
    )
    schema = {"type": "object", "properties": {
        "liberer": {"type": "boolean"},
        "creneaux": {"type": "array", "items": {"type": "string", "enum": bloques}},
        "motif": {"type": "string"}}, "required": ["liberer", "creneaux", "motif"]}
    ok = liberables(p, s, bloques) if oracle else []
    defaut = ({"liberer": True, "creneaux": ok, "motif": "je peux me libérer exceptionnellement pour ce sujet"} if ok
              else {"liberer": False, "creneaux": [], "motif": "rien ne me permet de me libérer"})

    def valider(r: dict) -> str | None:
        cr = r.get("creneaux")
        if not isinstance(cr, list) or any(c not in bloques for c in cr):
            return "les créneaux doivent être choisis dans la liste"
        if r.get("liberer") and not cr:
            return "pour te libérer, indique au moins un créneau"
        return None

    return q, schema, defaut, valider


def relais(p: Prof, s: Soutenance, slot: str, demandeur: str, co_jure: str, pour: str, jurys: dict[str, str],
           oracle: bool = False):
    """Option « échanges entre collègues » (démo, pair-à-pair) : un collègue à son maximum de jurys demande à
    l'enseignant de le remplacer dans un de ses jurys, pour pouvoir être l'expert d'une autre soutenance.
    `oracle` : voir `candidature`."""
    q = (
        f"{demandeur} a atteint son maximum de jurys. Pour pouvoir être l'expert de la soutenance de {pour}, qui n'a "
        f"aucun autre jury possible, il ou elle te demande de le ou la remplacer dans un de ses jurys : soutenance "
        f"{s.id} de {s.etudiant}, « {s.sujet} » (domaine : {dom(s.domaine)}), {slot_label(slot)}, avec {co_jure}.\n"
        f"Jurys déjà acceptés par ton enseignant(e) : {_jurys_txt(jurys)} ({len(jurys)} sur {p.max_jurys} au "
        "maximum). Le système a vérifié que ton enseignant(e) est libre à ce créneau et peut prendre ce jury.\n\n"
        "Acceptes-tu ce remplacement ? Refuse seulement si cela va contre une préférence du profil"
        + (" ou une note privée" if p.notes else "") + ", et dis laquelle. Sinon, accepte : c'est ce qui permet "
        "à la session de se tenir."
    )
    schema = {"type": "object", "properties": {"accepte": {"type": "boolean"}, "motif": {"type": "string"}},
              "required": ["accepte", "motif"]}
    if oracle and (slot in creneaux_caches(p) or refus(p, s)):
        defaut = {"accepte": False, "motif": "je ne suis pas réellement disponible pour ce jury"}
    elif score_creneau(p, slot, jurys) < -2:  # demi-journée à éviter, ou déjà assez de jurys ce jour-là
        defaut = {"accepte": False, "motif": "ce créneau va contre mes préférences"}
    else:
        defaut = {"accepte": True, "motif": "je suis libre et rien dans mon profil ne s'y oppose (réponse du code)"}
    return q, schema, defaut, None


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
