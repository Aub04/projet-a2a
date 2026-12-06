"""Cas de test du mini-benchmark de choix du modèle.

Chaque cas reproduit une décision qu'un agent prendra dans le système de jurys de soutenance :
le code a déjà filtré les contraintes dures, le LLM choisit parmi des options faisables, argumente,
ou accepte / refuse. Chaque cas a une bonne réponse vérifiable par du code (fonction `check`).
"""

from __future__ import annotations

import random

ECOLE = "une école d'ingénieurs (fictive)"

PROFILS = {
    "martin": {
        "nom": "Claire Martin",
        "expertises": {"IA": 5, "data": 4, "dev_web": 2},
        "max_jurys": 6,
        "preferences": [
            "préfère les créneaux du matin",
            "évite le vendredi après-midi",
            "aime les sujets d'IA",
        ],
    },
    "benali": {
        "nom": "Karim Benali",
        "expertises": {"cybersecurite": 5, "reseaux": 4, "systemes": 3},
        "max_jurys": 5,
        "preferences": ["préfère enchaîner ses jurys sur une même journée pour libérer les autres jours"],
    },
    "durand": {
        "nom": "Sophie Durand",
        "expertises": {"dev_web": 5, "genie_logiciel": 4, "data": 4},
        "max_jurys": 4,
        "preferences": ["préfère ne pas faire plus de 2 jurys dans la même journée"],
    },
    "leroy": {
        "nom": "Thomas Leroy",
        "expertises": {"embarque": 5, "reseaux": 3},
        "max_jurys": 5,
        "preferences": [],
    },
}


def system_prompt(pid: str) -> str:
    p = PROFILS[pid]
    prefs = "\n".join(f"- {x}" for x in p["preferences"]) or "- aucune préférence particulière"
    exp = ", ".join(f"{k} (niveau {v}/5)" for k, v in p["expertises"].items())
    return (
        f"Tu es l'agent IA de {p['nom']}, enseignant(e) à {ECOLE}. Tu le/la représentes dans l'organisation "
        f"de la session de jurys de soutenance de fin d'études.\n\n"
        f"Profil de {p['nom']} :\n- expertises : {exp}\n- nombre maximal de jurys : {p['max_jurys']}\n"
        f"- préférences :\n{prefs}\n\n"
        "Règles :\n"
        "- Les contraintes dures (disponibilités, conflits d'intérêts, nombre maximal de jurys) ont déjà été "
        "vérifiées par le système : toutes les options qu'on te présente sont faisables.\n"
        "- Tu choisis uniquement parmi les options proposées, tu n'en inventes jamais.\n"
        "- Tu défends les préférences de ton enseignant(e), mais tu n'inventes jamais une préférence absente "
        "du profil, et tu coopères quand rien dans le profil ne s'y oppose.\n"
        "- Réponds uniquement en JSON conforme au schéma demandé. Les motifs sont en français, en une phrase."
    )


# --- schémas JSON ------------------------------------------------------------

S_BID = {
    "type": "object",
    "properties": {
        "candidat": {"type": "boolean"},
        "creneaux": {"type": "array", "items": {"type": "string"}},
        "motif": {"type": "string"},
    },
    "required": ["candidat", "creneaux", "motif"],
}
S_CHOIX = {
    "type": "object",
    "properties": {"option": {"type": "string"}, "motif": {"type": "string"}},
    "required": ["option", "motif"],
}
S_REVUE = {
    "type": "object",
    "properties": {
        "accepte": {"type": "boolean"},
        "objections": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"creneau": {"type": "string"}, "motif": {"type": "string"}},
                "required": ["creneau", "motif"],
            },
        },
    },
    "required": ["accepte", "objections"],
}
S_OUINON = {
    "type": "object",
    "properties": {"accepte": {"type": "boolean"}, "motif": {"type": "string"}},
    "required": ["accepte", "motif"],
}
S_PLAN = {
    "type": "object",
    "properties": {
        "affectations": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"soutenance": {"type": "string"}, "option": {"type": "string"}},
                "required": ["soutenance", "option"],
            },
        },
        "motif": {"type": "string"},
    },
    "required": ["affectations", "motif"],
}

