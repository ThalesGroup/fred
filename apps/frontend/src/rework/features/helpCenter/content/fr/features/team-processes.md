---
title: Les processus de l'équipe
order: 33
description: Décrire une façon de travailler de l'équipe, puis la publier pour ses projets.
icon: account_tree
---

# Les processus de l'équipe

Un **processus** décrit un travail que l'équipe refait souvent, par exemple
une réponse à appel d'offres : ses **phases**, les **activités** de chaque
phase, les **rôles** qui décident, les **livrables** attendus et
les **agents** conseillés. L'équipe écrit ses processus une fois ; chaque
projet de l'équipe peut ensuite en associer un et le suivre pas à pas (voir
[Le processus d'un projet](/help/fr/features/project-process)).

## Trouver les processus

Dans une équipe, l'entrée **Processus** du menu de gauche ouvre la liste
**Processus de l'équipe**. Chaque ligne indique :

- la **structure** : le nombre de phases et d'agents ;
- la **version** : la dernière version publiée, un brouillon en cours, ou
  **Non publié** ; **À corriger** signale un brouillon qui contient une erreur ;
- **Utilisé par** : le nombre de projets qui suivent ce processus.

Les filtres **Tous**, **Publiés** et **Brouillons** réduisent la liste.

## Créer un processus

**Nouveau processus** ouvre l'éditeur, vide. Le brouillon n'existe qu'à
partir de la première modification, écrite ou demandée à l'assistant : revenir
à la liste sans rien écrire ne laisse aucun processus vide. Il faut être
**Éditeur** de l'équipe ; les autres membres consultent les processus sans les
modifier.

Le plus simple est de décrire votre façon de travailler à
[l'assistant processus](/help/fr/features/process-assistant), à droite de
l'éditeur : il écrit le processus avec vous, à partir de vos documents.

## L'éditeur

L'éditeur montre le même processus de deux façons, à choisir en haut :

- **Vue** : les rôles, puis chaque phase avec ses activités, les
  agents conseillés et les livrables attendus, et entre les phases les
  **points de décision**. Dans une phase, ou une activité qui en regroupe
  d'autres, les activités se suivent de gauche à droite comme sur le projet,
  avec leurs propres points de décision entre elles. Elle se modifie
  directement : **Ajouter un point de décision** après une phase, après une
  activité qu'une autre activité à côté attend, ou après un point de décision
  que le travail attend, pour que deux décisions se suivent, puis choisissez
  ses décideurs ;
  le travail qui l'attendait attend alors le point de décision, et attend de
  nouveau la phase ou l'activité si on retire le point de décision ; le nom, les
  critères, les entrants et ses propres livrables, comme un compte rendu,
  s'écrivent dans le YAML ou avec l'assistant. Les points de décision sont
  les seules décisions enregistrées, et la seule chose qui retient le
  travail : tant que l'un n'est pas décidé Go, le travail qui le suit est
  verrouillé. Des phases menées en parallèle se rejoignent sur un seul
  point de décision.
- Une activité peut en regrouper d'autres, sur deux niveaux au plus sous une
  phase. Chacune porte un numéro qui suit l'ordre du texte : 1 pour la
  première phase, 1.2 pour sa deuxième activité, 1.2.1 pour la première
  activité de celle-ci. Les activités d'une phase n'ont pas d'ordre, sauf
  celles qui en suivent d'autres : leur carte indique alors « Après 1.2.1 ».
  C'est un ordre conseillé, jamais un verrou.
- Une phase sans activités se travaille comme une activité : elle porte
  elle-même ses agents conseillés et ses livrables.
- Une phase ou une activité peut nommer un **porteur** et des
  **contributeurs**, parmi les rôles du processus ; ils s'affichent sur sa
  carte.
- La **description** tient en une ou deux phrases, pour la carte. Les
  **consignes** contiennent tout le savoir-faire : ce qui est attendu, les
  pièges, les critères de qualité. Le processus, chaque phase, activité, point
  de décision et rôle peut avoir les siennes ; elles restent repliées à
  l'écran et les agents les lisent avant de travailler.
- Une décision entre deux phases devient un point de décision. Une décision
  qu'un comité prend au cours d'une phase, par exemple un lancement de la
  réponse avant la rédaction, devient un point de décision entre ses
  activités : il s'écrit dans la phase, ou dans l'activité qui regroupe ces
  activités, sous `checkpoints`, et les activités qui le suivent le nomment
  dans leur `needs`. Elles restent verrouillées, avec toutes leurs activités,
  jusqu'à son Go. Une phase ou une activité n'est terminée qu'une fois ses
  activités terminées et ces points de décision décidés.
- Une revue qui ne fait que produire un compte rendu reste une activité nommée
  comme la réunion, par exemple « Revue business et financière », avec le
  compte rendu pour livrable.
- **YAML** : le texte complet du processus, pour qui préfère écrire.

Les deux restent synchronisées. Si le texte contient une erreur, la vue montre
la dernière version correcte, en lecture seule, jusqu'à la correction.

Le panneau **Vérifications** liste les erreurs et les avertissements, avec la
ligne concernée et, pour un nom inconnu, des valeurs proches.

Le brouillon s'enregistre tout seul pendant que vous écrivez : l'état
**Enregistré** s'affiche à côté du titre. Si quelqu'un d'autre modifie le même
processus en même temps, sa dernière version est rechargée et un message vous
prévient.

Dans **Vue**, ouvrez **Priorités** pour définir les noms, les couleurs et
l'ordre des niveaux du processus. Choisissez ensuite un niveau avec le crayon
d'une phase ou d'une activité. Par défaut, les étapes restent sans priorité.

## Publier une version

Un projet ne peut associer qu'un processus **publié**. Quand le brouillon est
prêt et sans erreur, **Publier la version** ouvre un récapitulatif :

- les changements depuis la version précédente (ou la mention d'une première
  version) ;
- le nombre d'agents qui seront proposés à la création dans chaque projet qui
  applique le processus ;
- les projets déjà associés à la version précédente : ils **y restent**.
  Publier ne change jamais le travail en cours dans un projet.

Une version publiée ne se modifie plus. Pour faire évoluer le processus,
continuez à modifier le brouillon, puis publiez la version suivante.

## Supprimer un processus

Dans la liste, l'icône de corbeille d'une ligne supprime le processus, brouillon
compris, après une confirmation qui indique combien de projets l'utilisent. Il
faut être **Éditeur** de l'équipe. Le processus disparaît de la liste et ne
peut plus être associé à un projet. Les projets qui l'utilisent ne sont pas
touchés : ils gardent la version appliquée, leur suivi, leurs livrables et
leurs décisions. La clé d'un processus déjà publié reste réservée dans
l'équipe.
