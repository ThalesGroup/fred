---
title: Les documents
order: 30
description: Déposer les documents de l'équipe, les organiser, comprendre comment un agent les lit.
icon: folder
---

# Les documents

La page **Documents** réunit les documents de votre équipe. Ce sont eux qui permettent à un
agent de parler de _vos_ contenus et de vous montrer les passages sur lesquels
il s'appuie.

> Déposer, renommer, déplacer ou supprimer un document demande le rôle **Éditeur**. Tout
> membre peut en revanche les consulter et interroger un agent qui les utilise.

## Le corpus d'équipe

La page **Documents** présente le **corpus d'équipe** : la base documentaire
partagée entre ses membres.

Les documents se rangent dans des **bibliothèques**, comme des dossiers. Créez
d'abord une bibliothèque, puis déposez vos documents dedans.

Le panneau **Corpus** montre toute l'arborescence : ouvrez-le depuis son bouton,
à gauche de la liste. Cliquez
sur un dossier pour l'afficher dans la liste, double-cliquez pour le déplier ou
le replier, et double-cliquez sur un fichier pour l'ouvrir. Vous pouvez replier
le panneau et l'élargir en tirant son bord.

> **Un document déposé hors d'une bibliothèque ne sera jamais utilisé par un
> agent.** C'est le premier point à vérifier lorsqu'un document semble ignoré.

Les formats courants passent : PDF, texte, Word, OpenDocument, PowerPoint,
Excel, CSV, Markdown, mails, images, vidéos et enregistrements audio. Un format inhabituel peut être refusé ;
convertissez-le dans un format courant.

## Importer des vidéos et des enregistrements audio

Une vidéo (**.mp4**, **.mov**, **.mkv**, **.webm**, **.avi**) ou un
enregistrement audio (**.mp3**, **.wav**, **.m4a**, **.ogg**, **.flac**,
**.aac**) peut être déposé dans une bibliothèque, jusqu'à 100 Mo par fichier.
Les paroles sont retranscrites, avec le moment où chaque phrase est dite.

Selon la configuration, une vidéo est aussi découpée en scènes : pour chacune,
l'agent dispose d'une courte description de ce qu'on voit à l'écran (lieu,
personnes, actions, texte ou diapositives affichés). Il peut ainsi répondre à
« que montre la vidéo vers la dixième minute ? » comme à « qu'a dit
l'intervenant sur le budget ? ».

Une longue vidéo prend plusieurs minutes à traiter. La retranscription ne
distingue pas encore qui parle.

## Importer des mails

Un mail enregistré depuis Outlook (fichier **.msg**) ou depuis une autre
messagerie (fichier **.eml**) peut être déposé dans une bibliothèque. Pour
l'obtenir, faites glisser le mail hors de votre messagerie, ou utilisez
**Enregistrer sous**.

Ce qui est gardé : l'expéditeur, les destinataires, la date, l'objet, le texte
du mail et **le nom** de ses pièces jointes. Le texte des pièces jointes PDF,
Word et PowerPoint est lu aussi ; un même fichier joint plusieurs fois n'est lu
qu'une fois. Les autres pièces jointes (images, archives…) ne sont pas lues :
déposez-les à part si l'agent doit s'en servir. Les en-têtes de copie cachée
(Cci) ne sont pas ajoutés à la liste des destinataires extraite.
Un mail transféré en pièce jointe est lu aussi : son texte suit celui du mail.

> **Un mail déposé suit les droits d'accès du document.** Les personnes autorisées
> à le lire peuvent aussi consulter les noms et adresses présents dans son contenu.
> Vérifiez qu'il peut être partagé avant de le déposer.

Un mail chiffré ne peut pas être lu et sera refusé. Les signatures séparées
(`multipart/signed`) sont prises en charge ; les signatures S/MIME opaques
(`signed-data`, dont `.p7m`) ne le sont pas. Exportez une copie non chiffrée avec
une signature séparée ou sans signature. Un mail dépassant 25 Mo est refusé :
retirez ses pièces jointes les plus lourdes et enregistrez-le à nouveau.

## Un document du même nom existe déjà

Si un document porte déjà le même nom dans la bibliothèque visée, la plateforme vous le
dit **avant** d'envoyer quoi que ce soit, et vous laisse choisir :

- **Remplacer** : votre fichier devient une nouvelle version du document déjà
  présent, qui garde son nom, son dossier et ses liens ; la version précédente
  reste disponible un temps (voir plus bas).
- **Ignorer** : votre fichier est écarté de l'import, le document déjà présent
  ne bouge pas.

Vous pouvez répondre en une fois pour tous les fichiers concernés, ou fichier
par fichier. Le même nom dans une **autre** bibliothèque n'est pas un doublon :
ce sont deux documents indépendants.

> Si quelqu'un dépose ce nom pendant votre import, la question vous est simplement
> reposée dans le panneau de suivi : **Remplacer** ou **Ignorer**. Votre fichier
> n'est pas perdu, il attend votre réponse.

