# Questions probables de la tutrice et du jury

Réponses courtes, à dire avec vos mots. Entre crochets : où le montrer (fichier du code, page de démonstration, rapport).

## Le sujet

**Pourquoi des jurys de soutenance ?**
Il fallait un problème réel où plusieurs personnes doivent se coordonner avec des informations privées. Un jury, c'est
trois personnes (deux jurés et le tuteur) et une salle libres au même moment, avec des experts rares et des
préférences que chacun garde pour soi. Et le jury qui nous écoute a vécu exactement ce problème.

**Pourquoi avoir abandonné la première version ?**
Elle portait sur la répartition des tâches de notre groupe : il fallait que chaque membre remplisse un profil réel, ce
qui n'a pas été fait, et la mesure de satisfaction n'avait plus de sens. Elle tournait aussi sur un PC sans carte
graphique (31 minutes par exécution). Elle a validé les choix techniques repris ensuite et reste dans le dépôt
(étiquette `v1`). [docs/DECISIONS.md]

**Les données sont réelles ?**
Non, l'école est fictive. Les scénarios sont générés par programme, mais à partir d'un planning complet caché : on
sait qu'une solution existe toujours, et le solveur exact calcule le meilleur résultat possible pour comparer.
[src/jurys_a2a/domain/generator.py]

## A2A

