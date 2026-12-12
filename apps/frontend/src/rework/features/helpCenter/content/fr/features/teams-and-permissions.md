---
title: Équipes et droits
order: 50
description: Qui peut faire quoi dans une équipe, comment on y entre, et qui crée les équipes.
icon: groups
---

# Équipes et droits

Tout contenu appartient à une équipe et n'est visible que par ses membres. Vos
droits dépendent de votre **rôle** dans cette équipe.

Vos conversations sont privées : vous seul pouvez les lire, dans tous les
espaces.

## Membre, et trois rôles en plus

Toute personne d'une équipe en est **Membre** : elle utilise les agents, lit
les fichiers de l'équipe, mène ses propres conversations (visibles d'elle
seule) et peut quitter l'équipe.

Trois rôles s'ajoutent à Membre. Ils sont **cumulables** : une même personne
peut en porter plusieurs, accordés séparément.

| Rôle            | Membre, et en plus                                                         | Ne peut pas, sans autre rôle                           |
| --------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| **Éditeur**     | Créer et modifier agents, prompts et documents                             | Gérer les membres ou les réglages de l'équipe          |
| **Analyste**    | Créer et lancer des campagnes d'évaluation, gérer les corpus d'évaluation  | Toucher au corpus général, aux membres, aux réglages   |
| **Responsable** | Gérer les membres et leurs rôles, les réglages et la politique de l'équipe | **Créer ou modifier un agent, un prompt, un document** |

> **Responsable et Éditeur sont deux autorisations distinctes, et non deux échelons.**
> Comme tout membre, un Responsable utilise les agents de l'équipe et lit ses
> documents ; il ne les modifie que s'il est également Éditeur.

Recevoir un rôle fait de vous un Membre de l'équipe. Un Responsable retire
quelqu'un de l'équipe avec **Retirer** dans **Réglages → Membres** ; pour la
quitter vous-même, choisissez **Quitter l'équipe** dans le menu de cette page.
La personne perd alors tous ses rôles dans l'équipe. Une équipe garde toujours
**au moins un Responsable** — retirer le dernier est refusé.

Il en va de même dans une organisation : son Responsable et son Admin en sont
aussi membres.

Le **Responsable** de l'organisation en gère les membres depuis la roue crantée
près du nom de l'organisation, dans **Membres**. Il peut y ajouter toute
personne ayant un compte sur la plateforme, lui donner des rôles ou la retirer
de l'organisation. Les rôles **Admin** et **Observateur** y sont affichés mais
ne se changent pas depuis cette page. Une personne qui a encore des rôles dans
des équipes de l'organisation, ou dans son espace personnel, doit d'abord en
être retirée.

## Publier des agents

