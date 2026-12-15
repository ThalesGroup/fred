---
title: Le processus d'un projet
order: 34
description: Associer un processus à un projet, puis suivre ses phases, ses validations et ses livrables.
icon: dashboard_2
---

# Le processus d'un projet

Un projet peut suivre un processus : les phases, les activités et les
livrables attendus s'affichent alors dans sa **Vue d'ensemble**, et chacun voit
où en est le travail.

## Associer un processus

Dans un projet, ouvrez **Vue d'ensemble** dans le menu de gauche. Tant que le
projet n'a pas de processus, l'onglet **Activité** propose **Associer un
processus métier** (il faut être **Éditeur** du projet). La fenêtre qui
s'ouvre offre deux possibilités :

- **choisir un processus publié** par l'une de vos équipes, dans la version
  publiée à ce moment-là ;
- **Créer un processus propre au projet** : **Créer** ouvre l'éditeur, et le
  processus reste visible uniquement dans ce projet. Une fois le processus
  écrit, **Associer**, en haut de l'éditeur, le relie au projet.

Avant de confirmer, attribuez les **rôles du processus** à des membres du
projet. Un rôle peut rester sans membre : les validations qui lui reviennent
attendront qu'on l'attribue. Les rôles se modifient ensuite avec **Éditer les
rôles**.

