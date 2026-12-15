---
title: L'assistant processus
order: 35
description: Écrire un processus de l'équipe en conversation, avec vos documents.
icon: auto_awesome
---

# L'assistant processus

Un **processus** décrit un travail que l'équipe refait souvent : ses phases,
ses activités, qui relit ou décide, les livrables attendus et les agents qui
aident. L'**assistant processus** l'écrit avec vous, en conversation, à droite
de l'éditeur.

## Travailler avec l'assistant

Ouvrez un processus de l'équipe, ou le processus d'un projet en modification.
L'assistant s'affiche à droite ; le bouton **Assistant** le rouvre s'il est
masqué.

- Décrivez votre façon de travailler avec vos mots. L'assistant propose des
  phases, des activités, des rôles et des livrables, et pose des questions
  quand un point n'est pas clair.
- Quand une décision (un comité, un Go / No-Go) conditionne la suite,
  l'assistant propose un **point de décision** entre les phases, avec ses
  critères, ses entrants et, s'il le faut, ses propres livrables comme un
  compte rendu, et vous demande qui le décide. Des phases menées en parallèle
  se rejoignent sur un seul point de décision. Tant qu'il n'est pas décidé
  Go, les phases qui le suivent restent verrouillées.
- Une revue tenue au cours d'une phase, sans arrêter la suite, devient plutôt
  une activité nommée comme la réunion, par exemple « Revue business et
  financière », dont le compte rendu est le livrable. Les points de décision
  sont réservés aux vraies décisions.
- Il ne désigne des entrants qu'aux premières activités, celles qui partent
  des documents attendus : les autres reçoivent d'office les livrables des
  activités terminées et des points de décision décidés en amont. Demandez-lui
  d'en désigner quand une activité doit se limiter à certains documents ou
  les exiger.
- Chaque modification apparaît aussitôt dans la vue et dans le texte du
  processus. Pendant qu'il travaille, l'éditeur passe en lecture seule.
- L'assistant enregistre le brouillon même quand une règle n'est pas
  respectée, puis explique ce qui reste à corriger.
- Si vous modifiez le brouillon en même temps, il relit votre version et
  refait sa modification dessus : il n'écrase jamais votre travail.

Publier le processus, l'appliquer à un projet et prendre les décisions
restent entre vos mains : l'assistant ne modifie que le brouillon.

## Joindre vos documents

Joignez vos documents de référence à la conversation : une procédure, un
modèle de livrable, un ancien dossier. La barre **Documents lus**, au-dessus
du champ de saisie, liste ce que l'assistant lit, et signale un document
encore **en cours de lecture** ou **illisible**.

## Une conversation par processus

Chaque brouillon a sa conversation : en rouvrant l'éditeur, vous la
retrouvez. **Nouvelle conversation** en démarre une autre, sans toucher au
brouillon.

## Les agents du processus

Pour chaque activité, l'assistant cherche d'abord un agent existant de
l'équipe ou du projet. Quand un agent de l'équipe convient, le processus le
reprend tel quel : en appliquant le processus à un projet, cet agent est
simplement ajouté au projet, sans en créer un nouveau. S'il n'existe plus dans
l'équipe à ce moment-là, la fenêtre d'application vous le signale et il est
retiré du processus. Quand aucun ne convient, il vous propose un nouvel
agent en une phrase. Une fois accepté, il le décrit précisément : son rôle et
les phases qu'il sert, les documents qu'il utilise, les livrables qu'il
produit, le ton attendu, qui l'utilise et les principaux risques.
Dans la vue de l'éditeur, les deux premières lignes de cette description
s'affichent sous l'agent ; le bouton **Lire le brief** l'ouvre en entier.

Quand le processus est appliqué à un projet, les instructions, la
description et l'engagement de chaque nouvel agent sont rédigés
automatiquement à partir de cette description. Les agents créés restent
**désactivés** jusqu'à ce qu'une personne relise et valide leur
[engagement](/help/fr/features/agents#l-onglet-engagement-relire-avant-d-activer).

## Les agents dans le projet

Les agents créés en appliquant le processus suivent le projet avec lui : ils
savent où en sont les activités, désignées par leur numéro (« 1.2 »), rangent
leurs documents dans le dossier des livrables de chaque activité et vous
demandent avant de relier un document à un livrable. Pour donner ce
savoir-faire à un autre agent, activez sa capacité
[Processus du projet](/help/fr/features/capabilities#processus-du-projet).

## Le suivi dans le Wiki

Chaque activité a sa page dans le Wiki du projet. Quand une activité est
terminée ou rouverte, la plateforme ajoute une ligne datée, avec le nom de la
personne et les livrables reliés, dans la section **Suivi automatique** en bas
de la page (**Automatic follow-up** si le processus a été associé en anglais).
Écrivez vos notes au-dessus de cette section : la plateforme n'y touche pas.
Quand la page atteint sa taille maximale, la plateforme retire ses lignes de
suivi les plus anciennes, jamais votre texte.

## Pour les administrateurs

Dans **Prompts plateforme**, l'onglet **Assistant processus** règle les
instructions de l'assistant et le modèle qu'il utilise. Sans choix dédié, il
suit le modèle de l'assistant de création, puis le modèle par défaut de
l'organisation.
