"""Campagne de mesures : les architectures sur tous les scénarios d'un split, plusieurs répétitions.

    uv run python -m jurys_a2a.campagne --pilote                 # essai court sur dev, vérifications, estimation
    uv run python -m jurys_a2a.campagne --split test --repetitions 2
    uv run python -m jurys_a2a.campagne --split test --resume-seul   # régénère résumé et figures

- Ordre : répétition 1 sur tous les scénarios (difficultés alternées), puis répétition 2 : une campagne arrêtée en
  route donne déjà une répétition complète et équilibrée.
- Reprise : relancer la même commande saute les exécutions déjà faites (results/<campagne>/runs.jsonl).
- Une panne d'infrastructure (Ollama arrêté, port occupé) n'est pas enregistrée : l'exécution sera refaite.
  Une erreur du LLM (JSON invalide, budget) est un résultat : elle reste enregistrée (repli).
- Graine envoyée au LLM : 42 + numéro de répétition, identique pour les deux architectures.
- Glouton et solveur sont déterministes : une seule exécution par scénario.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import platform
import statistics
import subprocess
import time
import traceback
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

import httpx
from a2a.client.errors import A2AClientError
from a2a.utils.errors import A2AError

from jurys_a2a.bus import Bus
from jurys_a2a.config import MODELE, OLLAMA
from jurys_a2a.domain.generator import charger, hash_split
from jurys_a2a.llm import LLMConfig
from jurys_a2a.runner import RACINE, executer

RESULTS = RACINE / "results"
PORT_CAMPAGNE = 9300
DUREE_MAX_RUN_S = 45 * 60


def _cle(scn: str, arch: str, rep: int) -> str:
    return f"{scn}|{arch}|{rep}"


def _deja_faits(dossier: Path) -> dict[str, dict]:
    f = dossier / "runs.jsonl"
    if not f.exists():
        return {}
    out = {}
    for l in f.read_text(encoding="utf-8").splitlines():
        if l.strip():
            d = json.loads(l)
            out[d["cle"]] = d
    return out


def _meta(llm: str, modele: str) -> dict:
    def cmd(*a):
        try:
            return subprocess.run(a, capture_output=True, text=True, timeout=10).stdout.strip()
        except Exception:  # noqa: BLE001
            return None

    meta = {"date": datetime.now().isoformat(timespec="seconds"), "machine": platform.node(), "os": platform.platform(),
            "processeur": platform.processor(), "python": platform.python_version(), "llm": llm, "modele": modele,
            "commit": cmd("git", "-C", str(RACINE), "rev-parse", "--short", "HEAD"),
            "gpu": cmd("nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader")}
    try:
        meta["ollama"] = httpx.get(f"{OLLAMA}/api/version", timeout=5).json().get("version")
        tags = httpx.get(f"{OLLAMA}/api/tags", timeout=5).json().get("models", [])
        meta["modele_digest"] = next((m["digest"] for m in tags if m["name"] == modele), None)
    except Exception:  # noqa: BLE001
        meta["ollama"] = None
    return meta


def _resume_run(r: dict) -> dict:
    """Ligne compacte d'une exécution (sans les plannings ni la trace)."""
    i, f = r.get("initial", {}), r.get("final", {})
    return {
        "scenario": r["scenario"], "difficulte": r["difficulte"], "arch": r["arch"], "graine": r["graine"],
        "duree_s": r.get("duree_s"), "erreur": r.get("erreur"),
        "optimum_placees": r.get("optimum", {}).get("placees"), "optimum_preferences": r.get("optimum", {}).get("score_preferences"),
        "initial": {k: i.get(k) for k in ("placees", "soutenances", "taux_placement", "violations", "score_preferences",
                                           "ecart_charge", "messages", "appels_llm", "tokens", "duree_llm_s", "duree_s",
                                           "replis", "revele_creneaux", "revele_preferences", "revele_expositions", "reparations")},
        "planning_initial": {a["soutenance"]: [a["jury"], a["slot"]] for a in i.get("planning", [])},
        "imprevus": [{k: e.get(k) for k in ("placees", "soutenances", "violations", "valide", "messages", "appels_llm",
                                             "duree_s", "optimum_placees", "score_preferences")} | {"type": e["evenement"]["type"]}
                     for e in r.get("imprevus", [])],
        "final": {k: f.get(k) for k in ("placees", "soutenances", "violations", "valide", "score_preferences", "messages",
                                         "appels_llm", "tokens", "replis", "revele_creneaux", "revele_preferences")},
        "par_type": r.get("par_type", {}),
    }


