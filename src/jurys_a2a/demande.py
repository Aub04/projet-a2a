"""Démo « demande de soutenance » : on demande aux agents d'organiser UNE nouvelle soutenance, en direct.

1. Préparation (quelques secondes) : les agents organisent d'abord la semaine du scénario (12 soutenances) avec le
   même protocole que d'habitude, mais avec le faux LLM (réponses par défaut du code) pour aller vite.
2. Demande : la nouvelle soutenance (étudiant, sujet, domaine, jour souhaité, tuteur) arrive comme un imprévu
   « soutenance ajoutée ». Les agents la négocient avec le VRAI modèle : c'est la partie montrée en direct.
3. Mesures de la seule demande (différence avant / après) : durée, messages, décisions du modèle, informations
   privées partagées, préférences des jurés, soutenances déplacées.

`interpreter` transforme la phrase tapée par l'utilisateur (« Inès Dubois, cybersécurité, mardi ») en demande
structurée, avec le modèle (format JSON imposé) ou, à défaut, avec des règles simples.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import unicodedata
from datetime import datetime

import httpx

from jurys_a2a.a2a_layer import Serveurs
from jurys_a2a.agents import Ctx
from jurys_a2a.bus import Bus
from jurys_a2a.config import MODELE, OLLAMA
from jurys_a2a.domain.models import (
    NotePrivee,
    DOMAINES_LABEL,
    EXPERT_MIN,
    JOURS_LABEL,
    Evenement,
    Planning,
    Scenario,
    Soutenance,
    appliquer_evenement,
    demi_journee,
    slot_heure,
    slot_jour,
    slot_label,
)
from jurys_a2a.domain.notes import deblocages_utilises, violations_notes
from jurys_a2a.domain.rules import charges, occupations, options_soutenance, prof_libre
from jurys_a2a.llm import FakeLLM, LLMConfig, OllamaLLM
from jurys_a2a.runner import RUNS_DIR, _planning_liste, demarrer_agents

PORTS_DEMANDE = {"p2p": 9400, "orchestrateur": 9430}  # campagne : 9300, ligne de commande : 9100


# =====================================================================================================================
# Interprétation de la demande tapée par l'utilisateur
# =====================================================================================================================

MOTS_DOMAINES = {
    "ia": ["ia", "intelligence artificielle", "machine learning", "apprentissage", "llm", "agent", "vision", "nlp"],
    "data": ["data", "donnee", "donnees", "big data", "analyse", "statistique", "bi"],
    "cyber": ["cyber", "securite", "pentest", "cryptographie", "forensic", "soc"],
    "reseaux": ["reseau", "reseaux", "telecom", "5g", "routage"],
    "web": ["web", "site", "front", "javascript", "application web"],
    "embarque": ["embarque", "iot", "robot", "robotique", "microcontroleur", "capteur"],
    "logiciel": ["logiciel", "devops", "test", "qualite", "architecture logicielle", "genie logiciel"],
    "systemes": ["cloud", "systeme", "systemes", "linux", "kubernetes", "virtualisation", "infrastructure"],
}
MOTS_JOURS = {"lun": "lundi", "mar": "mardi", "mer": "mercredi", "jeu": "jeudi", "ven": "vendredi"}


def _sans_accents(t: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", t.lower()) if unicodedata.category(c) != "Mn")


def _tuteur_par_defaut(scn: Scenario, domaine: str, jour: str | None) -> str:
    """Un tuteur présent le jour demandé, qui n'est pas expert du domaine (les experts restent disponibles comme
    jurés), avec le moins d'étudiants à suivre."""
    tutorats = {p.id: sum(1 for s in scn.soutenances if s.tuteur == p.id) for p in scn.profs}

    def present(p) -> int:
        return sum(1 for sl in scn.slots if (jour is None or slot_jour(sl) == jour) and sl not in p.indisponibilites)

    return min(scn.profs, key=lambda p: (present(p) < 2, p.niveau(domaine) >= EXPERT_MIN, tutorats[p.id],
                                         -present(p), p.niveau(domaine))).id


