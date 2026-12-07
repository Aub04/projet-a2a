"""Mini-benchmark de choix du modèle local (Ollama), sur les décisions types des agents de jurys.

Usage : py bench_modele/bench.py --models qwen3:8b qwen3.5:4b qwen3.5:9b gemma4:e4b
Mesures par modèle : JSON valide, bonne décision, temps par appel, débit (tokens/s), part du modèle sur le GPU,
débit en parallèle (8 agents qui appellent en même temps). Aucune dépendance externe (bibliothèque standard).
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from cases import build_cases  # noqa: E402

def _config_ollama() -> str:
    """Adresse d'Ollama lue dans config.toml (racine du dépôt), comme le reste du projet."""
    import os
    import tomllib
    f = Path(__file__).resolve().parents[1] / "config.toml"
    llm = tomllib.loads(f.read_text(encoding="utf-8")).get("llm", {}) if f.exists() else {}
    return (os.environ.get("JURYS_OLLAMA") or llm.get("ollama") or "http://localhost:11434").rstrip("/")


HOST = _config_ollama()
OUT = Path(__file__).parent / "resultats"


def post(path: str, payload: dict, timeout: float = 600) -> dict:
    req = urllib.request.Request(HOST + path, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def get(path: str) -> dict:
    with urllib.request.urlopen(HOST + path, timeout=30) as r:
        return json.loads(r.read())


def call(model: str, case: dict, seed: int, think: bool) -> dict:
    payload = {
        "model": model,
        "stream": False,
        "think": think,
        "format": case["schema"],
        "options": {"temperature": 0.2, "seed": seed, "num_ctx": 8192},
        "messages": [{"role": "system", "content": case["system"]}, {"role": "user", "content": case["user"]}],
    }
    t0 = time.perf_counter()
    try:
        r = post("/api/chat", payload)
    except urllib.error.HTTPError as e:
        return {"error": f"HTTP {e.code}: {e.read().decode(errors='replace')[:200]}", "latency": time.perf_counter() - t0}
    except Exception as e:  # noqa: BLE001
        return {"error": repr(e)[:200], "latency": time.perf_counter() - t0}
    lat = time.perf_counter() - t0
    content = r.get("message", {}).get("content", "")
    out = {
        "latency": lat,
        "content": content,
        "thinking_chars": len(r.get("message", {}).get("thinking") or ""),
        "eval_count": r.get("eval_count"),
        "prompt_eval_count": r.get("prompt_eval_count"),
        "tok_s": (r["eval_count"] / (r["eval_duration"] / 1e9)) if r.get("eval_duration") else None,
    }
    try:
        parsed = json.loads(content)
        out["json_ok"] = isinstance(parsed, dict)
    except json.JSONDecodeError:
        out["json_ok"] = False
        parsed = None
    if out["json_ok"]:
        try:
            ok, why = case["check"](parsed)
        except Exception as e:  # noqa: BLE001
            ok, why = False, f"réponse mal formée : {e!r}"[:120]
        out["correct"], out["why"] = ok, why
    else:
        out["correct"], out["why"] = False, "JSON invalide"
    return out


def gpu_share(model: str) -> float | None:
    for m in get("/api/ps").get("models", []):
        if m.get("name") == model or m.get("model") == model:
            return round(100 * m.get("size_vram", 0) / max(m.get("size", 1), 1), 1)
    return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", nargs="+", required=True)
    ap.add_argument("--seeds", nargs="+", type=int, default=[1, 2, 3])
    ap.add_argument("--think-seeds", nargs="*", type=int, default=[1], help="graines testées avec réflexion activée")
    ap.add_argument("--parallel", type=int, default=8)
    args = ap.parse_args()

    cases = build_cases()
    OUT.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    log = (OUT / f"appels_{stamp}.jsonl").open("w", encoding="utf-8")
    summary = []

    for model in args.models:
        print(f"\n=== {model}", flush=True)
        # décharge les autres modèles pour mesurer chacun seul sur le GPU
        for m in get("/api/ps").get("models", []):
            if m["name"] != model:
                post("/api/generate", {"model": m["name"], "keep_alive": 0})
        warm = call(model, cases["A1_cand_pref_matin"], 0, False)
        if "error" in warm:
            print("  indisponible :", warm["error"])
            summary.append({"model": model, "error": warm["error"]})
            continue
        share = gpu_share(model)
        print(f"  chargé, {share} % sur le GPU (premier appel {warm['latency']:.1f} s)", flush=True)
        row = {"model": model, "gpu_pct": share}
        for think, seeds in ((False, args.seeds), (True, args.think_seeds)):
            res = []
            for cid, case in cases.items():
                for seed in seeds:
                    r = call(model, case, seed, think)
                    r.update(model=model, case=cid, seed=seed, think=think)
                    log.write(json.dumps(r, ensure_ascii=False) + "\n")
                    log.flush()
                    res.append(r)
                    mark = "ok " if r.get("correct") else "KO "
                    print(f"  {'think' if think else 'rapide'} {cid:<28} s{seed} {mark}{r.get('latency', 0):5.1f}s  {r.get('why', r.get('error', ''))}", flush=True)
            valid = [r for r in res if "error" not in r]
            key = "think" if think else "rapide"
            if not valid:
                row[key] = {"error": res[0].get("error") if res else "aucun appel"}
                continue
            fam = {}
            for r in valid:
                fam.setdefault(r["case"][0], []).append(r["correct"])
            row[key] = {
                "appels": len(valid),
                "json_ok_pct": round(100 * sum(r["json_ok"] for r in valid) / len(valid), 1),
                "correct_pct": round(100 * sum(r["correct"] for r in valid) / len(valid), 1),
                "par_famille_pct": {k: round(100 * sum(v) / len(v)) for k, v in sorted(fam.items())},
                "latence_med_s": round(statistics.median(r["latency"] for r in valid), 2),
                "latence_max_s": round(max(r["latency"] for r in valid), 2),
                "tok_s_med": round(statistics.median(r["tok_s"] for r in valid if r.get("tok_s")), 1),
            }
        # débit en parallèle : N agents qui répondent en même temps à un appel d'offres
        case = cases["A1_cand_pref_matin"]
        t0 = time.perf_counter()
        with ThreadPoolExecutor(args.parallel) as ex:
            par = list(ex.map(lambda s: call(model, case, 100 + s, False), range(args.parallel)))
        wall = time.perf_counter() - t0
        seq = row.get("rapide", {}).get("latence_med_s") or 0
        row["parallele"] = {
            "agents": args.parallel,
            "duree_totale_s": round(wall, 2),
            "equivalent_sequentiel_s": round(seq * args.parallel, 2),
            "gain": round(seq * args.parallel / wall, 2) if wall else None,
        }
        print(f"  parallèle : {args.parallel} appels en {wall:.1f} s (séquentiel estimé {seq * args.parallel:.1f} s)")
        summary.append(row)

    log.close()
    (OUT / f"resume_{stamp}.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print("\n" + json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