**C'est vraiment du A2A ?**
Oui, avec le SDK officiel `a2a-sdk` 1.3.0 (spécification A2A 1.0). Chaque agent est un vrai serveur HTTP sur son
propre port, avec sa carte d'agent publiée à `/.well-known/agent-card.json` (nom, description, compétences). Les
agents s'envoient de vraies requêtes JSON-RPC `SendMessage` contenant des données JSON. On peut ouvrir la carte d'un
agent dans le navigateur pendant une exécution. [src/jurys_a2a/a2a_layer.py ; pendant une démonstration : http://127.0.0.1:9401/.well-known/agent-card.json]

**Pourquoi A2A plutôt que des appels de fonctions ?**
A2A rend chaque agent indépendant : il pourrait tourner sur une autre machine, avec un autre modèle, écrit par une
autre équipe. C'est ce qui rend la comparaison réaliste : les agents ne partagent pas de mémoire, ils ne savent que ce
qu'on leur envoie.

**Qu'est-ce qu'il y a dans un message ?**
Un message A2A contient une partie « données » au format JSON : `{type, de, a, contenu}`. Par exemple
`{"type": "candidature", "de": "martin", "a": "ndiaye", "contenu": {"soutenance": "E09", "creneaux": ["lun-11", …],
"motif": "…"}}`. [runs/<démonstration>/trace.jsonl, lignes `"kind": "message"`]

## Les deux architectures

**Comment marche le pair-à-pair ?**
C'est le protocole Contract Net, classique en multi-agents. Le tuteur de chaque étudiant demande au service des salles
les créneaux libres, envoie un appel à candidatures à ses collègues, reçoit leurs créneaux préférés, choisit le
binôme avec son modèle, réserve la salle et envoie les attributions. Chaque juré revérifie son agenda et accepte ou
refuse. En cas d'échec, il recommence (3 tours au plus) puis signale le cas à un humain.

**Et l'orchestrateur ?**
Un agent « responsable des soutenances » demande à chacun ses disponibilités et préférences, construit le planning
avec son modèle (par lots de 4, en commençant par les soutenances les plus difficiles), puis envoie à chacun sa
partie. Chacun relit et peut objecter en citant son profil ; l'orchestrateur replanifie (3 tours au plus) puis tranche.

**La comparaison est-elle équitable ?**
Oui, c'est ce qu'on a le plus surveillé : même modèle, même température (0,2), mêmes graines, mêmes scénarios, mêmes
imprévus au même moment, et surtout le même agent enseignant (même code, même consigne) dans les deux architectures.
Un test automatique vérifie que la consigne est identique. Seule la coordination change. [tests/test_protocoles.py]

**L'orchestrateur a une « réparation » que le pair-à-pair n'a pas, ce n'est pas injuste ?**
Déplacer une soutenance pour en caser une autre demande de voir tout le planning : c'est justement l'avantage d'un
chef. En pair-à-pair, aucun agent n'a cette vue. On compte à part les soutenances placées grâce à une réparation pour
que son effet soit visible.

## Le modèle

**Pourquoi qwen3:8b ?**
On l'a choisi avec un mini-benchmark de 17 décisions types de nos agents, chacune avec une bonne réponse vérifiable :
qwen3:8b fait 65 % de bonnes décisions en mode rapide et 82 % avec réflexion, contre 56 % pour llama3.1:8b, avec 100 %
de réponses JSON valides. Il tient entièrement dans la carte graphique de 8 Go. [bench_modele/ ; docs/DECISIONS.md]

**Pourquoi en local et pas ChatGPT ou Claude ?**
Confidentialité (les préférences des enseignants ne sortent pas de la machine), coût nul pour des centaines
d'exécutions, et résultats reproductibles (même version du modèle, même graine).

**Le modèle peut inventer un créneau ou se tromper ?**
Il ne peut pas inventer : le code calcule d'abord les options possibles et impose les identifiants autorisés dans le
format de la réponse. Il peut faire un mauvais choix parmi les options possibles, et c'est mesuré. Si sa réponse est
invalide, on la lui renvoie deux fois avec l'erreur ; ensuite le code applique une réponse par défaut, et c'est compté
comme « repli ». Sur nos essais avec le vrai modèle : 0 repli. [src/jurys_a2a/llm.py]

**C'est quoi la « réflexion » ?**
qwen3 peut raisonner avant de répondre (mode « thinking »). C'est plus juste mais plus lent. On l'active seulement pour
relire un planning, avec un plafond de longueur ; les décisions simples (se porter candidat, choisir un binôme) sont en
mode rapide. La même règle s'applique aux deux architectures.

**Alors l'IA ne sert à rien si le code vérifie tout ?**
Le code vérifie les règles d'une seule affectation à la fois. Le modèle choisit parmi plusieurs options valables : quel
créneau proposer, quel binôme retenir, s'il faut objecter. Il argumente avec le profil (« je préfère le matin »). Et
la cohérence d'ensemble, entre agents, n'est garantie par personne : c'est le travail de la coordination, donc ce
qu'on compare.

## Les chiffres

**Soutenances placées.** Nombre de soutenances qui ont un jury, un créneau et une salle dans le planning final. On le
compare au « meilleur possible », calculé par un solveur exact (OR-Tools CP-SAT de Google) sur le même scénario.
[src/jurys_a2a/domain/rules.py `metriques` ; src/jurys_a2a/domain/reference.py `solveur`]

**Règles violées.** À chaque changement du planning, un validateur vérifie toutes les règles : jury de deux personnes
dont un expert, tuteur jamais juré, tous disponibles, personne à deux endroits à la fois, maximum de jurys, une salle
ouverte et libre. Le résultat attendu est 0, et il l'est sur toutes nos exécutions.
[src/jurys_a2a/domain/rules.py `valider`]

**Préférences respectées.** Pour chaque enseignant, la part de ses jurys qui respecte chacune de ses préférences
mesurables (matin, éviter une demi-journée, maximum par jour, enchaîner sur une journée), puis la moyenne sur les
enseignants. 100 % = toutes respectées. [src/jurys_a2a/domain/rules.py `satisfaction_prof`]

**Messages A2A.** Chaque requête et chaque réponse entre deux agents compte pour un message. Les messages de
l'horloge de la simulation (démarrer, annoncer un imprévu) ne sont pas comptés. Le détail par type est dans `resultat.json` (champ `par_type`).
[src/jurys_a2a/bus.py]

**Informations privées révélées.** Chaque fois qu'un agent doit dévoiler un de ses créneaux libres ou une de ses
préférences à un autre agent, on le note : on compte les informations distinctes, et les copies reçues (une
information envoyée à 7 collègues compte 7 fois). [src/jurys_a2a/bus.py `reveler`]

**Appels au modèle et tokens.** Chaque décision prise par qwen3:8b. Les tokens de réflexion sont estimés, car Ollama
ne les compte pas quand on impose un format JSON (vérifié). La durée, mesurée directement, est l'indicateur le plus
fiable.

**Combien de fois avez-vous fait tourner ça ?**
Une campagne sur 21 scénarios figés (7 faciles, 7 serrés, 7 très serrés), chaque scénario joué deux fois par chaque
architecture, plus les deux références sans IA. Les scénarios ont été générés une fois pour toutes, leur empreinte est
vérifiée par les tests, et le système a été réglé sur 6 autres scénarios. [results/campagne/ ; rapport, partie 4]

**Pourquoi deux fois chaque scénario ?**
Le modèle ne répond pas toujours exactement pareil, et en pair-à-pair l'ordre d'arrivée des messages varie. Rejouer
montre si les résultats sont stables.

## Les limites (mieux vaut les dire avant qu'on vous les dise)

- un seul modèle, de 8 milliards de paramètres ;
- des scénarios fictifs, plus simples qu'une vraie école ;
- pas d'authentification entre agents (tout est en local) ;
- la préférence « j'aime juger tel domaine » est utilisée par les agents mais n'est pas mesurée dans le score.

## Si on vous demande de montrer

| Question | Où |
| --- | --- |
| « Montrez-moi un vrai message A2A » | `runs/<horodatage>_p2p_demande/trace.jsonl`, lignes `"kind": "message"` |
| « Montrez-moi ce que le modèle a pensé » | Page de démo : la phrase en italique sous chaque ligne « IA ». En entier (question, réflexion, réponse) : lignes `"kind": "llm"` de la trace |
| « Montrez-moi la carte d'un agent » | Pendant une démonstration : http://127.0.0.1:9401/.well-known/agent-card.json |
| « Où est le code de la règle X ? » | `src/jurys_a2a/domain/rules.py` |
| « Comment vous avez décidé ça ? » | `docs/DECISIONS.md`, daté et justifié |
| « Ça marche vraiment ? » | `uv run pytest` : 25 tests |