def _completer(scn: Scenario, d: dict, texte: str) -> dict:
    """Valide et complète une demande (valeurs par défaut, libellés lisibles, remarques pour l'utilisateur)."""
    remarques = []
    domaine = d.get("domaine") if d.get("domaine") in DOMAINES_LABEL else None
    if domaine is None:
        domaine = "logiciel"
        remarques.append("domaine non reconnu : génie logiciel par défaut")
    jour = d.get("jour") if d.get("jour") in scn.jours else None
    brut = _sans_accents(texte)
    hors = [j for j, nom in MOTS_JOURS.items() if j not in scn.jours and re.search(rf"\b{nom}\b", brut)]
    if jour is None and hors:
        remarques.append(f"la session a lieu {', '.join(JOURS_LABEL[j] for j in scn.jours)} : jour laissé libre")
    tuteur = d.get("tuteur") if any(p.id == d.get("tuteur") for p in scn.profs) else None
    if tuteur is None:
        tuteur = _tuteur_par_defaut(scn, domaine, jour)
    etudiant = (d.get("etudiant") or "").strip()[:40] or "Étudiant invité"
    sujet = (d.get("sujet") or "").strip()[:90] or f"Projet en {DOMAINES_LABEL[domaine]}"
    return {"etudiant": etudiant, "sujet": sujet, "domaine": domaine, "domaine_label": DOMAINES_LABEL[domaine],
            "jour": jour, "jour_label": JOURS_LABEL.get(jour, "n'importe quel jour") if jour else "n'importe quel jour",
            "tuteur": tuteur, "tuteur_nom": scn.prof(tuteur).nom, "remarques": remarques, "texte": texte}


def interpreter_regles(scn: Scenario, texte: str) -> dict:
    """Interprétation sans modèle (repli) : mots-clés pour le domaine et le jour, noms des enseignants."""
    t = _sans_accents(texte)
    def trouve(m: str) -> bool:  # mots courts : mot entier ; mots longs : n'importe où (« cybersécurité »)
        return bool(re.search(rf"\b{re.escape(m)}\b", t)) if len(m) <= 3 else m in t

    domaine = next((dom for dom, mots in MOTS_DOMAINES.items() if any(trouve(m) for m in mots)), None)
    jour = next((j for j in scn.jours if re.search(rf"\b{MOTS_JOURS[j]}\b", t)), None)
    tuteur = next((p.id for p in scn.profs if _sans_accents(p.nom.split()[-1]) in t), None)
    # nom de l'étudiant : après « de », « pour »…, sinon deux mots à majuscule qui se suivent
    maj, minu = "A-ZÉÈÀÂÎÔÛÇ", r"a-zéèêëàâîïôöûüç\-"
    nom = rf"[{maj}][{minu}]+(?:\s+[{maj}][{minu}.]*)?"
    m = (re.search(rf"\b(?:de|d'|pour|étudiante?)\s+({nom})", texte)
         or re.search(rf"\b([{maj}][{minu}]+\s+[{maj}][{minu}.]*)", texte))
    exclus = {_sans_accents(p.nom.split()[-1]) for p in scn.profs} | set(MOTS_JOURS.values()) | {"mme", "m."}
    etudiant = m.group(1) if m and not {_sans_accents(x) for x in m.group(1).split()} & exclus else ""
    return {"etudiant": etudiant, "sujet": "", "domaine": domaine, "jour": jour, "tuteur": tuteur}