def _ecrire_etat(dossier: Path, etat: dict) -> None:
    (dossier / "etat.json").write_text(json.dumps(etat, ensure_ascii=False, indent=1), encoding="utf-8")


async def _une(scn, arch, rep, llm, dossier, modele) -> dict:
    run_id = f"{scn.id}_{arch}_r{rep}"
    bus = Bus(run_id, dossier / "runs" / run_id)
    cfg = LLMConfig(modele=modele, graine=42 + rep)
    return await asyncio.wait_for(executer(scn, arch, llm, bus=bus, imprevus="auto", graine=42 + rep, transport="http",
                                           port_base=PORT_CAMPAGNE, llm_cfg=cfg), DUREE_MAX_RUN_S)


def _plan_execution(split: str, archs: list[str], repetitions: int, premiers: int | None = None) -> list[tuple]:
    scns = charger(split)
    ordre = sorted(scns, key=lambda s: (s.seed or 0))[:premiers]  # premiers : les N premiers scénarios seulement
    taches = []
    for rep in range(1, repetitions + 1):
        for s in ordre:
            for a in archs:
                if a in ("glouton", "solveur") and rep > 1:
                    continue
                taches.append((s, a, rep))
    return taches


async def campagne(split: str, archs: list[str], repetitions: int, llm: str, dossier: Path, modele: str,
                   max_heures: float | None, premiers: int | None = None) -> None:
    dossier.mkdir(parents=True, exist_ok=True)
    meta_f = dossier / "meta.json"
    sessions = json.loads(meta_f.read_text(encoding="utf-8")) if meta_f.exists() else []
    sessions.append(_meta(llm, modele) | {"split": split, "hash_split": hash_split(split), "archs": archs,
                                          "repetitions": repetitions, "premiers": premiers})
    meta_f.write_text(json.dumps(sessions, ensure_ascii=False, indent=1), encoding="utf-8")
    taches = _plan_execution(split, archs, repetitions, premiers)
    faits = _deja_faits(dossier)
    t0 = time.time()
    durees: dict[str, list[float]] = defaultdict(list)
    for d in faits.values():
        if d.get("duree_s"):
            durees[d["arch"]].append(d["duree_s"])
    etat = {"debut": datetime.now().isoformat(timespec="seconds"), "split": split, "total": len(taches),
            "faits": sum(_cle(s.id, a, r) in faits and not faits[_cle(s.id, a, r)].get("erreur") for s, a, r in taches), "en_cours": None, "pannes": 0,
            "llm": llm, "modele": modele}
    _ecrire_etat(dossier, etat)
    with (dossier / "runs.jsonl").open("a", encoding="utf-8") as out:
        for s, a, rep in taches:
            cle = _cle(s.id, a, rep)
            if cle in faits and not faits[cle].get("erreur"):
                continue  # une exécution en erreur est refaite à la reprise
            if max_heures and time.time() - t0 > max_heures * 3600:
                print(f"limite de {max_heures} h atteinte : arrêt propre (relancer la commande pour reprendre)")
                break
            restant = [(x, y) for x, y, z in taches if _cle(x.id, y, z) not in faits or faits[_cle(x.id, y, z)].get("erreur")]
            est = sum(statistics.mean(durees[y]) if durees[y] else 300 for _, y in restant)
            etat.update(en_cours={"scenario": s.id, "arch": a, "repetition": rep, "depuis": datetime.now().isoformat(timespec="seconds")},
                        estimation_fin=(datetime.now() + timedelta(seconds=est)).isoformat(timespec="minutes"))
            _ecrire_etat(dossier, etat)
            print(f"[{etat['faits'] + 1}/{etat['total']}] {s.id} ({s.difficulte}) {a} r{rep} ...", end=" ", flush=True)
            for essai in range(2):
                try:
                    r = await _une(s, a, rep, llm, dossier, modele)
                    break
                except (httpx.ConnectError, OSError, TimeoutError, asyncio.TimeoutError, A2AClientError, A2AError) as e:
                    # pannes de transport ou d'Ollama (mémoire saturée…) : on refait l'exécution entière
                    etat["pannes"] += 1
                    print(f"panne ({type(e).__name__}: {e}), nouvel essai dans 30 s", flush=True)
                    await asyncio.sleep(30)
                except Exception as e:  # noqa: BLE001 (bug : on note et on continue)
                    r = {"scenario": s.id, "difficulte": s.difficulte, "arch": a, "graine": 42 + rep,
                         "erreur": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-2000:]}
                    break
            else:
                print("abandon (sera refait à la prochaine reprise)")
                continue
            ligne = {"cle": cle, "repetition": rep, **(_resume_run(r) if not r.get("trace") else r)}
            out.write(json.dumps(ligne, ensure_ascii=False) + "\n")
            out.flush()
            faits[cle] = ligne
            etat["faits"] += 1
            if r.get("duree_s"):
                durees[a].append(r["duree_s"])
            i = r.get("initial", {})
            print(f"{i.get('placees')}/{i.get('soutenances')} placées, {i.get('violations')} viol., "
                  f"{i.get('messages')} msg, {i.get('appels_llm')} LLM, {r.get('duree_s')} s"
                  + (f"  ERREUR {r.get('erreur')}" if r.get("erreur") else ""), flush=True)
    etat.update(en_cours=None, fin=datetime.now().isoformat(timespec="seconds"))
    _ecrire_etat(dossier, etat)
    resumer(dossier)


