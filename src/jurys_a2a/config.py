"""Configuration lue dans `config.toml` (racine du dépôt) : nom du modèle et adresse d'Ollama.

Ordre de priorité : variable d'environnement (JURYS_MODELE, JURYS_OLLAMA), puis config.toml. Sans nom de modèle,
le programme s'arrête avec un message clair (pas de nom de modèle de secours caché dans le code).
Aucun autre fichier ne doit écrire le nom du modèle en dur : il importe MODELE et OLLAMA d'ici.
"""

from __future__ import annotations

import os
import tomllib
from pathlib import Path

RACINE = Path(__file__).resolve().parents[2]
FICHIER = RACINE / "config.toml"


def _lire() -> dict:
    try:
        with FICHIER.open("rb") as f:
            return tomllib.load(f).get("llm", {})
    except FileNotFoundError:
        return {}


_llm = _lire()
MODELE: str = os.environ.get("JURYS_MODELE") or _llm.get("modele") or ""
if not MODELE:
    raise RuntimeError(f"nom du modèle introuvable : renseignez [llm] modele dans {FICHIER}")
OLLAMA: str = (os.environ.get("JURYS_OLLAMA") or os.environ.get("OLLAMA_HOST_UI") or _llm.get("ollama")
               or "http://localhost:11434").rstrip("/")