async def interpreter(scn: Scenario, texte: str, llm_mode: str = "reel", modele: str = MODELE,
                      ollama: str = OLLAMA) -> dict:
    """Phrase libre -> demande structurée. Le modèle extrait les champs (format JSON imposé, valeurs autorisées
    seulement) ; si Ollama ne répond pas, on se rabat sur les règles simples."""
    texte = texte.strip()[:300]
    source = "règles"
    brut = interpreter_regles(scn, texte)
    if llm_mode == "reel":
        schema = {"type": "object", "properties": {
            "etudiant": {"type": "string"}, "sujet": {"type": "string"},
            "domaine": {"type": "string", "enum": list(DOMAINES_LABEL)},
            "jour": {"type": "string", "enum": [*scn.jours, "aucun"]},
            "tuteur": {"type": "string", "enum": [*(p.id for p in scn.profs), "aucun"]}},
            "required": ["etudiant", "sujet", "domaine", "jour", "tuteur"]}
        consigne = (
            "Tu aides une école d'ingénieurs à organiser des soutenances. Extrais de la demande ci-dessous :\n"
            "- etudiant : prénom et nom de l'étudiant tels qu'écrits (chaîne vide s'il n'y en a pas) ;\n"
            "- sujet : le sujet de la soutenance en quelques mots, en français, avec une majuscule ;\n"
            "- domaine : le plus proche parmi " + ", ".join(f"{k} ({v})" for k, v in DOMAINES_LABEL.items()) + " ;\n"
            "- jour : " + ", ".join(f"{j} ({JOURS_LABEL[j]})" for j in scn.jours)
            + " ; « aucun » si le jour n'est pas précisé ou n'est pas l'un de ceux-là ;\n"
            "- tuteur : l'enseignant tuteur s'il est nommé, parmi " + ", ".join(f"{p.id} ({p.nom})" for p in scn.profs)
            + " ; sinon « aucun ».\n\nDemande : « " + texte + " »")
        try:
            async with httpx.AsyncClient(base_url=ollama, timeout=60) as http:
                r = await http.post("/api/chat", json={
                    "model": modele, "stream": False, "think": False, "format": schema,
                    "messages": [{"role": "user", "content": consigne}],
                    "options": {"temperature": 0, "num_predict": 200, "seed": 1}})
                r.raise_for_status()
                d = json.loads(r.json()["message"]["content"])
            d = {k: (None if v == "aucun" else v) for k, v in d.items()}
            # le modèle peut manquer un nom propre : on complète avec les règles
            brut = {k: d.get(k) or brut.get(k) for k in ("etudiant", "sujet", "domaine", "jour", "tuteur")}
            source = "modèle"
        except Exception:  # noqa: BLE001 (Ollama arrêté ou réponse illisible : les règles suffisent)
            pass
    out = _completer(scn, brut, texte)
    out["source"] = source
    return out


# =====================================================================================================================
# Préférences des jurés pour le créneau retenu
# =====================================================================================================================


def preferences_jure(scn: Scenario, planning: Planning, pid: str, slot: str) -> list[dict]:
    """Chaque préférence mesurable du juré, respectée ou non par ce créneau (dans le planning tel qu'il est)."""
    p = scn.prof(pid).preferences
    jour_slots = [a.slot for a in planning.affectations.values() if pid in a.jury and slot_jour(a.slot) == slot_jour(slot)]
    out = []
    if p.matin:
        out.append({"texte": "préfère le matin", "ok": slot_heure(slot) < 12})
    for dj in p.eviter:
        out.append({"texte": f"évite le {demi_journee_label(dj)}", "ok": demi_journee(slot) != dj})
    if p.max_par_jour:
        out.append({"texte": f"au plus {p.max_par_jour} jurys par jour", "ok": len(jour_slots) <= p.max_par_jour})
    if p.enchainer:
        autres = [a.slot for a in planning.affectations.values() if pid in a.jury]
        out.append({"texte": "regroupe ses jurys sur peu de jours",
                    "ok": len(jour_slots) > 1 or len(autres) <= 1})
    return out


def demi_journee_label(dj: str) -> str:
    j, m = dj.split("-")
    return f"{JOURS_LABEL.get(j, j)} {'matin' if m == 'am' else 'après-midi'}"


# =====================================================================================================================
# Exécution d'une demande
# =====================================================================================================================


NB_SOUTENANCES_SEMAINE = 9  # semaine de départ de la démo : assez chargée pour être réaliste, pas saturée


def scenario_demo(scn: Scenario) -> Scenario:
    """Scénario de la démo « demande » : la session de démonstration avec ses 9 premières soutenances (avec les 12,
    les 8 enseignants n'ont plus que 4 places de juré libres et une 13e soutenance échoue presque toujours), sans
    imprévus programmés."""
    s = scn.model_copy(deep=True)
    s.soutenances = s.soutenances[:NB_SOUTENANCES_SEMAINE]
    s.evenements = []
    return s


NOTES_DEMO = {  # semaine « vitrine » de la démo : ce que trois enseignants ont confié à leur seul agent
    "martin": NotePrivee(
        texte="Inès Dubois est la fille de ma meilleure amie, je la connais depuis qu'elle est petite : je ne peux pas "
              "être dans son jury.",
        type="refus_etudiant", etudiant="Inès Dubois"),
    "durand": NotePrivee(
        texte="L'an dernier, Léo Fournier a contesté sa note de projet auprès de la direction, et ça s'est mal passé "
              "entre nous. Je ne serais pas impartiale : je ne peux pas être dans son jury.",
        type="refus_etudiant", etudiant="Léo Fournier"),
    "leroy": NotePrivee(
        texte="Le lundi, je pars à 16 h pour aller chercher mon fils à la crèche. Ce n'est pas dans l'agenda de "
              "l'école : le lundi à 16 h, je ne peux pas être dans un jury.",
        type="indispo_cachee", creneaux=["lun-16"]),
}