Tout **Éditeur** peut partager les agents de l'équipe avec toute l'organisation
grâce à la marketplace des agents. Un **Responsable** de l'équipe peut retirer un
agent de la marketplace sans être Éditeur. Le fonctionnement de la publication
est expliqué sur la page
[Les agents](/help/fr/features/agents#la-marketplace-des-agents).

La publication est **activée pour chaque équipe par l'administrateur de la
plateforme**, qui fixe aussi le nombre d'agents qu'une équipe peut publier. Si
l'administrateur la désactive plus tard, les agents publiés de l'équipe quittent
la marketplace.

## Entrer dans une équipe

La **marketplace** liste les équipes visibles de votre organisation. Une équipe
**publique** y figure et se rejoint d'un clic si elle est ouverte ; sinon un
Responsable de l'équipe doit vous ajouter ou vous envoyer un lien d'invitation. Une
équipe **privée** n'apparaît pas du tout, et ne se rejoint jamais seul :
demandez à un de ses membres.

À noter : une équipe privée **ne peut pas** être ouverte à l'adhésion libre.
On y entre quand l'un de ses Responsables vous ajoute ou vous envoie un lien
d'invitation.

### Liens d'invitation

Un Responsable de l'équipe peut ouvrir **Réglages → Membres → Lien d'invitation** et
activer **Activer l'invitation par lien**. L'équipe dispose alors d'un lien,
affiché en entier avec un bouton **Copier**, à partager comme il le souhaite
(messagerie, e-mail…). Ouvrir ce lien puis choisir **Rejoindre l'équipe** vous
rend **Membre** ; un Responsable peut ensuite vous donner d'autres rôles.

Le lien ne fonctionne que pour les personnes qui ont déjà accès à la
plateforme. Il ne donne pas accès à la plateforme elle-même : sans cet accès, le
lien mène à la page qui explique comment le demander.

Désactiver l'interrupteur met le lien en pause : il ne fonctionne plus jusqu'à
sa réactivation, avec le même lien. **Générer un nouveau lien** le remplace
définitivement : l'ancien lien ne fonctionne plus. Dans les deux cas, les
personnes déjà entrées restent membres.

## Qui crée les équipes

La création d'une équipe est une action d'administration : elle demande le rôle
de plateforme **Admin plateforme** ou **Gestionnaire d'équipes**. Ces rôles sont
accordés et ne font pas partie des droits d'un utilisateur ordinaire. Si vous
avez besoin d'une équipe, adressez-vous à votre administrateur.

Une précision importante : **celui qui crée une équipe n'en devient pas
Responsable.** Les Responsables initiaux sont désignés explicitement au
moment de la création. Cette séparation est délibérée : créer une équipe relève
de l'administration de la plateforme, animer une équipe relève de l'équipe.

## La description de l'équipe

Chaque équipe a une **description** : quelques phrases qui disent ce que
l'équipe veut accomplir avec l'IA. Elle est obligatoire à la création de
l'équipe (20 à 500 caractères) et s'affiche sur la carte de l'équipe dans la
marketplace, pour que chacun comprenne à quoi sert l'équipe.

Un **Responsable** de l'équipe peut la réécrire à tout moment dans les **Réglages**
de l'équipe, mais ne peut pas la laisser vide.

Une équipe créée avant que la description devienne obligatoire affiche
« Description à compléter par le responsable de l'équipe. » tant qu'aucune
n'a été rédigée. Ses Responsables voient un rappel sur la page d'accueil de l'équipe
et dans ses réglages ; le rappel disparaît dès que la description est
enregistrée.

## Le contexte métier

Une organisation, une équipe et un projet peuvent chacun avoir un
**contexte** : un texte qui présente l'espace aux agents — ses enjeux, ses
objectifs, ses contraintes, son vocabulaire et les règles à suivre. Chaque
agent utilisé dans l'espace le reçoit à chaque message, sans que personne ait
à le répéter.

Les contextes s'additionnent. Un agent utilisé dans un projet reçoit le
contexte de l'organisation, puis celui de l'équipe, puis celui du projet :
chacun précise les plus larges, sans assouplir leurs règles.

Seul le **Responsable** de l'espace écrit son contexte, dans **Réglages >
Contexte**, jusqu'à 3 000 caractères. Votre espace personnel a aussi un
contexte : vous l'écrivez depuis sa roue dentée, **Contexte**, et il reste privé. Chaque membre peut le lire dans la
conversation avec le bouton **Contexte métier**, invités compris, tout comme
les membres des espaces en dessous.

## Les réglages de l'équipe

La page **Réglages** rassemble ce qui gouverne l'équipe. L'accès à chaque
section dépend de votre rôle.

- **Membres** — ajouter, retirer, changer les rôles, partager des liens
  d'invitation (**Responsable**).
- **Paramètres** — la description de l'équipe, sa visibilité sur la marketplace,
  son mode d'adhésion, et le délai de **rétention** après lequel les
  conversations supprimées sont définitivement effacées (**Responsable**).
- **Contexte** — ce que les agents de l'équipe doivent savoir d'elle
  (**Responsable**).
- **Modèles** — parmi les modèles de langage que la plateforme ouvre à
  l'équipe : ceux que les membres peuvent utiliser, celui par défaut, et si le
  raisonnement démarre activé pour chacun (**Responsable** ; les Éditeurs et
  Analystes le consultent). Le modèle par défaut ne peut pas être désactivé.
  Désactiver un modèle affiche d'abord les agents qui le conseillaient : ils
  suivent alors le modèle par défaut de l'équipe. Les conversations qui
  l'utilisaient reviennent au modèle conseillé de l'agent. Un modèle
  nouvellement ouvert par la plateforme arrive activé.

## Les projets d'une équipe

Une équipe peut contenir des **projets**. L'entrée **Projets** de l'équipe
affiche les projets visibles par ses membres, ainsi que ceux dont vous faites
déjà partie. Ouvrez un projet dont vous êtes membre, ou choisissez
**Rejoindre** quand il est ouvert à tous les membres de l'équipe. Les autres
projets se rejoignent sur invitation.

Le **Responsable** de l'équipe crée un projet avec le bouton **Créer** de cette
page. Dans **Paramètres**, il donne au projet un nom, une description et, s'il
le souhaite, un avatar, une visibilité, un mode d'adhésion et un délai de
rétention. Dans **Membres**, il choisit parmi les membres de l'équipe les
personnes du projet, qui en deviennent membres, et leurs éventuels rôles, dont
au moins un Responsable. Il n'est lui-même membre du projet que s'il s'ajoute à
la liste.

Le **Responsable** d'un projet le règle depuis la roue crantée du projet, dans
**Paramètres** : son nom, sa description, son avatar, le délai de rétention
des conversations supprimées, sa visibilité et son mode d'adhésion. Pour un
projet, ces deux derniers réglages concernent les membres de l'équipe :

- **Visible par les membres de l'équipe** — le projet apparaît dans la liste
  des projets de l'équipe ; **Caché** — seuls ses membres le voient.
- **Tout membre de l'équipe peut rejoindre** — un membre de l'équipe entre dans
  le projet d'un clic, avec le rôle Membre ; **Sur invitation** — le
  Responsable ajoute lui-même les membres.

Un projet caché ne peut pas être rejoint librement, même s'il est ouvert.

La **Vue d'ensemble** d'un projet a un onglet **Activité** : ses agents, ses
documents, ses pages Wiki récentes, ses derniers membres arrivés et ses agents
les plus actifs sur 7, 30 ou 90 jours. Les Responsables et les Analystes y
voient aussi les tokens consommés sur la même période. Quand le projet suit un processus, l'onglet
**Processus** s'ouvre en premier.

Tant qu'un projet n'a pas son propre délai de rétention, il suit celui de son
équipe, puis, si l'équipe n'en a pas fixé, celui de la plateforme.

## L’application d’évaluation

Ouvrez l’evaluator enregistré depuis l’entrée **Apps** de l’équipe. C’est une
application autonome, pas une section des réglages de l’équipe. Elle doit être
déployée, enregistrée et activée pour votre équipe ; ses droits d’accès restent
applicables. Si elle est indisponible, contactez votre administrateur. Voir
[Évaluer un agent](/help/fr/guides/evaluate-agents).

## Les rôles de plateforme

Cinq rôles existent en dehors des équipes. Ils portent des responsabilités
transverses et **ne donnent aucun accès aux données d'une équipe** :

| Rôle                                | Responsabilité                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Admin plateforme**                | Tout ce qui suit, plus la suppression d'une équipe, la gestion des utilisateurs et le secours d'une équipe restée sans Responsable |
| **Gestionnaire d'équipes**          | Créer des équipes et voir la liste de toutes les équipes                                                                           |
| **Gestionnaire de fonctionnalités** | Ouvrir ou fermer les fonctions disponibles pour chaque équipe                                                                      |
| **Éditeur de prompt plateforme**    | Modifier les instructions communes ajoutées à tous les agents                                                                      |
| **Observateur plateforme**          | Consulter les indicateurs d'usage à l'échelle de la plateforme                                                                     |

> **Un rôle de plateforme ne remplace jamais un rôle d'équipe.** Un Admin
> plateforme sans rôle dans votre équipe ne peut pas toucher à ses agents. Et
> personne, quel que soit son rôle, ne lit vos conversations ni n'accède à votre
> espace personnel.

## Comment c'est appliqué

Chaque droit est un enregistrement côté serveur, vérifié **à chaque action** —
pas seulement masqué dans l'interface. Se connecter prouve qui vous êtes ; cela
n'accorde par soi-même aucun rôle.

Il vous manque un droit ? Voir
[Problèmes courants](/help/fr/troubleshooting/common-problems).
