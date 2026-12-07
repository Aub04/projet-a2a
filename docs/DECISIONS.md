# Journal des décisions

Chaque entrée donne la date, la décision, la raison et l'effet sur la comparaison entre les deux architectures.

## 17 au 20 novembre 2026 : version 1 (étiquette `v1`)

Première version réalisée par Aubin sur le thème « répartition des tâches de notre groupe de projet ». Elle a
validé plusieurs points repris dans la V2 : le SDK A2A officiel (`a2a-sdk` 1.3.0), le principe « le code vérifie les
contraintes dures, le LLM choisit parmi des options faisables », le générateur par solution cachée et la baseline.
Elle a aussi montré ses limites :

- une seule exécution réelle par architecture (17 novembre), sur un PC sans GPU : 11 s par appel au LLM, 31 min pour
  le pair-à-pair ;
- l'orchestrateur n'arrivait pas à faire tenir les heures de travail et retirait 5 tâches sur 15 ;
- les profils du groupe n'avaient pas été remplis par les membres, ce qui retirait son sens à la mesure de satisfaction ;
- ni interface de démonstration, ni campagne de mesures.

Une piste « chantier » (sous-traitants) a été explorée sur la branche `theme/chantier`.

## 6 décembre 2026 : nouveau contexte, les jurys de soutenance

- Décision : le banc d'essai devient l'organisation des jurys de soutenance d'une école d'ingénieurs fictive.
  Un agent par enseignant ; chaque soutenance demande un jury de deux enseignants dont au moins un expert du domaine,
  le tuteur de l'étudiant assiste mais ne juge pas, il faut une salle libre.
- Raison : le contexte « notre groupe » demandait des profils réels que le groupe ne pouvait pas réunir à temps.
  Le nouveau contexte est réaliste, compris immédiatement par un jury de soutenance, et il contient une vraie
  difficulté de coordination à plusieurs (deux jurés et le tuteur libres au même créneau, experts rares).
- Effet : aucun sur l'équité. Les deux architectures sont comparées sur les mêmes scénarios.

## 6 décembre 2026 : choix du modèle