def avec_notes_privees(scn: Scenario) -> Scenario:
    """Semaine de la démo avec les notes privées de trois enseignants (deux conflits d'intérêts, une absence hors
    agenda). Seul l'agent de chacun les lit ; ni l'agenda officiel, ni l'orchestrateur, ni le solveur ne les voient.
    Elles ne touchent pas la semaine de départ : les conflits visent des étudiants des exemples, et M. Leroy n'y a
    rien le lundi à 16 h. Le solveur, lui, choisit pour chaque exemple un jury qu'une de ces notes interdit."""
    s = scn.model_copy(deep=True)
    for pid, n in NOTES_DEMO.items():
        s.prof(pid).notes = [*s.prof(pid).notes, n.model_copy()]
    return s


def diagnostic(scn: Scenario, planning: Planning, s: Soutenance) -> dict:
    """Pourquoi une soutenance n'a pas pu être placée, en mots simples : les jours où une solution existe encore,
    et la situation de chaque expert du domaine (et du tuteur) le jour demandé."""
    jours_possibles = []
    for j in scn.jours:
        essai = scn.model_copy(deep=True)
        essai.soutenance(s.id).jour = j
        if options_soutenance(essai, planning, s.id, limite=1):
            jours_possibles.append(j)
    jour_slots = [sl for sl in scn.slots if s.accepte(sl)]
    occ = occupations(scn, planning, sauf=s.id)
    ch = charges(planning, sauf=s.id)

    def libres(pid: str) -> list[str]:
        return [sl for sl in jour_slots if prof_libre(scn, pid, sl, occ)]

    experts = []
    for p in scn.profs:
        if p.id == s.tuteur or not p.expert(s.domaine):
            continue
        if all(sl in p.indisponibilites for sl in jour_slots):
            raison = "absent ce jour-là"
        elif ch[p.id] >= p.max_jurys:
            raison = f"a déjà son maximum de {p.max_jurys} jurys"
        elif not libres(p.id):
            raison = "déjà pris à tous les créneaux"
        else:
            raison = "disponible"
        experts.append({"nom": p.nom, "raison": raison})
    return {"jours_possibles": [JOURS_LABEL[j] for j in jours_possibles], "experts": experts,
            "tuteur_libre": bool(libres(s.tuteur)), "existait": bool(options_soutenance(scn, planning, s.id, limite=1))}


def notes_concernees(scn: Scenario, s: Soutenance) -> list[dict]:
    """Notes privées qui peuvent jouer sur cette soutenance (pour l'affichage) : conflit d'intérêts avec l'étudiant,
    absence cachée ou créneau libérable le jour demandé."""
    out = []
    for p in scn.profs:
        for n in p.notes:
            if (n.concerne_etudiant(s.etudiant)
                    or (n.type == "deblocage" and s.domaine in n.domaines and any(s.accepte(c) for c in n.creneaux))
                    or (n.type == "indispo_cachee" and any(s.accepte(c) for c in n.creneaux))):
                out.append({"prof": p.id, "nom": p.nom, "texte": n.texte})
    return out


def reference_sans_ia(scn: Scenario, demande: dict, limite_s: float = 10.0) -> dict:
    """Ce qu'aurait fait un planificateur central SANS IA : le solveur exact (OR-Tools), qui ne connaît que l'agenda
    officiel (les notes privées ne sortent pas des agents). Il replanifie toute la semaine avec la nouvelle
    soutenance, puis on juge son choix pour la nouvelle soutenance au regard des notes privées."""
    from jurys_a2a.domain.reference import solveur

    s = Soutenance(id=_nouvel_id(scn), etudiant=demande["etudiant"], sujet=demande["sujet"], domaine=demande["domaine"],
                   tuteur=demande["tuteur"], jour=demande.get("jour"))
    sc = appliquer_evenement(scn, Evenement(id="demande", type="soutenance_ajoutee", soutenance=s))
    t0 = time.perf_counter()
    plan, info = solveur(sc, limite_s=limite_s, workers=1)  # un seul fil : même choix à chaque essai
    a = plan.affectations.get(s.id)
    return {"methode": "solveur exact OR-Tools, agenda officiel seulement", "placee": a is not None,
            "slot": a.slot if a else None, "creneau": slot_label(a.slot) if a else None,
            "jury": [{"id": j, "nom": scn.prof(j).nom} for j in a.jury] if a else [],
            "notes_violees": violations_notes(scn, a, s) if a else [],
            "notes_concernees": notes_concernees(scn, s), "statut": info.get("statut"),
            "duree_s": round(time.perf_counter() - t0, 2)}