# =====================================================================================================================
# Résumé, tableaux et figures
# =====================================================================================================================

ORDRE_ARCH = ["p2p", "orchestrateur", "glouton", "solveur"]
NOM_ARCH = {"p2p": "Pair-à-pair", "orchestrateur": "Orchestrateur", "glouton": "Glouton (sans IA)", "solveur": "Solveur exact"}
ORDRE_DIFF = ["facile", "serre", "tres_serre"]
NOM_DIFF = {"facile": "facile", "serre": "serré", "tres_serre": "très serré", "demo": "démo"}


def _moy(xs):
    xs = [x for x in xs if x is not None]
    return round(statistics.mean(xs), 4) if xs else None


def _agreger(lignes: list[dict]) -> dict:
    ok = [l for l in lignes if not l.get("erreur")]
    ini = [l["initial"] for l in ok]
    imp = [e for l in ok for e in l["imprevus"]]
    return {
        "executions": len(lignes), "erreurs": len(lignes) - len(ok),
        "taux_placement": _moy([i["taux_placement"] for i in ini]),
        "complet_pct": _moy([100 * (i["placees"] == i["soutenances"]) for i in ini]),
        "ratio_optimum": _moy([l["initial"]["placees"] / l["optimum_placees"] for l in ok if l.get("optimum_placees")]),
        "violations": _moy([i["violations"] for i in ini]),
        "valide_pct": _moy([100 * (i["violations"] == 0) for i in ini]),
        "score_preferences": _moy([i["score_preferences"] for i in ini]),
        "ecart_charge": _moy([i["ecart_charge"] for i in ini]),
        "messages": _moy([i["messages"] for i in ini]),
        "appels_llm": _moy([i["appels_llm"] for i in ini]),
        "tokens": _moy([i["tokens"] for i in ini]),
        "duree_s": _moy([i["duree_s"] for i in ini]),
        "replis_pct": _moy([100 * i["replis"] / i["appels_llm"] for i in ini if i.get("appels_llm")]),
        "revele_creneaux": _moy([i["revele_creneaux"] for i in ini]),
        "revele_preferences": _moy([i["revele_preferences"] for i in ini]),
        "revele_expositions": _moy([i.get("revele_expositions") for i in ini]),
        "reparations": _moy([i.get("reparations") for i in ini]),
        "imprevu_valide_pct": _moy([100 * bool(e["valide"]) for e in imp]),
        "imprevu_ratio_optimum": _moy([e["placees"] / e["optimum_placees"] for e in imp if e.get("optimum_placees")]),
        "imprevu_messages": _moy([e["messages"] for e in imp]),
        "imprevu_appels_llm": _moy([e["appels_llm"] for e in imp]),
        "final_valide_pct": _moy([100 * bool(l["final"]["valide"]) for l in ok]),
    }


def _stabilite(lignes: list[dict]) -> dict:
    """Pour chaque scénario exécuté plusieurs fois : part des soutenances affectées à l'identique (jury et créneau)."""
    par = defaultdict(list)
    for l in lignes:
        if not l.get("erreur"):
            par[l["scenario"]].append(l)
    accords, ecarts = [], []
    for runs in par.values():
        if len(runs) < 2:
            continue
        a, b = runs[0], runs[1]
        sids = set(a["planning_initial"]) | set(b["planning_initial"])
        if sids:
            accords.append(sum(a["planning_initial"].get(s) == b["planning_initial"].get(s) for s in sids) / len(sids))
        ecarts.append(abs(a["initial"]["taux_placement"] - b["initial"]["taux_placement"]))
    return {"scenarios_compares": len(accords), "plannings_identiques_pct": _moy([100 * x for x in accords]),
            "ecart_taux_placement": _moy(ecarts)}


