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
documents du projet, et une page Wiki par phase. Les agents prévus par le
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
  **Valider**. Un bouton grisé explique pourquoi l'action n'est pas encore
  possible, par exemple quand elle est réservée à un rôle ;
- **À valider par** : le rôle qui valide l'activité, et les personnes qui le
  portent ;
- les **entrants**, c'est-à-dire les documents produits plus tôt dont
  l'activité a besoin ;
- **Lancer l'agent** : ouvre une conversation avec l'agent conseillé, le
  message déjà commencé par le numéro et le nom de l'activité ;
- **Page wiki** ou **Créer la page wiki** : la page de l'activité dans le Wiki
  du projet.

En fin de phase, selon le processus, la phase se valide (**Valider la phase**)
ou attend une décision **Go** ou **No-Go**. Un No-Go arrête le processus
jusqu'à ce que quelqu'un rouvre cette phase. Quand toutes les phases sont
passées, **Terminer le processus** clôt le travail.

**Historique** liste toutes les actions, avec leur auteur, leur date et leur
commentaire.

## Qui ignore et rouvre, ce qui est figé

- Ignorer ou rouvrir une activité revient au rôle qui la valide ; ignorer ou
  rouvrir une phase facultative revient au rôle qui la décide. Le
  **Responsable** du projet peut toujours le faire. Quand aucun rôle ne valide,
  tout membre qui peut écrire le peut.
- Une fois une phase validée, décidée ou ignorée, les documents reliés à ses
  livrables restent tels quels : rouvrez la phase pour les changer.
- Un document supprimé ne compte plus comme relié : reliez-en un autre avant
  de valider la phase. Les décisions déjà prises restent dans le journal.
- Un processus terminé, achevé ou arrêté par un No-Go, n'accepte plus aucun
  changement, ajustements compris, tant qu'aucune de ses phases n'est rouverte.

## Relier les livrables

Chaque activité attend des **livrables**. **Relier un document** ouvre les
documents du projet, rangés par dossier, avec une recherche ; un double-clic
relie directement le document choisi. Le document relié s'affiche sous le
livrable, et **Retirer le lien** le détache sans le supprimer du projet, tant
que sa phase n'est pas validée, décidée ou ignorée (voir ci-dessus).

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
- **Refusés** : les changements sur une phase déjà validée ou ignorée, qu'il
  faut d'abord rouvrir, et tout changement d'un processus terminé ;
- les **agents à créer** dans le projet.

Seule la copie du projet change : le processus de l'équipe reste tel quel.
**Fermer l'éditeur** revient au suivi ; le brouillon est conservé pour la
prochaine fois.
