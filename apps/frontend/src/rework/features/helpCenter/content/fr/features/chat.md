---
title: Les conversations
order: 20
description: Reprendre un échange, joindre un fichier, insérer un prompt, récupérer un document.
icon: forum
---

# Les conversations

Chaque échange avec un agent est une **conversation**. Elle conserve les
messages, les pièces jointes et les documents produits.

Comment poser une question et lire une réponse est traité dans
[Première conversation](/help/fr/getting-started/first-conversation) ; cette
page couvre le reste.

## Gérer ses conversations

La liste de gauche garde vos conversations. Un interrupteur **Grouper par
agent** bascule l'affichage (désactivé par défaut). Vous pouvez en **reprendre**
une, en **démarrer** une nouvelle, ou en **supprimer** une.

Quand vous démarrez une nouvelle conversation, le panneau de droite se ferme.
Pour revoir un fichier, rouvrez la conversation précédente et sélectionnez sa carte.

Cliquez sur la loupe dans **Conversations** pour retrouver un passage de vos
messages, des messages d'avancement de l'agent ou des réponses finales dans l'espace personnel ou d'équipe ouvert.
Chaque résultat affiche l'agent, le titre de la conversation et la date du
message. Le mot ou l'expression recherchée apparaît en gras dans l'extrait.
Cliquez sur un résultat pour ouvrir le message, brièvement surligné. Utilisez
**Voir plus de résultats** pour afficher jusqu'à cinq conversations de plus dès
qu'elles sont prêtes. Le groupe suivant se prépare pendant que vous consultez
les résultats. Si la recherche atteint sa limite de temps, **Réessayer** reprend
à l'endroit où elle s'est arrêtée. La modale indique quand tous les résultats
sont affichés et donne le nombre total de messages correspondants lorsqu'il est
disponible.

Pour renommer une conversation, cliquez sur son titre et modifiez-le
directement. Appuyez sur Entrée ou quittez le champ pour enregistrer, ou sur
Échap pour annuler.

Une conversation supprimée est **masquée immédiatement**, puis effacée
définitivement au terme du délai de rétention fixé par l'équipe. Sans délai
défini, l'effacement est immédiat.

## Repartir d'une réponse

Utilisez **Brancher à partir de cette réponse** pour ouvrir une conversation
distincte à partir d'une réponse terminée. La branche garde l'historique
jusqu'à cette réponse et reprend le titre de la source. Certaines réponses
anciennes peuvent ne pas proposer cette action.

Pour repartir de la dernière réponse, envoyez `/fork` seul dans le champ de saisie.
Si la préparation échoue, ouvrez la branche et choisissez **Relancer la préparation**
si cette option apparaît. Vous reprendrez la même branche.

Pendant la copie, un indicateur apparaît au centre de la conversation et
dans la liste à gauche. Le champ de saisie et les outils se réactivent dès
que la branche est prête. Elle récupère les pièces jointes
envoyées avant la réponse choisie et encore disponibles, ainsi que les exports
Office dont la version est identifiable. Vous pouvez reprendre l'édition dans
le chat si la réponse a enregistré l'état du document Word, PowerPoint Builder
ou Excel. Les fichiers créés par les agents Deep restent dans la source.

## Joindre un fichier

Vous pouvez joindre un fichier à un message. L'agent en tient compte dans
la conversation et dans les branches qui ont hérité de ce fichier. Pour
partager un document avec l'équipe, utilisez ses
[ressources](/help/fr/features/resources).

Joindre un fichier suppose que l'agent dispose du pack **Pièces jointes** ;
sinon le trombone n'apparaît pas.

## Connecter un outil externe

Quand un outil externe demande votre autorisation, utilisez l'icône de puzzle
près du champ de saisie pour ouvrir **Connexions aux outils externes**. Cliquez
sur l'icône de connexion à droite du serveur et terminez l'autorisation dans la
fenêtre qui s'ouvre. L'outil devient alors disponible dans la conversation.
Utilisez l'icône de déconnexion pour retirer le compte externe.

Les serveurs regroupés sous **SSO d'entreprise** partagent la même session.

## Suivre l'activité d'une réponse

La ligne d'activité affiche **Réflexion en cours...**, puis les outils
encore en cours. Leur nom reste affiché pendant les relances au sein d'une même activité.
La ligne indique **En attente de confirmation** lors d'une demande de validation.
Sélectionnez-la pour déplier le détail de cette activité.

Si le texte s'interrompt pendant plus d'une seconde et demie sans outil actif,
**Réflexion en cours...** apparaît sous le dernier paragraphe. Quand le modèle
prépare un livrable, un crayon accompagne le format annoncé (PowerPoint,
Excel, Word, HTML ou diagramme). Après un message d'avancement, le crayon
apparaît uniquement sous ce message. Si aucun message ne sépare les appels,
la préparation apparaît aussi en bas de l'activité dépliée. Dès que l'outil
démarre, sélectionnez son appel pour en consulter le détail.
Certains modèles annoncent l'outil seulement quand son contenu est prêt.

Pendant une tâche longue, l'agent peut expliquer brièvement ce qu'il a compris,
ses décisions et la prise en compte d'une précision, tout en poursuivant le
travail. Les outils déjà lancés restent au-dessus du message d'avancement,
même si leurs résultats arrivent plus tard. Une fois les appels terminés,
le titre résume les actions réalisées, par exemple **A lu et écrit des fichiers**
ou **A créé des livrables**. Le prochain outil démarre
une nouvelle ligne d'activité, même s'il s'agit du même outil. Lorsque la
réponse finale est prête, chaque message suivi d'un travail a son propre
volet **Étapes de travail**. Vous pouvez retrouver les activités et messages
d'avancement avant ou après une précision en ouvrant le volet correspondant.
Deux messages envoyés sans activité entre eux restent côte à côte.