## Suivre vos imports

Dès que vous validez, la fenêtre se ferme : vous reprenez la main tout de suite et
l'envoi continue derrière. Un **panneau** s'ouvre à droite de la page et suit
chaque fichier. Vous pouvez le replier en simple bouton, le rouvrir, et
l'élargir en tirant son bord gauche. Il se replie tout seul quand le dernier
fichier qu'il suivait a disparu.

Chaque fichier passe par quatre temps. Le panneau les montre comme quatre
repères qui se cochent l'un après l'autre, et nomme celui en cours :

1. **Envoi du fichier** — votre navigateur transmet. Tant que ce temps dure,
   rien n'est encore arrivé sur la plateforme.
2. **Préparation du document** — la plateforme a reçu le fichier et le range.
3. **Extraction du contenu** — la plateforme lit le document. C'est presque toujours le
   temps le plus long : un PDF volumineux ou scanné peut y rester plusieurs
   minutes.
4. **Indexation** — la plateforme range ce qu'elle a lu pour pouvoir le retrouver.

La plateforme analyse quelques fichiers à la fois. Quand vous en importez plusieurs, ceux
qui attendent leur tour affichent **En attente…**, en gris, avec un repère
immobile : le fichier est bien arrivé, son analyse démarrera dès qu'une place se
libère.

**C'est à la fin du dernier temps, et pas à la fin de l'envoi, que le document
devient utilisable par un agent.**

Quand un fichier est arrivé au bout, sa ligne affiche **Ingestion terminée**
puis disparaît d'elle-même au bout de quelques secondes : le document est dans
le tableau, il n'y a plus rien à suivre. Seuls les fichiers en échec ou en
attente de réponse restent.

> Aucun de ces temps n'annonce de pourcentage : la plateforme ne sait pas combien de
> temps il lui reste, et préfère ne pas l'inventer. Un temps qui dure n'est
> pas un temps bloqué.

### Si un fichier échoue

Il reste dans le panneau avec la raison de l'échec, et un bouton **Réessayer**
tant que votre navigateur a encore le fichier sous la main. Si vous avez
rechargé la page entre-temps, le panneau vous demande de le sélectionner à
nouveau : un navigateur ne peut pas rouvrir un fichier tout seul.

### Annuler un envoi

Les fichiers partent quelques-uns à la fois. Ceux qui attendent encore leur tour
peuvent être annulés d'un clic ; ceux qui sont déjà partis appartiennent à la
plateforme et vont au bout.

### Si vous fermez l'onglet en cours d'import

Ce qui est déjà arrivé sur la plateforme continue sans vous. Le reste n'est jamais
parti : à votre retour, le panneau **nomme les fichiers qui ne sont pas
arrivés** et vous propose de les sélectionner à nouveau. Seuls ceux-là
repartent, vers la même bibliothèque.

## Après le dépôt

Sur la ligne de chaque document, une étiquette **Traitement** s'affiche le temps
de l'analyse et disparaît d'elle-même : vous n'avez rien à faire. Un repère peut
aussi y apparaître lorsqu'un import attend votre décision — un clic ouvre le
panneau, où la réponse se donne. Chaque document indique par ailleurs son
origine : **Déposé**, **Généré** par un agent, ou **Partagé**.

## Gérer ses documents

Depuis le corpus : **renommer**, **déplacer**, **prévisualiser**, **supprimer**, ou **exclure
de la recherche** — l'agent cesse alors d'en tenir compte sans que le document
disparaisse, et vous pouvez l'inclure à nouveau.

Un clic droit sur un fichier ou un dossier ouvre ces actions. **Copier le nom**
y place son nom exact dans le presse-papiers.

Chaque équipe dispose d'un **espace de stockage**, dont la page montre la
consommation. En approchant de la limite, un dépôt peut être refusé : faites du
ménage, ou demandez un ajustement à un administrateur de l'équipe.

### Renommer un document

Ouvrez les actions du document, puis **Renommer**. Le document reste le même :
ce qui le citait (un processus, une conversation, une page du wiki) le retrouve
toujours, et les agents le citent désormais sous son nouveau nom.

- L'extension du fichier (**.pdf**, **.docx**…) ne change pas.
- Deux documents d'un même dossier ne peuvent pas porter le même nom :
  choisissez-en un autre.
- Un document en cours de traitement se renomme une fois le traitement terminé.

### Déplacer un document ou un dossier

Ouvrez les actions du document ou du dossier, puis **Déplacer vers…**, et
choisissez le dossier qui le recevra ; un dossier peut aussi aller à la racine.
Un dossier part avec tout ce qu'il contient. Le document reste le même : ce qui
le citait (un processus, une conversation, une page du wiki) le retrouve
toujours.

- Le déplacement se fait dans le même espace. Pour un autre espace, utilisez
  **Copier vers…**.
- Le dossier de destination ne doit pas déjà contenir un élément du même nom :
  renommez-le d'abord.