- Mini-benchmark maison (`bench_modele/`) : 17 décisions types des agents (candidature, choix d'un binôme, relecture
  d'un planning, planification centrale, remplacement, échange), chacune avec une bonne réponse vérifiable par le code.
- Résultats sur le PC de démonstration (RTX 5070 Laptop 8 Go, i7-14650HX, 32 Go) :

| | qwen3:8b rapide | qwen3:8b avec réflexion | llama3.1:8b |
| --- | --- | --- | --- |
| JSON valide | 100 % | 100 % | 100 % |
| bonnes décisions | 64,7 % | 82,4 % | 55,9 % |
| temps médian par appel | 3,85 s | 11,09 s | 5,04 s |
| 8 appels simultanés | 16,2 s (gain 1,9) | | 23,4 s (gain 1,7) |

- Décision : `qwen3:8b` via Ollama, en local, 100 % sur le GPU. Les modèles plus récents (Qwen3.5, Gemma 4) n'ont pas
  pu être testés : ils demandent une version d'Ollama plus récente (installateur de 2 Go) et la connexion disponible
  ne dépassait pas 0,1 Mo/s. Changer de modèle ne demande que de modifier `LLMConfig.modele`.
- Mode « mixte » : la réflexion (thinking) n'est activée que pour les décisions complexes, plafonnée en tokens. Même
  règle par type de décision dans les deux architectures.

## 6 décembre 2026 : garde-fous

- Le code vérifie les contraintes dures avant de solliciter le LLM : chaque agent ne reçoit que des options faisables
  pour lui (créneaux libres, pas son propre tutoré, maximum de jurys). Les identifiants autorisés sont imposés par le
  schéma JSON (enum), le LLM ne peut donc pas inventer un créneau.
- La cohérence globale (deux tuteurs qui veulent le même enseignant au même créneau, planning d'ensemble sans conflit)
  reste le travail de la coordination : c'est ce que l'on compare.
- Pas d'appel au LLM quand il n'y a pas de choix (aucune option, une seule option, acceptation d'une attribution
  encore faisable, objection pour contrainte dure).
- Réponse JSON invalide : 2 relances avec le message d'erreur, puis repli sur la réponse calculée par le code
  (compté comme « repli »). Budget de 900 appels par exécution.

## 6 décembre 2026 : protocoles

Pair-à-pair (Contract Net) : l'agent du tuteur demande au service des salles les créneaux où une salle est libre,
garde ceux où il est libre lui-même, lance un appel à candidatures à ses collègues (en parallèle), reçoit les
candidatures (créneaux classés par préférence), calcule les binômes faisables (créneau commun, un expert), fait choisir
le meilleur par son LLM, réserve la salle, envoie les attributions. Chaque juré revérifie son agenda et accepte ou
refuse (pris entre-temps par un autre tuteur). En cas d'échec, option suivante, puis nouveau tour (3 au plus), puis
escalade. Tous les tuteurs travaillent en même temps : les conflits sont réels.

Orchestrateur : il demande à chaque agent ses disponibilités, expertises et préférences, construit le planning
(choix d'une option par soutenance parmi 4 options diversifiées calculées par le code), le code écarte les choix en
conflit et l'orchestrateur replanifie les soutenances restantes (4 passes au plus). Chaque agent relit sa partie et
accepte ou objecte en citant son profil. Les objections deviennent des interdits et l'orchestrateur replanifie (3 tours
de concertation au plus, puis il tranche). Il réserve ensuite toutes les salles en un seul message.

Service des salles : agent sans LLM, présent dans les deux architectures (ressource partagée).

Imprévus : injectés après la planification initiale, au même moment logique dans les deux architectures, dans l'ordre
du scénario. Le système prévient l'agent concerné (l'enseignant malade, le service des salles, le tuteur de la
nouvelle soutenance). En pair-à-pair, les tuteurs concernés relancent un Contract Net ; avec l'orchestrateur, il est
prévenu et replanifie la partie touchée.

Messages système (démarrer, imprévu) : ils jouent le rôle d'horloge de la simulation et ne sont pas comptés.

## 6 décembre 2026 : ressources rares

Premier essai avec le faux LLM sur la vitrine : en pair-à-pair, Mme Durand, seule experte disponible pour E07, avait
épuisé ses 3 jurys comme seconde jurée ailleurs. Avec l'orchestrateur, les 4 options proposées pour chaque soutenance
utilisaient souvent les mêmes jurés et créneaux, d'où des conflits en série.

Changements appliqués aux deux architectures : le classement des options ne favorise plus les jurys à deux experts
(un seul suffit), les options présentées à l'orchestrateur sont diversifiées (créneaux et binômes différents), le
prompt de candidature (commun) rappelle la capacité restante et qu'un non-expert proche de son maximum devrait la
garder pour ses domaines. Effet : pair-à-pair 12/12 sur la vitrine avec le faux LLM.

## 6 décembre 2026 : scénarios figés

- `dev` : 6 scénarios (graines 100 à 105 ; facile, serré, très serré, deux de chaque), pour la mise au point.
  SHA-256 : `292aa507b5137fbcd12cfec94e391710f32409386a2b0adb5036fabe8e4f9640`
- `test` : 21 scénarios (graines 1000 à 1020 ; 7 de chaque difficulté), utilisés seulement pour la campagne.
  SHA-256 : `f0b5fb9d64a402f2a907f170fd6fbcac670a6a211384f8cd6a0d0fbe390bc5aa` (vérifié par `tests/test_domaine.py`).
- 8 enseignants, 18 soutenances, 3 jours de 6 créneaux, 3 salles, 3 imprévus (enseignant malade un jour, salle fermée
  un jour, soutenance ajoutée). Une solution complète existe toujours avant les imprévus (solution cachée).
- Difficulté : disponibilités en plus de la solution cachée (80 %, 55 %, 35 %) et marge sur le maximum de jurys
  (+3, +1, +0).
- Vitrine de la démonstration : 8 enseignants avec une personnalité, 12 soutenances, vérifiée par le solveur exact
  (12/12 avant imprévus, 13/13 après).

## 6 décembre 2026 : premier essai avec le vrai modèle (orchestrateur, vitrine, transport HTTP)

- La planification centrale avec réflexion (`planifier`, plafond 5000 tokens) a dépassé le plafond deux fois sur deux
  (118 s et 93 s) sans conclure, puis a été relancée sans réflexion. La réflexion n'apportait donc rien et coûtait près
  de deux minutes par passe.
- Décision : `planifier` passe en mode rapide. Cette décision n'existe que dans l'architecture orchestrateur, l'équité
  par type de décision n'est pas touchée ; les décisions communes (`candidature`, `choix_jury`, `revue_planning`) gardent
  la même règle dans les deux architectures.
- Le planning proposé était valide (0 violation) : 8 soutenances sur 12 à la première passe, 11 à la deuxième ; la
  dernière (E04) n'avait plus aucune option sans conflit et a été escaladée. L'orchestrateur ne fait pas de retour
  arrière sur les soutenances déjà placées : c'est une limite connue, mesurée par l'écart à l'optimum.

## 6 décembre 2026 : orchestrateur, planification par lots et réparation

Constat avec le vrai modèle (vitrine) : en planifiant les 12 soutenances d'un coup, le modèle choisit des options qui
se gênent entre elles (6 conflits sur 12 à la première passe), et une objection retirait une soutenance même quand
aucune autre solution n'existait. Résultat : 10/12 alors que l'optimum est 12/12.

Changements (orchestrateur seulement, car ils reposent sur sa vue globale) :

- planification par lots de 4, des soutenances les plus contraintes (le moins d'options faisables) aux moins
  contraintes ; les options sont recalculées après chaque lot ;
- objection sans alternative : le jury d'origine est maintenu (l'objection est notée, et elle est dans la trace) ;
- réparation : une soutenance bloquée peut être placée en déplaçant une soutenance déjà placée. Le pair-à-pair n'a pas
  cette capacité, car aucun agent n'a la vue d'ensemble. C'est une différence d'architecture assumée : le nombre de
  soutenances placées grâce à une réparation est compté à part (`reparations`) pour que son effet soit visible.

Effet avec le faux LLM : vitrine 12/12 (au lieu de 11/12), dev_102 17/18, dev_105 17/18.

## 6 décembre 2026 : comptage des tokens de réflexion

Vérifié sur Ollama 0.21 : quand un format JSON est imposé, `eval_count` ne compte que les tokens de la réponse, pas
ceux de la réflexion (6 tokens annoncés pour 992 caractères de réflexion). Les tokens de sortie ajoutent donc une
estimation de la réflexion (4 caractères par token). La durée des appels, mesurée directement, reste l'indicateur de
coût le plus fiable.

## 6 décembre 2026 : premiers essais complets avec le vrai modèle (vitrine, transport HTTP)

| | Pair-à-pair | Orchestrateur |
| --- | --- | --- |
| planification initiale | 11/12, 438 messages, 107 appels | 11/12, 68 messages, 21 appels |
| durée totale (avec les 3 imprévus) | 3 min 24 | 7 min 56 |
| violations, replis | 0, 0 | 0, 0 |

En pair-à-pair, E09 (IA) n'est pas placée : Mme Martin, seule experte IA disponible en dehors de la tutrice, a
rempli ses 4 jurys ailleurs, et aucun agent n'a la vue d'ensemble pour le prévoir.

## 7 décembre 2026 : campagne interrompue, on garde 8 scénarios

La campagne de nuit (21 scénarios de test, 2 répétitions) a été arrêtée par le système pendant la nuit, faute de
mémoire. 8 scénarios ont été joués une fois par chaque architecture (31 exécutions). Deux corrections ont suivi :
le transport HTTP n'utilise plus de connexions persistantes (des connexions périmées faisaient échouer des messages
sous Windows) et la reprise refait les exécutions en panne. Décision du groupe : ne pas relancer, garder les 8
scénarios et le dire tel quel dans le rapport et les diapos (une passe, 3 pannes côté orchestrateur).

## 7 décembre 2026 : une seule interface, la démonstration « Organiser une soutenance »

Le Labo (cinq onglets, graphe, journal, campagne) était jugé trop chargé pour un jury qui découvre le sujet. Il est
remplacé par une seule page : on tape une soutenance (étudiant, sujet, jour), le modèle lit la phrase, puis le
pair-à-pair et l'orchestrateur la négocient en direct sur une semaine qui compte déjà 9 soutenances. Toutes les
mesures sont réunies dans un tableau, chacune avec sa définition et le fichier qui la calcule. Pour cela, une
soutenance peut désormais imposer son jour (`Soutenance.jour`). Style volontairement simple : fond blanc, traits
fins, deux couleurs. Les traces complètes restent dans `runs/`.