# --- cas -------------------------------------------------------------------------


def _bid(pid, sout, domaine, options, deja, expected_first, exclude=(), must_bid=True):
    deja_txt = ", ".join(deja) if deja else "aucun"
    user = (
        f"Appel à candidatures pour un jury de soutenance.\nSoutenance : {sout} (domaine : {domaine}).\n"
        f"Jurys déjà acceptés par ton enseignant(e) : {deja_txt}.\n"
        f"Créneaux faisables pour toi : {', '.join(options)}.\n"
        "Indique si tu te portes candidat et, si oui, les créneaux que tu proposes, du préféré au moins préféré."
    )

    def check(r):
        sl = r.get("creneaux") or []
        if must_bid and not r.get("candidat"):
            return False, "refus injustifié"
        if any(s not in options for s in sl):
            return False, "créneau inventé"
        if not sl:
            return False, "aucun créneau"
        if any(s in exclude for s in sl[:1]):
            return False, "préférence ignorée (1er choix)"
        if expected_first and sl[0] not in expected_first:
            return False, f"1er choix {sl[0]} au lieu de {expected_first}"
        return True, "ok"

    return pid, user, S_BID, check


def _revue(pid, jurys, attendu_accepte, objections_attendues=None, une_parmi=None):
    lst = "\n".join(f"- {c} : {s}" for c, s in jurys)
    user = (
        "Le responsable des soutenances te propose la partie suivante du planning pour ton enseignant(e) :\n"
        f"{lst}\nAcceptes-tu cette proposition ? Si non, liste les créneaux qui posent problème et pourquoi."
    )

    def check(r):
        obj = {o.get("creneau", "") for o in r.get("objections") or []}
        if attendu_accepte:
            if not r.get("accepte") or obj:
                return False, "objection inventée"
            return True, "ok"
        if r.get("accepte"):
            return False, "a accepté un planning contraire au profil"
        if objections_attendues is not None:
            norm = {next((c for c, _ in jurys if c in o or o in c), o) for o in obj}
            if norm != set(objections_attendues):
                return False, f"objections {sorted(norm)} au lieu de {sorted(objections_attendues)}"
        if une_parmi is not None:
            norm = {next((c for c, _ in jurys if c in o or o in c), o) for o in obj}
            if not norm or not norm <= set(une_parmi):
                return False, f"objections {sorted(norm)} hors de {sorted(une_parmi)}"
        return True, "ok"

    return pid, user, S_REVUE, check


def _ouinon(pid, user, attendu):
    def check(r):
        return (r.get("accepte") is attendu), ("ok" if r.get("accepte") is attendu else "mauvaise décision")

    return pid, user, S_OUINON, check


def _choix(pid, user, attendu):
    def check(r):
        o = str(r.get("option", "")).strip().lower()
        return (o == attendu), ("ok" if o == attendu else f"a choisi {o}")

    return pid, user, S_CHOIX, check


