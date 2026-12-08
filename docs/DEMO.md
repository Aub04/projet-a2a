# Déroulé de la démonstration

Durée visée : 8 à 10 minutes. Tout tourne sur le PC portable (RTX 5070), sans internet.
Une seule page : « Organiser une soutenance ».

## Avant de passer (15 minutes avant)

1. Brancher le secteur (le GPU est bridé sur batterie), désactiver la mise en veille, fermer les applications lourdes.
2. Vérifier qu'Ollama tourne et précharger le modèle (le premier chargement prend une dizaine de secondes) :

   ```bash
   curl http://localhost:11434/api/generate -d "{\"model\":\"qwen3:8b\",\"prompt\":\"ok\",\"keep_alive\":\"60m\"}"
   ```

3. Lancer la démonstration et l'ouvrir en plein écran (F11) :

   ```bash
   uv run python -m jurys_a2a.ui.server --scenario vitrine --ouvrir
   ```

   La soutenance se fait sur la semaine « vitrine », celle que racontent les diapos 9 et 10. Sans l'option, le serveur
   prend la semaine « confidentiel » (notes privées), où les deux cas de la démo se terminent autrement.

4. Essai à blanc, sans le modèle : ouvrir http://127.0.0.1:8000/?llm=faux et cliquer sur le premier exemple. Les deux
   colonnes doivent se remplir en une seconde. Revenir ensuite sur http://127.0.0.1:8000/ (vrai modèle).

## Déroulé

| Temps | Écran | Ce qu'on montre | Ce qu'on dit |
| --- | --- | --- | --- |
| 0:00 | Diapo | le problème | « Nos agents ont organisé une session de soutenances comme celle que vous vivez. » |
| 1:00 | Page d'accueil, « Les enseignants » | les 8 enseignants, leurs expertises et préférences | Chaque enseignant a son agent IA, un vrai serveur A2A. Ses préférences sont privées : il ne les confie qu'à son agent. La semaine compte déjà 9 soutenances. |
| 1:30 | Exemple « Inès Dubois, cybersécurité, mardi », « Comparer les deux » | la ligne de compréhension, puis les deux colonnes | Le modèle a lu la phrase (étudiant, domaine, jour, tuteur). À gauche, le tuteur demande à ses 7 collègues qui peut juger ; chacun répond avec son IA. À droite, l'orchestrateur propose, les personnes concernées relisent. De 30 s (pair-à-pair) à 1 min 30 (orchestrateur). |
| 2:30 | Résultat et bilan | jour, salle, jury ; le tableau de bord en bas (une case par mesure, une barre par architecture) | Même résultat, coûts différents : plus de messages et des informations privées dévoilées en pair-à-pair. Cliquer sur « source » pour montrer d'où vient un chiffre ; « Voir toutes les mesures en tableau » pour le détail. |
| 3:30 | Exemple « Yanis Morel, cybersécurité, lundi » | les deux colonnes | Le cas difficile : un peu moins de 2 min. Pendant que ça tourne, ouvrir « Comment ça marche » (bouton en haut à droite). |
| 6:00 | Résultat | le pair-à-pair échoue, l'orchestrateur réussit | Le pair-à-pair explique pourquoi (expert absent, autre expert au maximum de jurys). L'orchestrateur voit tout le planning : il déplace d'autres soutenances pour libérer un juré. |
| 6:30 | Diapos | résultats sur 8 sessions complètes | Une demande ne suffit pas pour conclure : voici les mesures sur des semaines entières, face à l'optimum du solveur. |
| 8:30 | Diapo | conclusion | Quand choisir l'un ou l'autre. |

Temps mesurés le 07/12 avec le vrai modèle, les deux architectures en même temps : environ 40 s pour un cas simple ;
pour « cybersécurité, lundi », 138 s pour le pair-à-pair (sans solution) et 160 s pour l'orchestrateur.

## Plans B

| Problème | Réaction |
| --- | --- |
| Ollama ne répond pas ou le modèle est trop lent | Passer sur http://127.0.0.1:8000/?llm=faux : mêmes agents et mêmes messages A2A, mais le code répond à la place du modèle (le dire). |
| « Une démonstration est déjà en cours » | Attendre la fin de la précédente, ou relancer le serveur. |
| Le navigateur plante | Recharger la page et relancer la demande. |
| Le serveur plante | Le relancer (commande ci-dessus). |
| Le PC plante | Diapos seules : les captures et les résultats y sont. |

## Si on demande les détails

Chaque démonstration laisse sa trace complète dans `runs/<horodatage>_<architecture>_demande/` : `trace.jsonl`
(chaque message A2A, chaque appel au modèle avec sa question, sa réflexion et sa réponse) et `resultat.json` (les
chiffres du tableau). Voir aussi `docs/QUESTIONS_JURY.md`.