Pendant le travail, vous pouvez lire jusqu'à trois lignes du début du dernier
raisonnement disponible sous l'activité en cours, même après un message
d'avancement ou quand les outils sont dépliés. Une vague parcourt ces lignes
tant que le raisonnement se poursuit. Sélectionnez l'aperçu pour ouvrir le
panneau de droite. L'aperçu disparaît pendant la consultation de ce raisonnement.

Si la réflexion est la seule activité, l'aperçu reste au-dessus de la réponse,
y compris dans l'historique, sans volet **Étapes de travail**. Si un outil a
été appelé, l'aperçu disparaît à la fin de la réponse.

Lorsque plusieurs outils travaillent en parallèle, l'en-tête affiche
uniquement le dernier outil démarré encore actif. Dépliez l'activité pour
voir chaque appel sur sa propre ligne.

Une vague discrète parcourt le libellé Réflexion en cours, puis l'icône
et le nom de chaque outil actif, y compris dans le détail déplié. Elle continue
entre deux appels et tant qu'un appel parallèle est encore en cours. Le libellé
devient statique lorsque la réponse commence à s'afficher après le dernier résultat.
Si vous avez activé la réduction des animations, les libellés et les aperçus
restent fixes et le volet s'ouvre et se ferme immédiatement.

Dépliez une activité pour voir les appels dans l'ordre et l'état de chacun
(succès, échec, en cours ou en attente de confirmation). Un globe signale une
recherche sur le web. Un journal indique la lecture d'une page web et un livre
ouvert celle d'un document. Les icônes de texte et d'image permettent de
repérer les extractions ciblées et les analyses d'images. Le crayon signale la
création ou la modification d'un fichier. Sélectionnez un appel pour consulter
sa requête, son résultat et sa durée d'exécution si elle est disponible.

Après la réponse, ouvrez **Étapes de travail** et dépliez une activité.
Si un raisonnement a été enregistré, sélectionnez **Voir le raisonnement**
au-dessus des appels. Le panneau présente les blocs
dans l'ordre, avec les outils associés et leur état. **Masquer les reformulations**
raccourcit les débuts de blocs qui répètent des phrases déjà affichées.
La copie reprend le texte affiché. L'historique reste intact.

À l'étape du parcours guidé qui présente l'activité de l'agent, vous pouvez
consulter le panneau de raisonnement et le fermer avec **Échap** sans quitter
l'étape. Si une infobulle est visible, **Échap** ferme d'abord l'infobulle.

Quand la réponse cite des pages web, dépliez **Sources** juste sous la réponse
pour accéder aux liens. Les sources documentaires apparaissent ensuite, puis
les éventuels fichiers générés.

## Choisir les sources de la réponse

**Documents uniquement** demande à l'agent de répondre à partir des documents,
sans compléter les informations manquantes par ses connaissances générales.
Ce mode inclut les pièces jointes de la conversation et les documents de l'équipe
lorsque les deux sources sont activées. Si l'agent n'autorise qu'une source, seule
celle-ci est recherchée. Si les documents ne contiennent pas la réponse, l'agent
reçoit la consigne de le signaler.

**Connaissances générales + documents** combine les sources documentaires
activées et les connaissances générales. **Connaissances générales** ne lance
pas de recherche documentaire.

## Choisir le modèle et le raisonnement

Le bouton à droite du champ de saisie indique le modèle de langage qui répond.
Une conversation démarre sur le modèle conseillé par l'agent. Ouvrez le bouton
pour choisir un autre modèle parmi ceux activés pour l'équipe : ce choix vaut
pour cette conversation seulement, et une nouvelle conversation repart du
modèle conseillé.

Quand le modèle sait raisonner, le même menu propose **Faible** ou **Élevé
(Raisonnement)**. Il démarre sur le réglage choisi par l'équipe pour ce modèle.
Le raisonnement donne des réponses plus réfléchies, mais plus lentes et plus
coûteuses.

Si le modèle choisi n'est plus disponible, un message le signale et la
conversation revient au modèle conseillé.

## Insérer un prompt

Plutôt que de retaper une demande récurrente, insérez le contenu d'un prompt
enregistré dans le champ de saisie, puis modifiez-le avant d'envoyer. C'est un
raccourci pour ce message, pas un réglage durable de la conversation.

Un prompt porteur d'une commande se lance plus court encore : tapez `/` dans le
champ de saisie, même s'il contient déjà du texte : voir
[Les commandes](/help/fr/features/commands).

## Reprendre un message envoyé

Dans un champ vide, la flèche du haut remet votre dernier message de la
conversation ; appuyez encore pour remonter, la flèche du bas pour revenir.
Modifiez le texte puis envoyez-le. Un message lancé par une commande revient
sous sa forme `/commande`.

## Récupérer un document produit

Certains agents produisent un fichier — un document rédigé, une présentation,
une page web. Il apparaît dans la conversation, d'où vous le téléchargez. Un
document rédigé en conversation s'obtient au format Word ou Markdown.

Quand un fichier généré s'ouvre dans le panneau de droite, cliquez sur
**Agrandir le panneau** (l'icône à quatre coins près de la croix) pour occuper
toute la largeur de la conversation. La barre latérale gauche reste visible
si elle était ouverte. Cliquez sur **Rétablir la vue côte à côte** pour
retrouver la largeur précédente. Dans une fenêtre étroite, le panneau occupe
déjà tout l'écran.

En cas de difficulté, voir
[Problèmes courants](/help/fr/troubleshooting/common-problems).
