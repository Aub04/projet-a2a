# Déroulé de la démonstration

Durée visée : 8 à 10 minutes. Tout tourne sur le PC portable (RTX 5070), sans internet.

## Avant de passer (15 minutes avant)

1. Brancher le secteur (le GPU est bridé sur batterie), désactiver la mise en veille, fermer les applications lourdes.
2. Vérifier qu'Ollama tourne et précharger le modèle (le premier chargement prend une dizaine de secondes) :

   ```bash
   curl http://localhost:11434/api/generate -d "{\"model\":\"qwen3:8b\",\"prompt\":\"ok\",\"keep_alive\":\"60m\"}"
   ```

3. Lancer le Labo et l'ouvrir en plein écran (F11) dans le navigateur :

   ```bash
   uv run python -m jurys_a2a.ui.server --ouvrir
   ```

   En haut à droite, la pastille doit indiquer « Ollama · qwen3:8b · 100 % GPU » et « Moteur réel ».
4. Onglet **Direct** : scénario « Session de soutenances de l'école (démo) », LLM « qwen3:8b (réel) », imprévus
   « Manuels (boutons) ». Ne pas lancer encore.
5. Onglet **Comparer** : choisir en A le pair-à-pair réel enregistré et en B l'orchestrateur réel enregistré sur la
   démo (voir « Exécutions de secours » plus bas), vitesse ×20. Ne pas lancer encore.

## Déroulé

| Temps | Écran | Ce qu'on montre | Ce qu'on dit |
| --- | --- | --- | --- |
| 0:00 | Diapo | le problème | « Nos agents ont organisé une session de soutenances comme celle que vous vivez. » 8 enseignants, 12 soutenances, 3 salles, 3 jours. |
| 1:00 | Labo, Direct | graphe des agents | Chaque rond est un agent IA, un vrai serveur A2A avec sa carte. Ils ne partagent rien : chacun ne connaît que le profil de son enseignant. |
| 1:30 | Direct, **Lancer** (pair-à-pair) | appels à candidatures (bleu), agents qui « réfléchissent » (rose) | Pas de chef : le tuteur de chaque étudiant lance un appel d'offres, les collègues répondent avec leurs créneaux préférés. Cliquer sur un agent : sa carte A2A, sa réflexion. |
| 3:00 | Direct, journal | une candidature avec son motif, un refus | Le modèle explique ses choix en citant le profil (« préfère le matin »). Le code vérifie toutes les règles : 0 violation. |
| 4:00 | Direct, bouton imprévu | « A. Ndiaye malade mardi » | Les tuteurs concernés relancent la négociation tout seuls. |
| 5:00 | Comparer, **Duel** | pair-à-pair et orchestrateur côte à côte, même horloge | L'orchestrateur collecte tout, planifie, puis chaque agent relit et objecte. Le pair-à-pair négocie. Regarder les compteurs : messages, appels au modèle, infos privées révélées. |
| 6:30 | Comparer, **Résultat final** | tableau final | Lire 3 chiffres : soutenances placées, messages, préférences révélées. |
| 7:00 | Campagne | figures | 21 scénarios figés, 3 niveaux de difficulté, 2 répétitions, comparés à l'optimum du solveur. |
| 8:30 | Diapo | conclusion | Quand choisir l'un ou l'autre. |

Le pair-à-pair en direct prend environ 4 à 5 minutes pour la planification initiale : on parle pendant qu'il tourne,
et on passe au duel enregistré sans attendre la fin si besoin (bouton **Arrêter**).

## Plans B

| Problème | Réaction |
| --- | --- |
| Ollama ne répond pas, pastille rouge | Direct, « Plan B : rejouer », choisir l'exécution réelle enregistrée, ×5 : exactement le même affichage. |
| Le modèle est lent (GPU pas utilisé, batterie) | Passer au duel enregistré (Comparer). |
| Le navigateur plante | Relancer la page : le flux reprend où il en était (reconnexion automatique). |
| Le serveur du Labo plante | Le relancer (commande ci-dessus) puis Plan B. |
| Le PC plante | Diapos seules : captures du Labo et figures de la campagne y sont. |

## Exécutions de secours

Les exécutions enregistrées sont dans `runs/` (une trace complète chacune) ; le Labo les liste par date, architecture
et scénario. Celles à utiliser pour la démo sont notées ici après vérification :

- pair-à-pair réel, vitrine : `20261206_160707_p2p_vitrine` (11/12 puis 12/13 après les imprévus, 3 min 24)
- orchestrateur réel, vitrine : `20261206_161032_orchestrateur_vitrine` (11/12 puis 12/13, 7 min 56)

Elles sont copiées dans `demo/replays/` (versionné) : le Labo les liste même sur un PC où `runs/` est vide.
