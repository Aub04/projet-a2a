# Résultats de la campagne

Généré le 2026-12-07T14:38:25, 31 exécutions.

| Mesure | Pair-à-pair | Orchestrateur | Glouton (sans IA) | Solveur exact |
|---|---|---|---|---|
| Soutenances placées (moyenne) | 94 % | 97 % | 98 % | 100 % |
| Part de l'optimum atteinte | 94 % | 97 % | 98 % | 100 % |
| Plannings complets (%) | 50 | 60 | 75 | 100 |
| Règles violées (moyenne) | 0 | 0 | 0 | 0 |
| Préférences respectées | 84 % | 74 % | 70 % | 97 % |
| Écart de charge (écart-type) | 0.19 | 0.19 | 0.08 | 0.15 |
| Messages A2A | 528.75 | 78.40 | 0 | 0 |
| Appels au LLM | 156 | 29.80 | 0 | 0 |
| Tokens | 120183.88 | 57720.20 | 0 | 0 |
| Durée (s) | 337.75 | 395.32 | 1.86 | 2.30 |
| Replis du LLM (%) | 0.00 | 0.00 | n/a | n/a |
| Créneaux privés révélés | 105.38 | 102.40 | 0 | 0 |
| Préférences révélées | 0 | 13.20 | 0 | 0 |
| Copies d'infos privées reçues par d'autres agents | 2086.50 | 115.60 | 0 | 0 |
| Soutenances placées par réparation (vue globale) | 0 | 0.80 | 0 | 0 |
| Imprévus : planning valide (%) | 100 | 100 | 100 | 100 |
| Imprévus : part de l'optimum | 93 % | 96 % | 95 % | 98 % |
| Imprévus : messages pour s'en remettre | 33.08 | 26.67 | 0 | 0 |

## Par difficulté (soutenances placées / préférences / messages)

| Architecture | facile | serré | très serré |
|---|---|---|---|
| Pair-à-pair | 100 % / 79 % / 545 | 94 % / 92 % / 503 | 83 % / 80 % / 543 |
| Orchestrateur | 100 % / 77 % / 82 | 100 % / 80 % / 82 | 92 % / 66 % / 73 |
| Glouton (sans IA) | 100 % / 66 % / 0 | 100 % / 77 % / 0 | 92 % / 67 % / 0 |
| Solveur exact | 100 % / 100 % / 0 | 100 % / 100 % / 0 | 100 % / 89 % / 0 |

## Stabilité (deux répétitions du même scénario)

- Pair-à-pair : 0 scénarios comparés, n/a % des affectations identiques, écart moyen de placement n/a
- Orchestrateur : 0 scénarios comparés, n/a % des affectations identiques, écart moyen de placement n/a
