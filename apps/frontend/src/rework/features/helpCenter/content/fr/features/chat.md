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

## Joindre un fichier

Vous pouvez joindre un fichier à un message : l'agent en tient compte **le
temps de la conversation**, et n'y accède pas depuis une autre. Pour un document
durable et partagé, passez par la page [Documents](/help/fr/features/resources) de
l'équipe.

Joindre un fichier suppose que l'agent dispose du pack **Pièces jointes** ;
sinon le trombone n'apparaît pas.

Les images apparaissent au-dessus du message : sélectionnez la vignette ou la
pile pour les ouvrir toutes. Les flèches et les touches Gauche/Droite permettent
de naviguer ; Échap ferme la galerie. Le volet Fichiers ouvre l'image au-dessus
de sa description extraite. Le nom reste dans la conversation après suppression ;
un aperçu indisponible ne signifie pas que le fichier est supprimé.

Avec un modèle capable de vision, les nouvelles images jointes peuvent être
examinées visuellement. Jusqu'à cinq images sont sélectionnées pour un tour ;
les anciens fichiers restent accessibles par sélection explicite ou inspection
par l'agent. Ce n'est pas une limite au nombre de fichiers téléversés.

## Choisir les sources de la réponse

**Documents uniquement** demande à l'agent de répondre à partir des documents,
sans compléter les informations manquantes par ses connaissances générales.
Ce mode inclut les pièces jointes de la conversation et les documents de l'espace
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

Le panneau propose les prompts de l'espace de la conversation et, s'il est
accessible, de votre espace personnel dans la même organisation. Il ne
propose pas les publications du marketplace. Voir
[Les prompts](/help/fr/features/prompts).

Pour utiliser son nom de commande, tapez `/` dans le
champ de saisie, même s'il contient déjà du texte : voir
[Les commandes](/help/fr/features/commands).

## Mentionner un agent