def resumer(dossier: Path) -> dict:
    lignes = list(_deja_faits(dossier).values())
    if not lignes:
        print("aucune exécution à résumer")
        return {}
    archs = [a for a in ORDRE_ARCH if any(l["arch"] == a for l in lignes)]
    diffs = [d for d in ORDRE_DIFF if any(l["difficulte"] == d for l in lignes)]
    res = {"genere": datetime.now().isoformat(timespec="seconds"), "executions": len(lignes), "archs": archs,
           "difficultes": diffs, "global": {}, "par_difficulte": {}, "stabilite": {}, "imprevus_par_type": {}}
    for a in archs:
        la = [l for l in lignes if l["arch"] == a]
        res["global"][a] = _agreger(la)
        res["par_difficulte"][a] = {d: _agreger([l for l in la if l["difficulte"] == d]) for d in diffs}
        if a in ("p2p", "orchestrateur"):
            res["stabilite"][a] = _stabilite(la)
        types = sorted({e["type"] for l in la for e in l.get("imprevus", [])})
        res["imprevus_par_type"][a] = {t: {
            "ratio_optimum": _moy([e["placees"] / e["optimum_placees"] for l in la for e in l.get("imprevus", [])
                                   if e["type"] == t and e.get("optimum_placees")]),
            "messages": _moy([e["messages"] for l in la for e in l.get("imprevus", []) if e["type"] == t]),
            "valide_pct": _moy([100 * bool(e["valide"]) for l in la for e in l.get("imprevus", []) if e["type"] == t]),
        } for t in types}
    (dossier / "resume.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    with (dossier / "summary.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f, delimiter=";")
        cols = list(next(iter(res["global"].values())).keys())
        w.writerow(["architecture", "difficulte"] + cols)
        for a in archs:
            w.writerow([a, "toutes"] + [res["global"][a][c] for c in cols])
            for d in diffs:
                w.writerow([a, d] + [res["par_difficulte"][a][d][c] for c in cols])
    (dossier / "resume.md").write_text(_markdown(res), encoding="utf-8")
    try:
        _figures(res, dossier / "figures")
    except Exception as e:  # noqa: BLE001
        print("figures non produites :", e)
    print(f"résumé écrit dans {dossier}")
    return res


def _f(x, pct=False, d=2):
    if x is None:
        return "n/a"
    return f"{100 * x:.0f} %" if pct else (f"{x:.{d}f}" if isinstance(x, float) else str(x))


def _markdown(res: dict) -> str:
    g = res["global"]
    lignes = ["# Résultats de la campagne", "", f"Généré le {res['genere']}, {res['executions']} exécutions.", "",
              "| Mesure | " + " | ".join(NOM_ARCH[a] for a in res["archs"]) + " |",
              "|---|" + "---|" * len(res["archs"])]
    rows = [("Soutenances placées (moyenne)", "taux_placement", True), ("Part de l'optimum atteinte", "ratio_optimum", True),
            ("Plannings complets (%)", "complet_pct", False), ("Règles violées (moyenne)", "violations", False),
            ("Préférences respectées", "score_preferences", True), ("Écart de charge (écart-type)", "ecart_charge", False),
            ("Messages A2A", "messages", False), ("Appels au LLM", "appels_llm", False), ("Tokens", "tokens", False),
            ("Durée (s)", "duree_s", False), ("Replis du LLM (%)", "replis_pct", False),
            ("Créneaux privés révélés", "revele_creneaux", False), ("Préférences révélées", "revele_preferences", False),
            ("Copies d'infos privées reçues par d'autres agents", "revele_expositions", False),
            ("Soutenances placées par réparation (vue globale)", "reparations", False),
            ("Imprévus : planning valide (%)", "imprevu_valide_pct", False),
            ("Imprévus : part de l'optimum", "imprevu_ratio_optimum", True),
            ("Imprévus : messages pour s'en remettre", "imprevu_messages", False)]
    for nom, k, pct in rows:
        lignes.append(f"| {nom} | " + " | ".join(_f(g[a][k], pct) for a in res["archs"]) + " |")
    lignes += ["", "## Par difficulté (soutenances placées / préférences / messages)", ""]
    lignes += ["| Architecture | " + " | ".join(NOM_DIFF[d] for d in res["difficultes"]) + " |",
               "|---|" + "---|" * len(res["difficultes"])]
    for a in res["archs"]:
        cells = []
        for d in res["difficultes"]:
            x = res["par_difficulte"][a][d]
            cells.append(f"{_f(x['taux_placement'], True)} / {_f(x['score_preferences'], True)} / {_f(x['messages'], d=0)}")
        lignes.append(f"| {NOM_ARCH[a]} | " + " | ".join(cells) + " |")
    if res["stabilite"]:
        lignes += ["", "## Stabilité (deux répétitions du même scénario)", ""]
        for a, s in res["stabilite"].items():
            lignes.append(f"- {NOM_ARCH[a]} : {s['scenarios_compares']} scénarios comparés, "
                          f"{_f(s['plannings_identiques_pct'], d=0)} % des affectations identiques, écart moyen de "
                          f"placement {_f(s['ecart_taux_placement'], True)}")
    return "\n".join(lignes) + "\n"


