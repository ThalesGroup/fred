---
title: Le processus d'un projet
order: 34
description: Associer un processus à un projet, puis suivre ses phases, ses décisions et ses livrables.
icon: dashboard_2
---

# Le processus d'un projet

Un projet peut suivre un processus : les phases, les activités et les
livrables attendus s'affichent alors dans son **Avancement**, et chacun voit
où en est le travail. Un projet qui suit un processus s'ouvre sur son
Avancement. Un projet sans processus n'a pas d'Avancement : il s'ouvre sur
ses agents.

## Associer un processus

Le processus se choisit en créant le projet, dans **Processus métier** de la
fenêtre **Nouveau projet**, ou plus tard dans les paramètres du projet,
rubrique **Processus** (il faut être **Éditeur** du projet). Si l'association
échoue à la création, le projet est tout de même créé et s'ouvre sur cette
rubrique. Quand le projet suit déjà un processus, la rubrique le nomme et mène
à son Avancement ; le processus d'un projet ne se retire pas et ne se
remplace pas. Sinon, **Associer un processus métier** ouvre une fenêtre qui
offre deux possibilités :

- **choisir un processus publié** par l'une de vos équipes, dans la version
  publiée à ce moment-là ;
- **Créer un processus propre au projet** : **Créer** ouvre l'éditeur, et le
  processus reste visible uniquement dans ce projet. Une fois le processus
  écrit, **Associer**, en haut de l'éditeur, le relie au projet.

Avant de confirmer, attribuez les **rôles du processus** à des membres du
projet. Un rôle peut rester sans membre : les décisions qui lui reviennent
attendront qu'on l'attribue. Les rôles et leurs membres s'affichent sur une
ligne, en haut de l'Avancement ; quand ils n'y tiennent pas tous, l'icône
en bout de ligne les montre tous. Ils se modifient ensuite par cette même
icône, **Éditer les rôles**. Un rôle qui a des consignes les ouvre
avec la petite icône à droite de son choix de membre.