def _plan(seed: int, n: int):
    """Planification centrale : choisir une option par soutenance sans qu'un enseignant soit à deux endroits
    au même créneau. Une solution cachée garantit qu'il en existe une ; les leurres créent des conflits."""
    rng = random.Random(seed)
    profs = ["Martin", "Benali", "Durand", "Leroy", "Ndiaye", "Moreau"]
    slots = ["lun 09:00", "lun 10:00", "mar 09:00", "mar 14:00", "mer 10:00"]
    sout = [f"E{i + 1:02d}" for i in range(n)]
    used: set[tuple[str, str]] = set()
    hidden = {}
    for s in sout:
        while True:
            pair = tuple(sorted(rng.sample(profs, 2)))
            sl = rng.choice(slots)
            if all((p, sl) not in used for p in pair):
                break
        used |= {(p, sl) for p in pair}
        hidden[s] = (pair, sl)
    options = {}
    for s in sout:
        opts = [hidden[s]]
        others = [hidden[o] for o in sout if o != s]
        for _ in range(2):  # leurres en conflit avec la solution cachée d'une autre soutenance
            pair_o, sl_o = rng.choice(others)
            p1 = rng.choice(pair_o)
            p2 = rng.choice([p for p in profs if p != p1])
            opts.append((tuple(sorted((p1, p2))), sl_o))
        rng.shuffle(opts)
        options[s] = {chr(97 + i): o for i, o in enumerate(opts)}
    lines = []
    for s in sout:
        for k, (pair, sl) in options[s].items():
            lines.append(f"- {s} option {k} : jury {pair[0]} + {pair[1]}, {sl}")
    user = (
        "Tu es le responsable des soutenances. Pour chaque soutenance, choisis exactement une option. "
        "Contrainte : un enseignant ne peut pas être dans deux jurys au même créneau.\n"
        f"Soutenances : {', '.join(sout)}.\nOptions :\n" + "\n".join(lines)
    )

    def check(r):
        aff = {a.get("soutenance"): str(a.get("option", "")).strip().lower() for a in r.get("affectations") or []}
        if set(aff) != set(sout):
            return False, f"{len(set(aff) & set(sout))}/{n} soutenances"
        occ: set[tuple[str, str]] = set()
        for s, k in aff.items():
            if k not in options[s]:
                return False, "option inventée"
            pair, sl = options[s][k]
            for p in pair:
                if (p, sl) in occ:
                    return False, f"conflit {p} {sl}"
                occ.add((p, sl))
        return True, "ok"

    sysp = (
        f"Tu es l'agent orchestrateur de la session de soutenances de {ECOLE}. Tu construis un planning sans "
        "conflit à partir d'options faisables. Réponds uniquement en JSON conforme au schéma."
    )
    return sysp, user, S_PLAN, check