def _figures(res: dict, dossier: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    dossier.mkdir(parents=True, exist_ok=True)
    couleurs = {"p2p": "#3b82f6", "orchestrateur": "#f59e0b", "glouton": "#9ca3af", "solveur": "#10b981"}
    archs, diffs = res["archs"], res["difficultes"]

    def barres(cle, titre, fichier, pct=False, archs_=archs):
        fig, ax = plt.subplots(figsize=(8, 4.2), dpi=130)
        w = 0.8 / len(archs_)
        for i, a in enumerate(archs_):
            vals = [res["par_difficulte"][a][d][cle] or 0 for d in diffs]
            vals = [100 * v for v in vals] if pct else vals
            xs = [j + i * w for j in range(len(diffs))]
            ax.bar(xs, vals, w, label=NOM_ARCH[a], color=couleurs[a])
            for x, v in zip(xs, vals):
                ax.text(x, v, f"{v:.0f}" if v >= 10 else f"{v:.2f}", ha="center", va="bottom", fontsize=7)
        ax.set_xticks([j + w * (len(archs_) - 1) / 2 for j in range(len(diffs))], [NOM_DIFF[d] for d in diffs])
        ax.set_title(titre)
        if pct:
            ax.set_ylim(0, 105)
        ax.legend(fontsize=8)
        ax.spines[["top", "right"]].set_visible(False)
        fig.tight_layout()
        fig.savefig(dossier / fichier)
        plt.close(fig)

    barres("taux_placement", "Soutenances placées (%) selon la difficulté", "placement.png", pct=True)
    barres("score_preferences", "Préférences des enseignants respectées (%)", "preferences.png", pct=True)
    agents = [a for a in archs if a in ("p2p", "orchestrateur")]
    if agents:
        barres("messages", "Messages A2A échangés (planification initiale)", "messages.png", archs_=agents)
        barres("appels_llm", "Appels au LLM (planification initiale)", "appels_llm.png", archs_=agents)
        barres("duree_s", "Durée de la planification initiale (s)", "duree.png", archs_=agents)
        barres("revele_creneaux", "Créneaux privés révélés (informations distinctes)", "confidentialite.png", archs_=agents)
        barres("revele_expositions", "Copies d'informations privées reçues par d'autres agents", "expositions.png", archs_=agents)
        types = sorted({t for a in agents for t in res["imprevus_par_type"].get(a, {})})
        if types:
            fig, ax = plt.subplots(figsize=(8, 4.2), dpi=130)
            w = 0.8 / len(archs)
            for i, a in enumerate(archs):
                vals = [100 * (res["imprevus_par_type"].get(a, {}).get(t, {}).get("ratio_optimum") or 0) for t in types]
                ax.bar([j + i * w for j in range(len(types))], vals, w, label=NOM_ARCH[a], color=couleurs[a])
            noms = {"prof_malade": "enseignant malade", "salle_fermee": "salle fermée", "soutenance_ajoutee": "soutenance ajoutée"}
            ax.set_xticks([j + w * (len(archs) - 1) / 2 for j in range(len(types))], [noms.get(t, t) for t in types])
            ax.set_ylim(0, 105)
            ax.set_title("Après un imprévu : part de l'optimum atteinte (%)")
            ax.legend(fontsize=8)
            ax.spines[["top", "right"]].set_visible(False)
            fig.tight_layout()
            fig.savefig(dossier / "imprevus.png")
            plt.close(fig)


# =====================================================================================================================
# Pilote : essai court avant une campagne de nuit
# =====================================================================================================================


async def pilote(llm: str, modele: str, archs: list[str]) -> bool:
    dossier = RESULTS / f"pilote_{datetime.now():%Y%m%d_%H%M}"
    scns = [s for s in charger("dev") if s.difficulte in ("facile", "tres_serre")][:2]
    print(f"Pilote : {len(scns)} scénarios dev x {archs} avec LLM {llm} -> {dossier}")
    t0 = time.time()
    dossier.mkdir(parents=True, exist_ok=True)
    problemes = []
    durees = defaultdict(list)
    with (dossier / "runs.jsonl").open("a", encoding="utf-8") as out:
        for s in scns:
            for a in archs:
                print(f"  {s.id} ({s.difficulte}) {a} ...", end=" ", flush=True)
                try:
                    r = await _une(s, a, 1, llm, dossier, modele)
                except Exception as e:  # noqa: BLE001
                    problemes.append(f"{s.id} {a} : exception {type(e).__name__}: {e}")
                    print("EXCEPTION", e)
                    continue
                ligne = {"cle": _cle(s.id, a, 1), "repetition": 1, **_resume_run(r)}
                out.write(json.dumps(ligne, ensure_ascii=False) + "\n")
                i = r["initial"]
                durees[a].append(r["duree_s"])
                print(f"{i['placees']}/{i['soutenances']} placées, {i['violations']} viol., {i['messages']} msg, "
                      f"{i['appels_llm']} LLM ({i['replis']} replis), {r['duree_s']} s")
                if r.get("erreur"):
                    problemes.append(f"{s.id} {a} : erreur {r['erreur']}")
                if any(x["violations"] for x in [i, *r["imprevus"], r["final"]]):
                    problemes.append(f"{s.id} {a} : violation de règle dure")
                if a in ("p2p", "orchestrateur") and i["appels_llm"] == 0:
                    problemes.append(f"{s.id} {a} : aucun appel au LLM")
                if i.get("appels_llm") and i["replis"] / i["appels_llm"] > 0.2:
                    problemes.append(f"{s.id} {a} : trop de replis du LLM ({i['replis']}/{i['appels_llm']})")
    resumer(dossier)
    n_test = len(charger("test"))
    est = {a: statistics.mean(v) for a, v in durees.items()}
    total_1rep = sum(est.get(a, 0) for a in archs) * n_test
    print(f"\nDurée du pilote : {time.time() - t0:.0f} s. Durée moyenne par exécution : "
          + ", ".join(f"{a} {v:.0f} s" for a, v in est.items()))
    print(f"Estimation campagne test ({n_test} scénarios) : {total_1rep / 3600:.1f} h par répétition des agents.")
    if problemes:
        print("\nPROBLÈMES DÉTECTÉS :\n- " + "\n- ".join(problemes))
    else:
        print("\nPILOTE OK : aucune violation, aucune erreur, appels LLM présents, replis sous 20 %.")
    (dossier / "pilote.json").write_text(json.dumps({"problemes": problemes, "durees": est,
                                                       "estimation_h_par_repetition": total_1rep / 3600},
                                                      ensure_ascii=False, indent=1), encoding="utf-8")
    return not problemes


def main() -> None:
    ap = argparse.ArgumentParser(description="Campagne de mesures")
    ap.add_argument("--split", default="test")
    ap.add_argument("--archs", nargs="+", default=["p2p", "orchestrateur", "glouton", "solveur"])
    ap.add_argument("--repetitions", type=int, default=2)
    ap.add_argument("--llm", choices=["reel", "faux"], default="reel")
    ap.add_argument("--modele", default=MODELE, help="par défaut : config.toml")
    ap.add_argument("--dossier", default=None)
    ap.add_argument("--max-heures", type=float, default=None)
    ap.add_argument("--premiers", type=int, default=None, help="seulement les N premiers scénarios du split")
    ap.add_argument("--pilote", action="store_true")
    ap.add_argument("--resume-seul", action="store_true")
    args = ap.parse_args()
    dossier = Path(args.dossier) if args.dossier else RESULTS / ("campagne" if args.llm == "reel" else "campagne_faux")
    if args.resume_seul:
        resumer(dossier)
    elif args.pilote:
        ok = asyncio.run(pilote(args.llm, args.modele, [a for a in args.archs if a in ("p2p", "orchestrateur")]))
        raise SystemExit(0 if ok else 1)
    else:
        asyncio.run(campagne(args.split, args.archs, args.repetitions, args.llm, dossier, args.modele, args.max_heures,
                             args.premiers))


if __name__ == "__main__":
    main()