def _nouvel_id(scn: Scenario) -> str:
    n = max((int(s.id[1:]) for s in scn.soutenances if s.id[1:].isdigit()), default=0) + 1
    return f"E{n:02d}"


async def demander(scn: Scenario, arch: str, demande: dict, llm_mode: str = "reel", bus: Bus | None = None,
                   port_base: int | None = None, modele: str = MODELE, graine: int = 42,
                   transport: str = "http", relais: bool = False) -> dict:
    """relais : option « échanges entre collègues » (pair-à-pair seulement), ouverte pour la demande."""
    if arch not in ("p2p", "orchestrateur"):
        raise ValueError("la démo « demande » compare pair-à-pair et orchestrateur")
    run_id = bus.run_id if bus else f"{datetime.now():%Y%m%d_%H%M%S}_{arch}_demande"
    bus = bus or Bus(run_id, RUNS_DIR / run_id)
    cfg = LLMConfig(modele=modele, graine=graine)
    vrai = OllamaLLM(cfg) if llm_mode == "reel" else FakeLLM(cfg)
    officiel = scn  # agenda officiel, jamais modifié : sert à juger le respect des notes privées
    ctx = Ctx(scn=scn.model_copy(deep=True), arch=arch, llm=FakeLLM(cfg, delai=False), bus=bus, assouplir=False)
    serveurs = Serveurs()
    resultat: dict = {"run_id": run_id, "arch": arch, "scenario": scn.id, "titre": scn.titre, "llm": llm_mode,
                      "modele": cfg.modele if llm_mode == "reel" else "faux", "graine": graine, "demo": "demande",
                      "debut": datetime.now().isoformat(timespec="seconds"), "erreur": None, "demande": demande,
                      "relais": relais and arch == "p2p"}
    t0 = time.perf_counter()
    try:
        if llm_mode == "reel":
            resultat["ollama"] = await vrai.verifier()
        bus.emit("run_start", run_id=run_id, arch=arch, mode=llm_mode, modele=resultat["modele"], graine=graine,
                 scenario=scn.model_dump(), demo="demande", demande=demande)
        await demarrer_agents(ctx, scn, arch, transport, port_base or PORTS_DEMANDE[arch], serveurs)

        # 1. préparation : la semaine est organisée par les agents, réponses du code (rapide)
        bus.emit("phase", nom="préparation",
                 detail=f"les agents organisent d'abord la semaine ({len(scn.soutenances)} soutenances), sans le modèle")
        if arch == "p2p":
            for p in scn.profs:
                await ctx.transport.envoyer("systeme", p.id, "demarrer", compte=False)
        else:
            await ctx.transport.envoyer("systeme", "orchestrateur", "demarrer", compte=False)
        await ctx.attendre()
        m0 = ctx.mesures()
        bus.emit("semaine", planning=_planning_liste(ctx.planning), placees=m0["placees"], soutenances=m0["soutenances"])
        bus.emit("phase", nom="préparation terminée",
                 detail=f"{m0['placees']}/{m0['soutenances']} soutenances déjà au planning de la semaine")

        # 2. la demande, négociée avec le vrai modèle
        ctx.llm = vrai
        ctx.assouplir = True  # le dernier recours n'est ouvert que pour la demande
        ctx.relais = relais and arch == "p2p"
        s = Soutenance(id=_nouvel_id(ctx.scn), etudiant=demande["etudiant"], sujet=demande["sujet"],
                       domaine=demande["domaine"], tuteur=demande["tuteur"], jour=demande.get("jour"))
        quand = f" {JOURS_LABEL[s.jour]}" if s.jour else ""
        ev = Evenement(id="demande", type="soutenance_ajoutee", soutenance=s,
                       description=f"Nouvelle soutenance{quand} : {s.etudiant}, « {s.sujet} » "
                                   f"({DOMAINES_LABEL[s.domaine]}), tuteur {ctx.nom(s.tuteur)}")
        plan_avant = {sid: (a.slot, tuple(a.jury)) for sid, a in ctx.planning.affectations.items()}
        avant = ctx.mesures()
        ctx.scn = appliquer_evenement(ctx.scn, ev)
        bus.emit("imprevu", evenement=ev.model_dump())
        bus.emit("phase", nom="demande", detail=ev.description, soutenance=s.id)
        await ctx.transport.envoyer("systeme", s.tuteur, "imprevu", {"evenement": ev.model_dump()}, compte=False)
        await ctx.attendre()
        apres = ctx.mesures()

        a = ctx.planning.affectations.get(s.id)
        deplacees = sorted(sid for sid, v in plan_avant.items()
                           if sid not in ctx.planning.affectations
                           or (ctx.planning.affectations[sid].slot, tuple(ctx.planning.affectations[sid].jury)) != v)
        jury = []
        if a:
            for pid in a.jury:
                pr = ctx.scn.prof(pid)
                jury.append({"id": pid, "nom": pr.nom, "niveau": pr.niveau(s.domaine), "expert": pr.expert(s.domaine),
                             "preferences": preferences_jure(ctx.scn, ctx.planning, pid, a.slot)})
        prefs = [x for j in jury for x in j["preferences"]]
        notes_violees = violations_notes(officiel, a, s) if a else []
        deblocages = deblocages_utilises(officiel, a, s) if a else []
        diag = None if a else diagnostic(ctx.scn, ctx.planning, ctx.scn.soutenance(s.id))
        salle = next((x.nom for x in ctx.scn.salles if a and x.id == a.salle), None)
        resultat["demande_resultat"] = rd = {
            "soutenance": s.model_dump(), "placee": a is not None,
            "slot": a.slot if a else None, "creneau": slot_label(a.slot) if a else None,
            "salle": salle, "jury": jury, "deplacees": deplacees, "diagnostic": diag,
            "preferences_respectees": sum(x["ok"] for x in prefs), "preferences_total": len(prefs),
            "duree_s": round(apres["duree_s"] - avant["duree_s"], 1),
            "messages": apres["messages"] - avant["messages"],
            "appels_llm": apres["appels_llm"] - avant["appels_llm"],
            "tokens": apres["tokens"] - avant["tokens"],
            "replis": apres["replis"] - avant["replis"],
            "infos_privees": apres["revele_expositions"] - avant["revele_expositions"],
            "violations": apres["violations"],
            "notes_violees": notes_violees, "deblocages": deblocages,
            "notes_en_jeu": bool(notes_violees or deblocages or notes_concernees(officiel, s)),
            "semaine": {"placees": apres["placees"], "soutenances": apres["soutenances"]},
        }
        bus.emit("demande_resultat", **rd)
        bus.emit("phase", nom="terminé", detail=(f"{s.etudiant} : {rd['creneau']}, {salle}" if a
                                                  else f"{s.etudiant} : aucune solution trouvée, signalée à un humain"))
        resultat["par_type"] = dict(bus.par_type)
    except asyncio.CancelledError:  # bouton « Arrêter » de la page
        resultat["erreur"] = "arrêtée par l'utilisateur"
        bus.emit("phase", nom="arrêt", detail=resultat["erreur"])
        raise
    except Exception as e:  # noqa: BLE001
        resultat["erreur"] = f"{type(e).__name__}: {e}"
        bus.emit("phase", nom="erreur", detail=resultat["erreur"])
        raise
    finally:
        resultat["duree_s"] = round(time.perf_counter() - t0, 2)
        for t in list(ctx.taches):  # après un arrêt : les agents cessent d'attendre le modèle
            t.cancel()
        bus.emit("run_end", resultat={k: v for k, v in resultat.items() if k != "par_type"})
        if ctx.transport:
            await ctx.transport.fermer()
        await serveurs.arreter()
        await vrai.fermer()
        if bus.out_dir:
            (bus.out_dir / "resultat.json").write_text(json.dumps(resultat, ensure_ascii=False, indent=1, default=str),
                                                       encoding="utf-8")
        bus.close()
    return resultat
