# Jurys A2A : pair-à-pair ou orchestrateur ?

Projet métier IR5 (ESAIP). Nous comparons deux organisations d'un même système multi-agents basé sur le protocole
**A2A** (Agent2Agent), sur un problème concret : **organiser les jurys de soutenance d'une école d'ingénieurs**.

Chaque enseignant est représenté par un agent IA (LLM local). L'agent connaît le profil privé de son enseignant :
créneaux libres, domaines d'expertise, nombre maximal de jurys, étudiants dont il est tuteur, préférences
(« pas le mercredi après-midi », « plutôt le matin »...). Chaque soutenance demande un jury de deux enseignants dont au
moins un expert du sujet ; le tuteur assiste mais ne juge pas ; il faut une salle libre.

- **Pair-à-pair** : pas de chef. Le tuteur de chaque étudiant lance un appel à candidatures (Contract Net), ses
  collègues proposent des créneaux, il choisit le binôme, les jurés confirment.
- **Orchestrateur** : un agent « responsable des soutenances » collecte les informations, construit le planning, chaque
  agent le relit et objecte si besoin, l'orchestrateur révise.
- **Références sans IA** : un algorithme glouton, et un solveur exact (OR-Tools) qui donne le meilleur planning possible.

Les agents enseignants sont exactement les mêmes dans les deux architectures : seule la coordination change. Le code
vérifie toutes les règles dures avant de solliciter le LLM ; le LLM choisit, argumente et négocie.

## Installation

Prérequis : Windows, Linux ou macOS, [uv](https://docs.astral.sh/uv/), [Ollama](https://ollama.com) et idéalement un
GPU NVIDIA de 8 Go.

```bash
git clone https://github.com/Aub04/projet-a2a.git
cd projet-a2a
uv sync                      # crée .venv avec les versions épinglées
ollama pull <modele>         # le modèle indiqué dans config.toml (environ 5 Go)
uv run pytest                # tests sans LLM (faux LLM), environ 30 s
```

## Configuration

Le nom du modèle et l'adresse d'Ollama sont dans `config.toml`, à la racine. Pour essayer un autre modèle : le
télécharger (`ollama pull <nom>`), changer `modele`, relancer. Une variable d'environnement `JURYS_MODELE` passe avant
le fichier, pour un essai ponctuel.

## Le scénario de la démonstration : des informations qu'aucun solveur ne voit

Par défaut, la démonstration utilise le scénario `confidentiel` : la même école que la vitrine, mais certains
enseignants ont confié à leur seul agent des notes privées en langage libre (conflit d'intérêts, absence hors agenda,
créneau libérable en dernier recours). Un solveur exact ne connaît que l'agenda officiel : il propose des jurys qui
paraissent valides mais ne tiennent pas en réalité. Les agents lisent leurs notes avec le modèle et refusent, objectent
ou se libèrent, sans les dévoiler. Demandes prévues : « Inès Dubois, cybersécurité, mardi » (conflit d'intérêts et
créneau libéré), « Yanis Morel, cybersécurité, lundi » (absence hors agenda), « Léo Fournier, IA, mardi » (témoin :
aucune note en jeu, le solveur suffit). Détail : `src/jurys_a2a/domain/confidentiel.py`.

## Lancer

```bash
# La démonstration « Organiser une soutenance » : http://127.0.0.1:8000
# (ajouter ?llm=faux à l'adresse pour essayer sans le modèle : réponses du code, instantanées)
uv run python -m jurys_a2a.ui.server --ouvrir
# l'ancien scénario (sans notes privées), sur un autre port pour comparer les deux
uv run python -m jurys_a2a.ui.server --scenario vitrine --port 8001

# Une exécution en ligne de commande (faux LLM : quelques secondes ; reel : le modèle de config.toml sur le GPU)
uv run python -m jurys_a2a.runner --scenario vitrine --arch p2p --llm faux --verbeux
uv run python -m jurys_a2a.runner --scenario vitrine --arch orchestrateur --llm reel --verbeux

# Campagne de mesures : d'abord le pilote (vérifications et estimation de durée), puis la campagne
uv run python -m jurys_a2a.campagne --pilote
uv run python -m jurys_a2a.campagne --split test --repetitions 2
uv run python -m jurys_a2a.campagne --resume-seul      # régénère tableaux et figures
```

Architectures : `p2p`, `orchestrateur`, `glouton`, `solveur`. Scénarios : `vitrine` (démo), `dev_100` à `dev_105`
(mise au point), `test_1000` à `test_1020` (campagne, figés).

## Résultats

- `runs/<id>/` : une exécution (démonstration ou ligne de commande) : `trace.jsonl` (chaque message A2A, chaque appel au
  LLM avec sa question, sa réflexion et sa réponse, chaque changement du planning) et `resultat.json`.
- `results/campagne/` : `runs.jsonl` (une ligne par exécution), `resume.md`, `resume.json`, `summary.csv`,
  `figures/*.png`, `meta.json` (machine, GPU, version d'Ollama, modèle, commit), traces complètes dans `runs/`.
- `bench_modele/` : mini-benchmark qui a servi à choisir le modèle.

## Organisation du code

```
src/jurys_a2a/
  domain/models.py      modèle de données (enseignants, soutenances, créneaux, salles, imprévus, planning)
  domain/rules.py       règles dures, validateur, mesures (placement, préférences, charge), options faisables
  domain/generator.py   générateur par solution cachée ; splits dev et test figés
  domain/vitrine.py     scénario de la démonstration
  domain/reference.py   glouton et solveur exact (OR-Tools CP-SAT)
  a2a_layer.py          serveurs A2A (a2a-sdk 1.3.0), cartes d'agent, transports HTTP et mémoire
  agents.py             agent enseignant (commun), service des salles, orchestrateur
  prompts.py            prompts, schémas JSON, réponses par défaut du code
  llm.py                client Ollama (mode mixte, relances, repli) et faux LLM
  bus.py                journal d'événements (trace JSONL, diffusion en direct)
  runner.py             une exécution complète (planification, imprévus, mesures)
  campagne.py           campagne de mesures, résumé et figures
  demande.py            démonstration : lire une demande, organiser la semaine, négocier, mesurer
  ui/                   page web de la démonstration « Organiser une soutenance »
docs/
  DECISIONS.md          journal des décisions (dates, raisons, effet sur la comparaison)
  CONCEPTION.md         architecture du système et des deux protocoles
  DEMO.md               déroulé minute par minute de la démonstration, plan B
  QUESTIONS_JURY.md     questions probables du jury et réponses, avec où le montrer
```

La première version du projet (thème « répartition des tâches de notre groupe ») reste disponible avec l'étiquette
git `v1`.
