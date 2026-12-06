# Conception

## Le problème

Une école organise sur 3 jours (lundi à mercredi, créneaux d'une heure : 9h, 10h, 11h, 14h, 15h, 16h) les
soutenances de ses étudiants, dans 3 salles. Pour chaque soutenance il faut :

- un jury de **deux enseignants**, dont **au moins un expert** du domaine du sujet (niveau 4 ou 5 sur 5) ;
- le **tuteur** de l'étudiant présent (il assiste mais ne juge pas, il ne peut donc pas être juré) ;
- les deux jurés et le tuteur **libres** à ce créneau, et une **salle** ouverte et libre ;
- chaque enseignant fait au plus son **nombre maximal de jurys**.

Ce sont les règles dures : un planning qui en viole une est invalide. Viennent ensuite les préférences, propres à
chaque enseignant et privées : « plutôt le matin », « pas le mercredi après-midi », « pas plus de 2 jurys par jour »,
« enchaîner mes jurys sur une même journée », « j'aime juger les sujets d'IA ».

Pendant la session surviennent des imprévus : un enseignant malade pour une journée, une salle fermée, une soutenance
ajoutée au dernier moment.

## Les agents

| Agent | Rôle | LLM |
| --- | --- | --- |
| Agent enseignant (un par enseignant) | connaît le profil privé de son enseignant ; se porte candidat, choisit un jury, accepte ou objecte | oui |
| Service des salles | tient le registre des réservations ; répond aux demandes ; annonce les fermetures | non |
| Orchestrateur (architecture 2 seulement) | collecte, construit le planning, gère la concertation et les imprévus | oui |

Tous les agents sont de vrais serveurs A2A (SDK officiel `a2a-sdk` 1.3.0) : chacun publie sa carte
(`/.well-known/agent-card.json`, nom, description, compétences) et reçoit des messages JSON-RPC. Un message est une
`DataPart` JSON `{type, de, a, contenu}`.

## Architecture 1 : pair-à-pair (Contract Net)

Pas de chef. L'agent du **tuteur** de chaque étudiant organise la soutenance de son étudiant.

```
tuteur ──creneaux_libres──▶ salles            « où une salle est-elle libre ? »
tuteur ──appel_candidatures──▶ collègues       (en parallèle, tous les tuteurs en même temps)
collègue ──candidature (créneaux préférés) / declin──▶ tuteur      [LLM : candidature]
tuteur : calcule les binômes faisables, fait choisir le meilleur   [LLM : choix_jury]
tuteur ──reservation_salle──▶ salles
tuteur ──attribution──▶ juré 1, juré 2
juré ──acceptation / refus──▶ tuteur          (refus si pris entre-temps par un autre tuteur)
échec : annulation + liberation_salle, option suivante ; 3 tours au plus, puis escalade à un humain
```

Ce que l'on observe : beaucoup de messages, des conflits réels (deux tuteurs veulent le même enseignant au même
créneau), mais chaque enseignant ne révèle que ce qui concerne la soutenance en question.

## Architecture 2 : orchestrateur

```
orchestrateur ──demande_infos──▶ chaque enseignant ──infos (disponibilités, expertises, préférences)──▶
orchestrateur ──etat_salles──▶ salles
orchestrateur : choisit une option par soutenance (4 options faisables calculées par le code)   [LLM : planifier]
                le code écarte les choix en conflit ; l'orchestrateur replanifie les restantes (4 passes)
orchestrateur ──proposition (la part de chacun)──▶ chaque enseignant
enseignant ──avis (accepte / objections motivées par le profil)──▶ orchestrateur   [LLM : revue_planning]
objections : créneau interdit pour cet enseignant, replanification ; 3 tours au plus, puis l'orchestrateur tranche
orchestrateur ──reservation_lot──▶ salles ; ──planning_final──▶ chaque enseignant
```

Ce que l'on observe : peu de messages, une vue globale, mais tous les profils privés transitent par l'orchestrateur,
et tout repose sur lui (point unique de défaillance, goulot d'étranglement).

## Imprévus

Injectés après la planification initiale, dans le même ordre, pour les deux architectures :

- **enseignant malade** : ses jurys de la journée sont annulés. Pair-à-pair : il prévient les tuteurs (`desistement`),
  qui relancent un appel à candidatures. Orchestrateur : il le prévient (`signalement_imprevu`) et replanifie.
- **salle fermée** : le service des salles annule les réservations du jour, prévient les tuteurs (pair-à-pair) ou
  l'orchestrateur, qui relogent les soutenances (autre salle, sinon autre créneau).
- **soutenance ajoutée** : le tuteur l'organise (pair-à-pair) ou demande à l'orchestrateur de l'ajouter.

## Garde-fous : le code vérifie, le LLM choisit

Le LLM ne voit jamais d'option impossible : le code calcule les options faisables (créneaux libres, expertise,
maximum de jurys, salle), et les identifiants autorisés sont imposés par le schéma JSON de la réponse (`enum`).
Le LLM choisit, classe, argumente et négocie. Toute réponse invalide est relancée deux fois avec le message d'erreur,
puis remplacée par la réponse par défaut du code (comptée comme « repli »). Le validateur vérifie le planning complet
à chaque étape.

## Équité de la comparaison

- même modèle (`qwen3:8b`, Ollama local), même température (0,2), même graine, mêmes scénarios ;
- même classe d'agent enseignant et même prompt système dans les deux architectures ;
- même règle de réflexion par type de décision ;
- mêmes imprévus au même moment logique ;
- mêmes mesures, calculées par le même code ;
- deux références sans IA : glouton et solveur exact (optimum).

## Mesures

| Mesure | Ce qu'elle dit |
| --- | --- |
| soutenances placées, part de l'optimum | efficacité (l'optimum vient du solveur exact) |
| règles violées | sécurité (doit rester à 0) |
| préférences respectées | qualité vue par les enseignants |
| écart de charge | équité entre enseignants |
| messages A2A, appels au LLM, tokens, durée | coût de la coordination |
| créneaux et préférences révélés à un autre agent | confidentialité |
| après chaque imprévu : validité, part de l'optimum, messages | robustesse |
| deux répétitions du même scénario | stabilité |
