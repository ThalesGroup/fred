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

Cliquez sur la loupe dans **Conversations** pour retrouver un passage de vos
messages ou des réponses finales dans l'espace personnel ou d'équipe ouvert.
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

Dans les conversations compatibles, la compaction peut se lancer automatiquement
quand la fenêtre de contexte du modèle choisi se remplit, y compris pendant
un échange qui utilise des outils. Vous pouvez relire les messages d'origine
dans la conversation.
Pendant le résumé, un repère centré entre deux traits précise si la compaction
est automatique ou manuelle.
Le fil affiche **Contexte compacté automatiquement** avant la réponse qui
utilise le résumé, ou **Contexte compacté manuellement** après la dernière
réponse quand vous lancez la commande. Ces repères restent visibles après
rechargement.

- La **fenêtre de contexte**, dans le compositeur, indique la place que prend
  l'historique conservé pour le prochain échange. Quand la couronne est
  disponible, survolez-la ou utilisez Tab pour l'atteindre et voir les
  jetons utilisés, le budget du modèle et le pourcentage restant. L'estimation
  se met à jour après une réponse, un changement de modèle ou `/compact`.
  Dans une conversation avec un workflow compatible, la couronne mesure la
  mémoire conversationnelle commune. Chaque étape peut ajouter ses propres données à l'appel au modèle.
- Le compteur de **jetons traités**, en haut du fil, additionne les totaux
  déclarés pour les appels au modèle enregistrés. L'historique compte à
  chaque envoi. Survolez le compteur ou utilisez Tab pour voir les entrées
  et sorties lorsque leur détail est complet. La ligne **Entrée** indique
  la part lue en cache quand la mesure est disponible.

Les jetons lus depuis le cache du fournisseur font partie des jetons d'entrée
et occupent de la place dans la fenêtre de contexte.

## Repartir d'une réponse

Utilisez **Brancher à partir de cette réponse** pour ouvrir une conversation
distincte à partir d'une réponse terminée. La branche garde l'historique
jusqu'à cette réponse et reprend le titre de la source. Certaines réponses
anciennes peuvent ne pas proposer cette action.
Si la branche a besoin d'un résumé, l'agent le construit à partir des échanges
jusqu'à la réponse choisie.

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

La ligne d'activité affiche **Réflexion en cours...**, puis le dernier outil
lancé. Le nom reste affiché pendant les relances du même outil. La ligne
indique **En attente de confirmation** lors d'une demande de validation, puis
résume la durée à la fin de la réponse. Sélectionnez-la pour déplier la trace
d'exécution de cette réponse.

Pendant la réponse ou une attente de confirmation, la ligne repliée affiche
juste en dessous le début du dernier raisonnement disponible, dès avant le
premier outil. Les trois premières lignes restent lisibles au fil de l'arrivée
du texte. Sélectionnez l'aperçu pour lire le raisonnement complet ou dépliez la
ligne d'activité pour le retrouver dans la chronologie. À la fin, la ligne
repliée résume la durée.

Une vague de couleurs discrète parcourt le libellé Réflexion en cours et le
nom de l'outil, jusqu'aux tentatives en cours dans
le détail déplié. Le résumé final est statique.

Les appels consécutifs du même outil partagent une ligne. Sa pastille reste
verte tant que le groupe est en cours. Quand l'agent passe à un autre outil ou
termine son tour, la pastille passe au rouge si toutes les tentatives ont
échoué.

Le statut s'affiche à côté du nom de l'outil. Quand le groupe est replié, le
début de son dernier raisonnement apparaît juste en dessous.
Dépliez le groupe pour retrouver les raisonnements reçus entre ses tentatives,
numérotées dans l'ordre. Des appels lancés ensemble peuvent partager un même bloc.
Quand l'agent change d'outil, le raisonnement qui
précède le changement apparaît entre les lignes d'outils. Sélectionnez une
tentative ou un raisonnement pour ouvrir son détail. Un appel affiché seul
ouvre directement sa requête et son résultat.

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