- Un dossier ne peut pas aller dans lui-même ni dans un de ses sous-dossiers.
- Un document en cours d'analyse, ou en train d'entrer dans la recherche ou d'en
  sortir, se déplace une fois l'opération terminée.
- Un document utilisé par la recherche en sort quelques instants, le temps que
  la recherche le range à sa nouvelle place, puis l'agent le retrouve.
- Les dossiers remplis par une base de connaissances ne se déplacent pas et
  n'en reçoivent pas.

### Copier un document dans un autre dossier

Ouvrez les actions du document, puis **Copier vers…**. Choisissez le dossier qui
recevra la copie : dans le même espace, ou dans un autre espace de votre
organisation (un projet, votre espace personnel…) si vous y avez le rôle
**Éditeur**. Il suffit de pouvoir lire le document d'origine : un membre peut donc
copier un document de l'équipe dans son propre espace.

- La copie est un nouveau document. L'original ne bouge pas, et modifier ou
  supprimer l'un ne touche pas l'autre.
- Si le dossier contient déjà un document du même nom, la copie reçoit un numéro,
  par exemple **Rapport (2).pdf**. Le message de confirmation indique le nom retenu.
- La copie est analysée comme un document que vous auriez déposé, avec le même
  réglage que l'original. Elle devient utilisable par un agent une fois
  l'analyse terminée.
- Elle compte dans l'espace de stockage du dossier qui la reçoit.

### Ajouter une nouvelle version d'un document

Ouvrez les actions du document, puis **Gérer les versions**. Déposez le nouveau fichier :
il remplace le contenu du document, qui reste le même document. Son nom, son
dossier et ce qui le citait (un processus, une conversation, une page du wiki)
ne changent pas.

- La nouvelle version garde le type du fichier (**.pdf**, **.docx**…).
- Elle est analysée comme un document que vous auriez déposé. Tant que
  l'analyse n'est pas terminée, les agents utilisent la version précédente ; si
  l'analyse échoue, rien ne change.
- Les versions précédentes restent dans la liste pendant la durée de
  conservation de l'espace (une semaine, sauf réglage différent) : vous pouvez
  les **télécharger** ou les **rétablir**. Rétablir une version l'ajoute comme
  nouvelle version : rien n'est effacé.
- Seule la version actuelle compte dans l'espace de stockage.
- Vous pouvez ajouter une version pendant que le document est encore analysé,
  par exemple pour corriger un fichier tout juste déposé : l'analyse en cours
  s'arrête et c'est la nouvelle version qui est analysée. La recherche ne montre
  jamais l'ancien contenu.
- Si l'analyse du document a échoué, ajoutez une version corrigée : elle est
  analysée de la même façon, sans rien d'autre à lancer.
- On ajoute une version à la fois. Un document alimenté par une base de
  connaissances se met à jour depuis sa source.

La colonne **Ajouté par** indique qui a ajouté chaque document. Quand un agent l'a
rangé avec l'accord d'une personne, elle le précise : par exemple
**Alice via Assistant juridique**.

## Comment un agent lit vos documents

Ce fonctionnement explique la forme des réponses. Le choix ne vous appartient
pas : l'agent décide selon votre demande.

- **Recherche** — trouve les passages les plus pertinents et répond à partir
  d'eux. Rapide, et le bon réflexe pour « que sait-on sur X ? ». Elle ne remonte
  que ce qu'elle juge pertinent, donc **elle peut manquer des éléments**.
- **Lire** - consulte le texte extrait du fichier, par portions. La conversion
  ou l'OCR peut perdre des détails ; ces portions ne sont pas les pages du PDF.
- **Résumer** - produit un aperçu court et sélectionne les points principaux.
  Certains détails sont volontairement omis.
- **Extraire** - recherche les informations demandées dans les portions du
  document, puis réunit les résultats en retirant les doublons. Cela ne garantit
  ni de tout retrouver ni de compter chaque occurrence. Si une portion échoue,
  la demande signale un échec, jamais une absence d'information. Au-delà de la
  limite de taille, seuls le début et la fin sont traités et un avertissement
  accompagne le résultat, même s'il est vide.

Sur un même **contrat de maintenance**, trois demandes illustrent la différence :

| Demande                                                    | Résultat attendu                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------ |
| « Cite la clause de résiliation. »                         | Le libellé du passage dans le texte extrait.                             |
| « Résume ce contrat en deux phrases. »                     | Une synthèse des points principaux, sans tous les détails.               |
| « Relève les échéances, les actions et les responsables. » | Une liste structurée des éléments trouvés, avec les limites éventuelles. |

Exprimez votre besoin : l'agent choisit l'outil. Les packs **Pièces jointes** et
**Documents de l'espace** les regroupent déjà ; la vue **Avancé** permet de les
régler séparément. La confirmation avant résumé ou extraction est activée par
défaut et peut être réglée sur l'agent.

Un document jamais utilisé ? Voir
[Problèmes courants](/help/fr/troubleshooting/common-problems).