L'association crée aussi un dossier par phase et par activité dans les
documents du projet, chaque activité avec un dossier **Entrants** et un dossier
**Livrables**, et une page Wiki par phase. Ces dossiers et le suivi dans le
Wiki sont écrits dans la langue de la personne qui associe le processus : en
anglais, les dossiers s'appellent **Inputs** et **Deliverables**. Ils gardent
cette langue ensuite, quelle que soit la personne qui modifie le processus.
Les agents prévus par le
processus vous sont proposés : retirez ceux dont vous ne voulez pas. Les
agents créés restent désactivés jusqu'à la validation de leur
[engagement](/help/fr/features/agents#l-onglet-engagement-relire-avant-d-activer).

Le projet travaille sur **sa propre copie** du processus : une nouvelle
version publiée par l'équipe ne la change pas.

## Suivre le processus

L'onglet **Processus** de la Vue d'ensemble montre les phases dans l'ordre.
Cliquez une phase pour voir ses activités. Pour chaque activité :

- son état : **À faire**, **En cours**, **À valider**, **Terminée** ou
  **Ignorée** ;
- les boutons du moment, par exemple **Commencer**, **Terminer** ou
  **Valider**. Un bouton grisé explique pourquoi l'action ne vous est pas
  possible maintenant : elle est réservée à un rôle, sa phase est déjà
  décidée, ou le processus est terminé. C'est vrai pour tous les boutons de la
  page, **Relier un document** et **Retirer le lien** compris ;
- **À valider par** : le rôle qui valide l'activité, et les personnes qui le
  portent ;
- les **entrants**, quand le processus en désigne : les documents dont
  l'activité a besoin, chacun signalé tant qu'il manque. Sinon, l'agent de
  l'activité reçoit d'office tous les livrables déjà validés en amont et les
  documents attendus déjà reliés, sans bloc à l'écran ;
- **Lancer l'agent** : ouvre une conversation avec l'agent conseillé, le
  message déjà commencé par le numéro et le nom de l'activité ;
- **Page wiki** ou **Créer la page wiki** : la page de l'activité dans le Wiki
  du projet.

Une carte n'affiche que ce qui existe : une activité sans agent conseillé ni
livrable n'a pas de bloc vide.

## Les points de décision

Entre deux phases, le processus peut placer un **point de décision**, par
exemple « Go / No-Go » ou « Revue de l'offre ». Il apparaît comme un losange
entre les phases qu'il attend et celles qu'il ouvre : gris tant qu'il est à
venir, vert pour un **Go**, orange pour un **Go sous conditions**, rouge pour
un **No-Go**. Un point de décision peut attendre plusieurs phases menées en
parallèle. Cliquez le losange, ou le bouton du même nom sous le titre d'une
phase qu'il attend, pour ouvrir son panneau :

- les **critères** à vérifier et les **livrables requis**, avec leur état ;
- les **décideurs** : les rôles qui peuvent enregistrer la décision (tout
  membre qui peut écrire quand aucun n'est indiqué) ;
- la **décision** : une seule personne l'enregistre pour le comité, sans vote
  de chaque membre. Elle choisit **Go**, **Go sous conditions** (les
  conditions sont alors obligatoires) ou **No-Go** (un commentaire est alors
  obligatoire), indique la date, et peut ajouter les **participants** parmi
  les membres du projet, un commentaire et le **compte rendu**, un document
  du projet.

La décision s'ouvre quand toutes les phases qu'elle attend sont validées ou
ignorées. Un Go, avec ou sans conditions, ouvre les phases suivantes. Un No-Go
arrête le processus jusqu'à ce que quelqu'un rouvre la décision. La décision
est aussi écrite dans le **Suivi automatique** de la page Wiki de chaque phase
qu'elle attend. Une fois décidée, le panneau montre la décision enregistrée et
**Rouvrir la décision**, avec un motif obligatoire.

Chaque phase se valide avec **Valider la phase**, par tout membre qui peut
écrire, une fois ses activités obligatoires terminées et les livrables qu'un
point de décision suivant exige reliés. Quand toutes les phases et décisions
sont passées, **Terminer le processus** clôt le travail.

**Historique** liste toutes les actions, avec leur auteur, leur date et leur
commentaire.

## Qui ignore et rouvre, ce qui est figé

- Ignorer ou rouvrir une activité revient au rôle qui la valide. Ignorer une
  phase facultative revient à tout membre qui peut écrire.
- Rouvrir une phase ou une décision annule aussi les décisions prises après
  elle : cela revient donc aux décideurs de ces décisions. Tant que le
  processus attend **Terminer le processus**, le rôle qui le termine peut aussi
  rouvrir. Le **Responsable** du projet peut toujours tout cela. Quand aucune
  décision n'est en jeu, tout membre qui peut écrire le peut.
- Une fois une phase validée ou ignorée, les documents reliés à ses livrables
  restent tels quels, comme ceux qu'une décision prise exige : rouvrez la
  phase ou la décision pour les changer. Rouvrir efface la décision, qui reste
  dans l'historique ; le Wiki note qu'elle a été annulée.
- Un document supprimé ne compte plus comme relié : reliez-en un autre avant
  de valider la phase. Les décisions déjà prises restent dans le journal ; un
  compte rendu supprimé disparaît de la décision.
  Avant la suppression d'un document relié, la confirmation, dans Documents
  comme sur la carte d'un agent, nomme le livrable et l'activité qu'il laisse
  sans document. Pour remplacer son contenu en gardant le lien, ajoutez-en
  plutôt une nouvelle version depuis **Gérer les versions**.
- Un processus terminé, achevé ou arrêté par un No-Go, n'accepte plus
  d'action, de lien ni d'ajustement appliqué tant qu'aucune phase ni décision
  n'est rouverte. Son brouillon reste modifiable et ses rôles aussi.

## Relier les livrables

Chaque activité attend des **livrables**. **Relier un document** ouvre les
documents du projet, rangés par dossier, avec une recherche ; un double-clic
relie directement le document choisi. Le document relié s'affiche sous le
livrable, et **Retirer le lien** le détache sans le supprimer du projet, tant
que sa phase n'est pas validée ou ignorée (voir ci-dessus).

Un agent du processus peut aussi proposer de relier un document qu'il a
produit : une carte vous demande votre accord dans la conversation, et rien
n'est relié sans lui.

## Adapter le processus du projet

**Ajuster processus** ouvre l'éditeur sur la copie du projet, avec
[l'assistant processus](/help/fr/features/process-assistant). Vos
modifications sont enregistrées au fil de l'écriture, sans rien changer au
suivi tant qu'elles ne sont pas appliquées.

**Appliquer au projet** montre d'abord ce qui va changer :

- **Appliqués sans impact** : les changements qui ne touchent aucun travail
  fait ;
- **À confirmer** : les changements qui touchent le travail en cours, avec
  leur conséquence ;
- **Refusés** : les changements sur une phase déjà validée ou ignorée, ou sur
  une décision déjà prise, qu'il faut d'abord rouvrir, et tout changement d'un
  processus terminé ;
- les **agents à créer** dans le projet.

Un agent d'équipe nommé par le processus n'est ajouté que s'il est activé
dans une équipe que vous pouvez lire ; sinon il apparaît **À confirmer** et
il est retiré du processus à l'application.

Seule la copie du projet change : le processus de l'équipe reste tel quel.
**Fermer l'éditeur** revient au suivi ; le brouillon est conservé pour la
prochaine fois.