L'association crée aussi un dossier par phase et par activité dans les
documents du projet, rangés comme le processus et numérotés comme lui. Chaque
travail sans activités, activité ou phase, a un dossier **Entrants** et un
dossier **Livrables**. Une page Wiki est créée par phase. Quand un point de décision a ses
propres livrables, comme un compte rendu, ils se rangent dans un dossier à son
nom, sous **Décisions**. Ces dossiers et le suivi dans le
Wiki sont écrits dans la langue de la personne qui associe le processus : en
anglais, les dossiers s'appellent **Inputs** et **Deliverables**. Ils gardent
cette langue ensuite, quelle que soit la personne qui modifie le processus.
Les agents prévus par le
processus vous sont proposés : retirez ceux dont vous ne voulez pas. Les
agents créés restent désactivés jusqu'à la validation de leur
[engagement](/help/fr/features/agents#l-onglet-engagement-relire-avant-d-activer).
En attendant, leur carte affiche **À valider** et le bouton **Valider
l'engagement** ouvre l'agent pour le relire et l'activer.

Le projet travaille sur **sa propre copie** du processus : une nouvelle
version publiée par l'équipe ne la change pas.

## Suivre le processus

Le processus guide le travail et montre où il en est. Une seule chose le
retient : un point de décision pas encore décidé Go verrouille le travail qui
le suit (voir plus bas). L'Avancement commence par la carte
**Processus** : son nom, son état, ses rôles, **Historique** et **Ajuster
processus**. Le graphe du processus occupe le reste de la page et montre les
phases dans l'ordre. L'intérieur de chaque phase se lit comme le processus
lui-même : le travail qui se suit va de gauche à droite, relié par des traits,
et le travail mené en parallèle s'empile en colonne. Chaque activité est une
carte, avec « Activité 1.2 » au-dessus de son nom et une icône d'état. Une
activité qui en regroupe d'autres affiche son état sur cette ligne, et ses
activités dessous, dessinées de la même façon. Les cartes prennent la taille
de leur contenu ; le travail verrouillé est grisé, activités comprises. Une phase encore
à faire affiche son état en couleur, pour se repérer d'un coup d'œil.

Cliquez une phase, une carte ou un point de décision : son détail s'ouvre dans
un panneau, à droite de la page, sur toute sa hauteur. Le graphe se décale pour que la carte
choisie reste visible ; cliquer une autre carte change le détail
sans fermer le panneau. Faites glisser son bord gauche pour l'élargir ou le
rétrécir (ou, une fois ce bord sélectionné au clavier, les flèches gauche et
droite) : sa largeur est retenue. Sur un petit écran, le panneau se place sous
le graphe. Son en-tête reste en haut quand son contenu défile. La croix ou la
touche Échap ferme le panneau. En arrivant sur
l'Avancement, le panneau est fermé et le graphe se centre sur ce qui est en
cours le plus en amont : une activité en cours, ou une décision dont le travail
attendu est fini. Sinon, il se centre sur le prochain travail à faire, ou sur la
fin du processus quand tout est fait. Après un No-Go, il se centre sur la
décision qui a arrêté le processus. L'adresse de la page retient ce qui est
ouvert : la recharger, ou l'envoyer à un collègue, rouvre le même détail.

Le panneau ne montre que le travail de ce que vous avez choisi, précédé de son
numéro (1.2, 1.2.1) : son état, sa description, ses propres consignes (celles
de la phase sont sur la phase) et sa page wiki, ouverte par l'icône à côté de
la croix. Une activité, ou une phase sans activités, y montre directement son
travail. Une phase ou une activité qui en regroupe d'autres affiche leur
liste et leur avancement. Cliquez sur un nom pour ouvrir le détail.
Avec les droits d'écriture, cochez une activité pour la terminer ou décochez-la
pour la rouvrir. Une activité verrouillée doit attendre la décision requise.
Pour rouvrir une activité ignorée, passez par son détail. Cocher une case
ne valide aucun point de décision.

Quand le processus ne décrit pas encore une
phase ou une activité sans activités (ni description, ni agent, ni livrable
attendu), le panneau le dit ; elle se mène et se termine comme les
autres. Le détail indique aussi « Après 1.1 » pour une activité qui
en suit une autre : un ordre conseillé, jamais un verrou. Les **Consignes**,
repliées, s'ouvrent d'un clic. Faites défiler le texte dans le bloc. Pour en
ajuster la hauteur, faites glisser la poignée du bas ou sélectionnez-la avec
Tab puis utilisez les flèches haut et bas. Le navigateur mémorise la hauteur.

Pour chaque activité sans activités :

- son état, en haut du panneau : **À faire**, **En cours**, **Terminée** ou
  **Ignorée**. Une activité passe **En cours** d'elle-même, dès qu'on lance
  son agent depuis la carte ou qu'un document arrive dans son dossier
  **Livrables**, enregistré par une personne ou par un agent ;
- en bas du panneau, **Ignorer** et **Terminer**, pour tout membre qui peut
  écrire. Terminer reste possible même si des livrables manquent. Une activité
  terminée ou ignorée n'offre plus que **Rouvrir** ;
- les **entrants**, quand le processus en désigne : les documents dont
  l'activité a besoin, chacun signalé tant qu'il manque. Sinon, l'agent de
  l'activité reçoit d'office les livrables des activités terminées et des
  points de décision décidés en amont, et les documents attendus déjà reliés,
  sans bloc à l'écran ;
- **Lancer l'agent** : ouvre une conversation avec l'agent conseillé, le
  message déjà commencé par le numéro et le nom de l'activité ;
- **Page wiki** ou **Créer la page wiki**, l'icône à côté de la croix : la page de l'activité dans le Wiki
  du projet. Quand une activité est terminée ou rouverte, son **Suivi
  automatique** le note avec la date et le nom de la personne.

Le panneau n'affiche que ce qui existe : une activité sans agent conseillé ni
livrable n'a pas de bloc vide. Une phase, comme une activité qui en regroupe
d'autres, est **Terminée** quand ses activités obligatoires sont terminées ou
ignorées, l'une au moins terminée, et que les points de décision placés entre
ses activités sont décidés ; **Ignorée** quand toutes ont été ignorées.
Une phase facultative que personne n'a commencée n'est pas due.

Une relecture au sein d'une phase qui ne fait que partager un compte rendu,
par exemple une réunion de relecture du mémoire, est une activité comme les
autres : son livrable est le compte rendu. Quand un comité y décide de la
suite, c'est un point de décision entre activités (voir plus bas).

## Les points de décision

Entre deux phases, le processus peut placer un **point de décision**, par
exemple « Go / No-Go » ou « Comité de dépôt ». C'est la seule décision que
le processus enregistre. Il apparaît comme un losange, avec son nom dessous,
entre les phases qu'il attend et celles qui le suivent : gris tant qu'il n'est
pas décidé, vert pour un **Go** ou un **Go sous conditions** (son pictogramme les
distingue), rouge
pour un **No-Go**. Quand plusieurs phases sont menées en parallèle, leurs
liens se rejoignent sur un seul point de décision. Cliquez le losange : son
détail s'ouvre dans le panneau :

- sa description, les **critères** à vérifier et les **entrants**, les
  livrables que le comité examine, avec ceux qui ne sont pas encore reliés :
  c'est une indication pour le comité, jamais un obstacle ;
- ses propres **livrables**, par exemple le compte rendu de la réunion,
  reliés comme ceux d'une activité ;
- les **décideurs** : les rôles qui peuvent enregistrer la décision (tout
  membre qui peut écrire quand aucun n'est indiqué) ;
- la **décision** : une seule personne l'enregistre pour le comité, sans vote
  de chaque membre. Elle choisit **Go**, **Go sous conditions** (les
  conditions sont alors obligatoires) ou **No-Go** (un commentaire est alors
  obligatoire), indique la date et peut ajouter un commentaire.

Le comité décide quand il se réunit, à tout moment ; un point de décision qui
en suit un autre se décide une fois celui-ci décidé Go ou Go sous conditions.
Tant qu'un point de
décision n'est pas décidé **Go** ou **Go sous conditions**, les phases qui le
suivent sont **verrouillées** : grisées, avec toutes leurs activités, elles
affichent un cadenas à la place de leur état, et son info-bulle nomme la décision attendue, que
rappelle aussi son détail. Une phase verrouillée s'ouvre toujours
pour lire ses activités, mais on ne peut, à aucun niveau, ni les terminer, ni les ignorer, ni
lancer leur agent, ni relier leurs livrables. Un No-Go affiche un bandeau
**Processus arrêté** et le travail qui le suit reste verrouillé. Une phase
qui en suit une autre sans point de décision entre les deux n'est jamais
verrouillée. La décision est aussi écrite dans le **Suivi
automatique** de la page Wiki de chaque phase qu'elle attend. Une fois
décidée, le panneau montre la décision enregistrée et **Rouvrir la
décision**, avec un motif obligatoire, réservé aux décideurs et au
**Responsable** du projet. Rouvrir efface la décision, qui reste dans
l'historique, et verrouille de nouveau les phases qui suivent ; le Wiki note
qu'elle a été annulée.

Un point de décision peut aussi se placer à l'intérieur d'une phase, ou d'une
activité qui en regroupe d'autres, entre ses activités : par exemple un
lancement de la réponse avant la rédaction, ou une revue du comité avant le
dépôt. Il se décide de la même façon, une fois que la phase ou l'activité qui
le contient n'est plus verrouillée. Son losange est sur le trait, entre les
activités qu'il attend et celles qui le suivent, avec son nom dessous ; le
cliquer ouvre son détail dans le panneau. Tant qu'il n'est pas décidé **Go** ou **Go sous conditions**, les
activités qui le suivent sont verrouillées, avec toutes leurs activités ; un
No-Go arrête le processus. Ses livrables se rangent dans son dossier sous
**Décisions**, comme ceux d'un point de décision entre phases, et le travail
qui le suit les reçoit.

Le processus est terminé quand les phases dues sont terminées et tous les
points de décision décidés.

**Historique**, sur la carte Processus, liste toutes les actions, avec leur auteur, leur date et leur
commentaire.

## Relier les livrables

Le nom du **livrable** indique le résultat attendu. Si le fichier n'existe
pas encore, créez-le puis déposez-le dans les **Documents** du projet, par
exemple dans le dossier **Livrables** de l'activité. Pour utiliser le contenu
d'une page Wiki, enregistrez-le dans un fichier Markdown et déposez ce fichier.

L'icône de lien d'un livrable, **Relier un document**, ouvre les
documents du projet, rangés par dossier, avec une recherche ; un double-clic
relie directement le document choisi. Le document relié s'affiche sous le
livrable, avec **Ouvrir le document**, sur l'activité comme parmi les livrables
finaux, et la même icône, barrée, **Retirer le lien**, le détache sans le supprimer du projet. Un
lien se change à tout moment, même après une décision.

Un agent du processus peut aussi ranger un document qu'il a produit, en deux
étapes, chacune sur sa carte dans la conversation : il en enregistre d'abord une
copie dans le dossier **Livrables** de l'activité, puis propose de relier cette
copie au livrable. Rien n'est rangé ni relié sans votre accord. Si un autre
document est déjà relié, la carte du lien nomme celui qu'elle remplace.

Un document supprimé ne compte plus comme relié. Les décisions déjà prises
restent dans le journal. Avant la suppression d'un document relié, la
confirmation, dans Documents comme sur la carte d'un agent, nomme le livrable
et l'activité ou le point de décision qu'il laisse sans document. Pour remplacer son contenu en gardant le lien, ajoutez-en
plutôt une nouvelle version depuis **Gérer les versions**.

## Adapter le processus du projet

**Ajuster processus** ouvre l'éditeur sur la copie du projet, avec
[l'assistant processus](/help/fr/features/process-assistant). Vos
modifications sont enregistrées au fil de l'écriture, sans rien changer au
suivi tant qu'elles ne sont pas appliquées.

Dans **Vue**, ouvrez **Priorités** pour nommer vos niveaux, choisir leurs
couleurs et les classer du plus au moins urgent. Le crayon d'une phase, d'une
activité ou d'une sous-activité permet de choisir un niveau ou **Sans priorité**.
Le nom et la couleur apparaissent sur la carte et dans le détail après
application. Les dépendances et l'avancement restent inchangés.

Pour supprimer un niveau, retirez-le d'abord des étapes qui l'utilisent.
Vous pouvez aussi le renommer ou changer sa couleur pour toutes ces étapes.

**Appliquer au projet** montre d'abord ce qui va changer :

- **Appliqués sans impact** : les changements qui ne touchent aucun travail
  fait ;
- **À confirmer** : les changements qui touchent le travail en cours ou une
  décision déjà prise, avec leur conséquence ;
- les **agents à créer** dans le projet.

Un agent d'équipe nommé par le processus n'est ajouté que s'il est activé
dans une équipe que vous pouvez lire ; sinon il apparaît **À confirmer** et
il est retiré du processus à l'application.

Seule la copie du projet change : le processus de l'équipe reste tel quel.
**Fermer l'éditeur** revient au suivi ; le brouillon est conservé pour la
prochaine fois.