Quand l'agent peut solliciter d'autres agents (par défaut, tous ceux de
l'espace de la conversation ; dans un projet, les agents du projet et ceux de
l'équipe qui y ont été ajoutés), tapez `@` dans le champ de saisie pour les lister, puis
choisissez-en un : son nom apparaît en badge dans votre message. La mention
indique à l'agent que vous voulez l'aide de cet agent ; c'est lui qui décide de
le solliciter. Supprimez le badge pour annuler la mention. Survolez le badge
pour voir l'espace d'où vient l'agent, utile quand deux agents portent le même
nom. Un message avec une mention attend la fin de la réponse de l'agent : il ne
peut pas rejoindre une réponse en cours. Un agent réglé **Sur demande** ne peut
être sollicité que si vous le mentionnez. Voir
[Les capacités](/help/fr/features/capabilities#solliciter-d-autres-agents).

## Comprendre une étape d'outil

Ouvrez une étape dans la trace d'exécution pour voir ce que l'outil a consulté ou
produit : par exemple un document, une recherche, un tableau ou un fichier généré.
Les détails disponibles dépendent de ce que l'outil a enregistré. Les résultats
en attente, vides ou en erreur sont distingués ; un résultat vide ne signifie pas
un échec. Ces détails restent consultables après réouverture de la conversation.
Un outil non reconnu peut afficher seulement son nom et son état. Ouvrir une étape
ne relance pas l'outil.

## Relire l'échange avec un autre agent

Quand l'agent en a sollicité un autre, la trace d'exécution montre une étape
**A sollicité** suivie de son nom. Cliquez-la : l'échange s'ouvre dans un
panneau à droite, avec la demande reçue par l'autre agent et sa réponse. Vous
pouvez le relire, pas y répondre ; fermez le panneau pour revenir à la
conversation.

L'étape dit aussi comment l'appel s'est terminé :

- sans autre indication : l'autre agent a répondu ;
- **A besoin de plus d'informations** : il lui manque des éléments ; l'agent
  les cherche ou vous les demande ;
- **N'a pas pu répondre** : l'appel a échoué, par exemple quand l'agent a déjà
  sollicité d'autres agents autant de fois que permis pour cette réponse ;
- **N'a pas répondu à temps** : l'autre agent a mis trop longtemps ;
- **Indisponible pour le moment** : l'autre agent n'a pas pu démarrer.

Dans les trois derniers cas, l'agent continue sans cette aide et vous le
signale.

## Reprendre un message envoyé

Dans un champ vide, la flèche du haut remet votre dernier message de la
conversation ; appuyez encore pour remonter, la flèche du bas pour revenir.
Modifiez le texte puis envoyez-le. Un message lancé par une commande revient
sous sa forme `/commande`.

## Lire le contexte métier

Quand l'organisation, l'équipe ou le projet a un contexte, le bouton
**Contexte métier** l'ouvre à côté de la conversation : c'est ce que les agents
savent de l'espace. Voir
[Équipes et droits](/help/fr/features/teams-and-permissions).

## Vous présenter aux agents

Dans votre profil, **Mon contexte** permet de vous présenter à tous les agents :
votre rôle, votre expertise, la forme de réponse que vous préférez (jusqu'à
1 500 caractères). Vous seul le gérez. Les agents et leurs modèles le reçoivent
dans tous les espaces, y compris lorsqu'un agent en appelle un autre pour vous. Il oriente les
réponses mais ne passe jamais avant les règles de l'espace ni les instructions
de l'agent.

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

Pour garder un fichier avec les documents de l'espace, ouvrez le panneau
**Fichiers** de la conversation, puis, dans les actions du fichier,
**Enregistrer dans les ressources**. Choisissez le dossier : une copie y est
rangée et analysée comme un document que vous auriez déposé. Cela marche pour
une pièce jointe, un fichier produit ou un document encore en cours de
rédaction. Tant que vous ne l'enregistrez pas, un brouillon reste dans la
conversation.

## Accepter ce que l'agent propose

Un agent ne range rien dans l'espace sans vous. Quand il veut créer, renommer,
déplacer ou supprimer un dossier, enregistrer, renommer, déplacer ou supprimer un document, ajouter
une nouvelle version d'un document ou relier un document à un livrable du
processus, une carte s'affiche dans la conversation. Elle nomme l'espace, le
dossier, le nom que prendra le document ou le dossier, et l'agent qui le
demande. Son bouton (**Créer**, **Enregistrer**, **Renommer**, **Déplacer**, **Supprimer**,
**Ajouter la version** ou **Relier**) le fait avec vos droits du moment ;
**Refuser** ne change rien, et l'agent en est informé.

Dans un projet, demandez à l'agent de [modifier le processus](/help/fr/features/capabilities#processus-du-projet)
ou de terminer des activités. La carte montre les changements et leurs
conséquences. **Appliquer au projet** les enregistre ensemble. Une décision
du comité a toujours sa propre carte. Pour découvrir ces commandes, laissez
la carte ouverte et choisissez **Découvrir** dans votre profil, puis
**Confirmer une modification du processus**.

Sur une carte de suppression, le bouton **Supprimer** est en rouge : vérifiez
le nom avant d'accepter. Un
document supprimé disparaît de l'espace et de la recherche, comme si vous
l'aviez supprimé vous-même.

Si l'action échoue pour un moment, par exemple parce que le document est en
cours d'analyse, la carte dit pourquoi et reste ouverte : **Réessayer** relance
la même action. Si elle ne peut pas aboutir, par exemple parce que le dossier
n'existe plus, que vous ne pouvez plus modifier l'espace ou que l'agent n'a
jamais rédigé le document, la carte dit pourquoi et se ferme : l'agent en est
informé et poursuit. Si le document ou le dossier a changé depuis la
proposition de l'agent, rien n'est fait : redemandez à l'agent. Une carte sans réponse expire au bout de sept
jours, sans rien changer. Une carte qui ne peut plus agir, parce qu'elle est
faite, refusée, expirée ou en échec définitif, propose seulement **Fermer**.

En cas de difficulté, voir
[Problèmes courants](/help/fr/troubleshooting/common-problems).