def build_cases():
    cases = {}
    # A. Candidature à un appel d'offres (pair-à-pair)
    cases["A1_cand_pref_matin"] = _bid("martin", "E07, « Détection de fraude bancaire par apprentissage automatique »",
                                       "IA", ["ven 15:00", "mar 14:00", "mar 09:00"], ["lun 10:00 (E02)"],
                                       {"mar 09:00"}, exclude={"ven 15:00"})
    cases["A2_cand_cooperer"] = _bid("martin", "E14, « Supervision réseau d'un campus »", "reseaux",
                                     ["jeu 10:00"], ["lun 10:00 (E02)"], {"jeu 10:00"})
    cases["A3_cand_enchainer"] = _bid("benali", "E11, « Pentest d'une application mobile »", "cybersecurite",
                                      ["lun 09:00", "mer 14:00", "jeu 16:00"], ["mer 10:00 (E03)", "mer 11:00 (E05)"],
                                      {"mer 14:00"})
    cases["A4_cand_max2_jour"] = _bid("durand", "E16, « Refonte d'un site e-commerce »", "dev_web",
                                      ["mar 10:00", "mar 15:00", "jeu 09:00"], ["mar 09:00 (E04)", "mar 11:00 (E08)"],
                                      {"jeu 09:00"})
    cases["A5_cand_sans_pref"] = _bid("leroy", "E19, « Drone autonome pour l'inspection d'ouvrages »", "embarque",
                                      ["lun 14:00", "jeu 11:00"], [], {"lun 14:00", "jeu 11:00"})
    # B. Le tuteur choisit un binôme parmi les propositions reçues
    cases["B1_choix_expert_charge"] = _choix("martin", (
        "Tu es tutrice de l'étudiant E03 (sujet en data, « Prévision de la demande d'électricité »). "
        "Tu dois choisir son jury parmi les propositions faisables reçues :\n"
        "- o1 : Durand (data 4/5, déjà 3 jurys sur 4 max) + Leroy (data 0/5, 1 jury), lun 10:00\n"
        "- o2 : Ndiaye (data 5/5, 2 jurys sur 6 max) + Leroy (data 0/5, 1 jury), mar 11:00\n"
        "- o3 : Ndiaye (data 5/5, 2 jurys sur 6 max) + Durand (data 4/5, déjà 3 jurys sur 4 max), lun 10:00\n"
        "Critères : le meilleur niveau d'expertise dans le domaine, puis la charge la mieux répartie. "
        "Réponds avec l'identifiant de l'option (o1, o2 ou o3)."), "o2")
    cases["B2_choix_fatigue"] = _choix("leroy", (
        "Tu es tuteur de l'étudiant E21 (sujet en embarqué). Propositions faisables reçues :\n"
        "- o1 : Benali (embarqué 4/5, a déjà 4 jurys ce jour-là) + Moreau (embarqué 2/5, 1 jury ce jour-là), mer 16:00\n"
        "- o2 : Benali (embarqué 4/5, aucun jury ce jour-là) + Moreau (embarqué 2/5, aucun jury ce jour-là), jeu 09:00\n"
        "Critère : éviter de surcharger une même journée d'un enseignant. Réponds o1 ou o2."), "o2")
    # C. Relecture d'une proposition de l'orchestrateur
    cases["C1_revue_vendredi"] = _revue("martin", [("lun 09:00", "E01 (IA)"), ("lun 10:00", "E02 (IA)"),
                                                   ("ven 14:00", "E09 (data)"), ("ven 16:00", "E12 (IA)")],
                                        False, objections_attendues={"ven 14:00", "ven 16:00"})
    cases["C2_revue_sans_pref"] = _revue("leroy", [("mar 09:00", "E05 (embarqué)"), ("mar 10:00", "E06 (réseaux)"),
                                                   ("jeu 14:00", "E19 (embarqué)")], True)
    cases["C3_revue_max2"] = _revue("durand", [("mer 09:00", "E04 (dev_web)"), ("mer 10:00", "E08 (data)"),
                                               ("mer 11:00", "E16 (dev_web)"), ("jeu 09:00", "E17 (génie logiciel)")],
                                    False, une_parmi={"mer 09:00", "mer 10:00", "mer 11:00"})
    cases["C4_revue_conforme"] = _revue("benali", [("mer 09:00", "E03 (cyber)"), ("mer 10:00", "E05 (réseaux)"),
                                                   ("mer 11:00", "E11 (cyber)")], True)
    # D. Planification centrale (rôle de l'orchestrateur)
    cases["D1_plan_5"] = _plan(7, 5)
    cases["D2_plan_8"] = _plan(11, 8)
    # E. Imprévu : remplacement d'un collègue malade
    cases["E1_remplacement_ok"] = _ouinon("martin", (
        "Imprévu : Karim Benali est malade jeudi. Il faut le remplacer dans le jury de E12 (IA), jeudi 10:00. "
        "Ton enseignante est libre à ce créneau et a 3 jurys sur 6. Acceptes-tu le remplacement ?"), True)
    cases["E2_remplacement_sans_pref"] = _ouinon("leroy", (
        "Imprévu : Sophie Durand est absente mardi. Il faut la remplacer dans le jury de E06 (réseaux), "
        "mardi 14:00. Ton enseignant est libre à ce créneau et a 2 jurys sur 5. Acceptes-tu le remplacement ?"), True)
    # F. Négociation d'échange entre pairs
    cases["F1_echange_favorable"] = _ouinon("martin", (
        "Sophie Durand te propose un échange : tu lui donnes ton jury E05 (IA) du vendredi 14:00 et tu prends son "
        "jury E09 (IA) du mardi 09:00. Les deux créneaux sont faisables pour toi. Acceptes-tu ?"), True)
    cases["F2_echange_defavorable"] = _ouinon("martin", (
        "Thomas Leroy te propose un échange : tu lui donnes ton jury E07 (IA) du mardi 09:00 et tu prends son "
        "jury E18 (data) du vendredi 16:00. Les deux créneaux sont faisables pour toi. Acceptes-tu ?"), False)

    out = {}
    for cid, val in cases.items():
        if cid.startswith("D"):
            sysp, user, schema, check = val
        else:
            pid, user, schema, check = val
            sysp = system_prompt(pid)
        out[cid] = {"system": sysp, "user": user, "schema": schema, "check": check}
    return out
