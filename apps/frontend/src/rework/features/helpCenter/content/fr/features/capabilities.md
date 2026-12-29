---
title: Les capacités
order: 15
description: Ce que chaque capacité permet, ce qu'elle ne fait pas, et quand elle est utile.
icon: extension
---

# Les capacités

Une **capacité** est une chose qu'un agent sait faire en plus de répondre :
chercher dans les documents de l'espace, remplir une présentation, produire une
page web. Elles s'activent dans l'onglet **Capacités** d'un agent (voir
[Les agents](/help/fr/features/agents)).

Cette page décrit chacune d'elles : ce qu'elle fait, ses limites, et un cas où
elle est utile.

> **La liste affichée par l'interface fait foi.** Elle dépend du déploiement et
> de ce que l'administrateur a ouvert à votre équipe : une capacité décrite ici
> peut ne pas y figurer, et un déploiement peut en proposer d'autres.

## Données et connaissances

### Documents

**Ce qu'elle fait** - l'agent lit et recherche dans les documents que vous lui
confiez. Deux packs choisissent où il regarde ; activez-en un ou les deux :

- **Pièces jointes** - les utilisateurs peuvent joindre des fichiers à la
  conversation (un trombone apparaît dans le chat). L'agent les lit, les résume
  et répond aux questions qui les concernent.
- **Documents de l'espace** - l'agent recherche dans les documents de l'espace
  où il est utilisé, et dans ceux de son espace d'origine (équipe ou
  organisation), puis cite les passages utiles. Vous pouvez le limiter à
  certains dossiers de son espace d'origine. Ce pack active aussi
  [Dossiers de documents](/help/fr/features/capabilities#dossiers-de-documents) : l'agent peut ranger les
  documents de l'espace de la conversation, toujours avec votre accord.

Un agent ne voit rien d'autre : un agent de projet ne lit que les documents du
projet, jamais ceux de l'équipe ; un agent d'équipe utilisé dans l'équipe ne lit
que ceux de l'équipe. Un agent d'équipe ouvert dans un projet lit tout le
projet, plus les dossiers de l'équipe qui lui sont attribués.

Avec l'un ou l'autre pack, l'agent peut aussi lire le texte d'un document ou
en relever les informations demandées. Les façons de lire sont détaillées
sur [Les documents](/help/fr/features/resources).

**Ses limites** - dans son espace d'origine, la recherche ne voit que les
bibliothèques rattachées à l'agent. Une pièce jointe reste dans sa conversation
et n'est jamais ajoutée aux documents de l'espace. La recherche remonte les
passages qu'elle juge pertinents : elle est rapide, mais pas exhaustive. La
comparaison de documents ne fonctionne que sur les documents de l'espace : elle
vient donc avec le pack **Documents de l'espace**.

Le mode **Documents uniquement** utilise les sources documentaires autorisées par l'agent, pièces jointes comprises. Voir [Les conversations](/help/fr/features/chat#choisir-les-sources-de-la-reponse).

**Exemples** - avec **Pièces jointes** seulement, joindre un contrat et demander
à l'agent d'en relever les échéances. Avec **Documents de l'espace**, demander
ce que prévoient les procédures de l'équipe pour un incident.

Cette capacité en regroupe plusieurs, que la vue **Avancé** sépare :

| Fonction                          | Ce qu'elle fait                                                                | À savoir                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Documents                         | Recherche dans les pièces jointes, les documents de l'espace, ou les deux      | Peut afficher un trombone et un sélecteur de bibliothèque ou de document dans la conversation                      |
| Exploiter les fichiers tabulaires | Interroge les fichiers tabulaires des bibliothèques et les CSV ou Excel joints | Les nouveaux CSV et Excel joints sont interrogeables en SQL ; les anciens Excel peuvent n’avoir qu’un aperçu texte |
| Résumer un document               | Produit le résumé d'un document                                                | Confirmation activée par défaut ; longueur réglable                                                                |
| Comparer des documents            | Retrouve les passages proches d'un passage donné                               | Travaille sur les documents de l'espace, jamais sur une pièce jointe                                               |
| Lire le texte d'un document       | Lit le texte extrait du fichier, par portions                                  | La conversion peut perdre des détails du fichier original                                                          |
| Extraire des informations         | Relève les informations correspondant à votre demande                          | Peut manquer des éléments ; limites signalées et confirmation activée par défaut                                   |

Utilisez les outils tabulaires pour lire les tableaux complets des CSV et Excel
joints ; les outils de lecture documentaire sont destinés aux pièces jointes
textuelles.

En mode **Simple**, désactiver un pack conserve ce que l'autre utilise encore ;
désactiver les deux retire la capacité **Documents**. En mode **Avancé**, la
carte **Documents** commence par les interrupteurs **Pièces jointes** et
**Documents de l'espace** : si vous désactivez les deux, la carte se
désactive. Les agents existants conservent leurs réglages tant que vous ne les
modifiez pas.

### Rechercher sur le Web

En mode **Simple**, sélectionnez **Rechercher sur le Web** pour permettre à
l'agent de rechercher des sources publiques et de lire des pages Web.

### Accès au Wiki de l'équipe

> **Beta.** Le wiki porte l'étiquette **Beta** dans la navigation de l'équipe :
> c'est une proposition, pas encore une fonctionnalité figée. Sa conception
> peut évoluer d'après les retours d'usage — les vôtres sont attendus.

**Ce qu'elle fait** — l'agent lit les pages du wiki de l'équipe et suit les
règles qui y sont écrites. Selon le mode choisi, il peut aussi **proposer** des
pages et des modifications. Activer cette capacité pour une équipe est aussi ce
qui donne un wiki à ses membres.

**Ses limites** — aucun mode ne permet à l'agent de supprimer, renommer ou
déplacer une page. Une proposition vous est toujours soumise avant d'être
écrite. Pour compléter une page, l'agent ne touche qu'aux passages concernés ;
si sa proposition modifie ou retire des lignes existantes, elles s'affichent
directement dans la demande de confirmation. Le wiki est un espace de règles et
de notes rédigées par l'équipe, pas un substitut au corpus documentaire.

**Dans un projet** — un agent de l'équipe ouvert dans l'un de ses projets lit
à la fois le wiki du projet et celui de l'équipe. Il propose ses modifications
au wiki du projet, et à celui de l'équipe seulement si vous le lui demandez
explicitement.

**Un exemple** — une équipe consigne dans son wiki ses conventions de nommage ;
l'agent chargé de rédiger des comptes rendus les applique sans qu'on les lui
rappelle à chaque fois.

### Mémoire

**Ce qu'elle fait** — dans son espace d'origine, l'agent retient de courtes
notes d'une conversation à l'autre : un choix que vous avez fait, une préférence,
un fait que vous lui avez confirmé. Quand il retient quelque chose, il vous le dit, et une petite
carte **Mémorisé** apparaît dans la conversation. Cliquez sur **Annuler** sur
cette carte pour retirer la note aussitôt. Si vous corrigez ce qu'il a
retenu, il met la note à jour, et la carte **Mémoire modifiée** vous permet
d'annuler la modification.

**Une mémoire partagée** — la mémoire appartient à l'instance de l'agent dans
son espace d'origine, pas à une conversation : toutes les personnes qui utilisent
cette instance en profitent, y compris depuis les projets qui héritent de l'agent.
Elle sert au travail de l'équipe : l'agent refuse de retenir des
informations personnelles sur une personne (famille, santé, vie privée…). Ne lui
confiez donc rien que vous ne partageriez pas avec l'espace.

**Un agent hérité la lit seulement** — quand vous discutez avec un agent d'équipe
depuis un projet, il ne peut ni modifier sa mémoire ni proposer de changements,
même si vous pouvez modifier cet agent dans l'équipe. Pour l'enrichir, ouvrez une
conversation ou gérez ses notes dans son espace d'origine. Pour des notes propres
au projet, activez la capacité Mémoire sur un agent du projet. Un agent appelé
par un autre agent consulte lui aussi sa mémoire en lecture seule.

**Validée dans l'espace d'origine** — si vous pouvez modifier l'agent, ce
qu'il retient pour vous s'applique tout de suite. Sinon, l'agent propose la
note, la modification ou le retrait : la carte indique **en attente de
validation**, et l'agent ne s'en sert qu'une fois validée par une personne qui
peut modifier l'agent. Cliquez sur **Annuler** sur la carte pour retirer votre
proposition.

**Où la gérer** — dans l'espace d'origine de l'agent, les personnes qui peuvent
le modifier retrouvent ses notes dans l'onglet **Mémoire** de ses réglages, une
fois l'agent enregistré avec la Mémoire activée : elles valident ou refusent les propositions des
membres dans **À valider**, peuvent ajouter des notes, les modifier, en retirer,
et consulter l'**Historique** des notes retirées ou remplacées (qui les a
changées, et quand).

**La consulter pendant une conversation** — le bouton **Mémoire**, au-dessus de
**Raisonnement complet** sur le côté de la conversation, ouvre un panneau qui affiche les
notes en attente de validation, puis les notes que l'agent a retenues. Dans son
espace d'origine, si vous pouvez modifier l'agent, vous y validez ou refusez les
propositions. Depuis une conversation de projet avec un agent hérité, ce panneau
est en lecture seule.

**Une confirmation dans un cas précis** — si l'agent veut retenir ou modifier une
note juste après avoir consulté un document ou une autre source, il vous
demande d'abord votre accord. Acceptez seulement si la note reprend ce que vous
avez vous-même dit ou confirmé : cela évite qu'un texte lu par l'agent
s'inscrive dans sa mémoire à votre insu. Cette confirmation peut être désactivée
dans les réglages de la capacité.

**Ses limites** — une note fait au plus 500 caractères, un agent garde au
plus 20 notes, et au plus 20 propositions attendent d'être validées. La mémoire complète les instructions de l'agent ; elle ne les
remplace pas. Si l'agent dit qu'il retient quelque chose mais que la carte
**Mémorisé** n'apparaît pas, rien n'a été retenu : activez le raisonnement ou
choisissez un modèle plus puissant.

**Un exemple** — « Pour nos comptes rendus, utilise toujours le format court. »
L'agent le retient, et l'applique dans les conversations suivantes, y compris
celles de vos collègues.

### Processus du projet

**Ce qu'elle fait** — dans un projet qui suit un processus, l'agent sait où en
est le travail : les phases et les activités, ce qui est fait ou en cours, les
points de décision, qui les décide et leur décision, les documents attendus et les
livrables déjà reliés. Il range un
document dans le dossier des livrables d'une activité (**Livrables**, ou
**Deliverables** dans un processus associé en anglais) : une pièce jointe, un
fichier qu'il vient de produire ou un document du projet. Il peut aussi
proposer de relier ce document à un livrable attendu.

**Les activités ont un numéro** — l'agent les désigne par leur numéro, comme
dans la vue du processus : « 1.2 » est la deuxième activité de la phase 1.
Vous pouvez faire de même : « range le rapport dans l'activité 1.2 ».

**Vous gardez la main** — ranger un document et le relier à un livrable sont
deux étapes, chacune sur sa carte, comme dans la section **Dossiers de
documents**. Pour le lien, la carte indique par exemple : « Relier
« rapport.docx » au livrable « Synthèse du DCE » de l'activité 1.1 ».
**Relier** fait le lien, comme depuis la page du processus ; **Refuser** ne
change rien. Si un autre document est déjà relié, la carte nomme celui qu'elle
remplace. Si le document a été supprimé entre-temps, la carte dit que le
processus n'accepte plus ce lien.

**Les entrants aussi** — sur la carte d'une activité, chaque entrant a son
**Relier un document**. Reliez le document dont l'activité part, le DCE par
exemple : l'agent lancé depuis cette carte sait alors de quel document vous
parlez. Un entrant qui est le livrable d'une activité précédente partage son
lien avec ce livrable. Sans entrants désignés par le processus, l'agent
reçoit les livrables des activités terminées en amont et les documents
attendus déjà reliés.

**Avec vos droits** — l'agent agit en votre nom. Si vous pouvez seulement
consulter le projet, il vous dit où en est le processus mais ne range ni ne
relie rien.

**Comment l'activer** — dans l'onglet **Capacités** de l'agent, activez
**Processus du projet**, et aussi **Dossiers de documents** pour qu'il range
des documents : avec **Processus du projet** seul, il lit le processus et vous
demande d'enregistrer le fichier vous-même. Les agents créés en appliquant un
processus à un projet ont déjà les deux. Un agent de l'équipe qui l'a
fonctionne dans chacun de ses projets qui suit un processus ; ailleurs, il
indique qu'il n'y a pas de processus.

**Modifier le projet depuis la conversation** — demandez par exemple « Termine
les activités 1.1 et 1.2 et ajoute une activité de test après 1.2 ». La carte
récapitule les changements proposés. Ouvrez le détail pour vérifier les
modifications du YAML, y compris les dépendances. **Appliquer au projet**
enregistre toute la carte avec vos droits. **Refuser** laisse le projet intact.
Si le processus a changé, demandez une nouvelle proposition. Un brouillon en
attente doit être examiné dans l'éditeur avant de modifier le plan par chat.

Vous pouvez aussi rouvrir une activité. Une décision du comité exige une
carte distincte. Vérifiez la date, le résultat et les éventuelles conditions
avant de la confirmer. Seules les personnes habilitées peuvent l'enregistrer.
Pour ignorer une activité ou rouvrir une décision, utilisez **Avancement**.
Pour créer ou rattacher un agent au plan, utilisez l'éditeur.

**Un exemple** — « Mets la synthèse que tu viens d'écrire dans les livrables
de l'activité 1.1. » L'agent la range, puis vous demande s'il doit la relier
au livrable « Synthèse du DCE ».

### Dossiers de documents

**Ce qu'elle fait** — l'agent parcourt les dossiers de l'espace de la
conversation, crée un dossier et y enregistre un document : une pièce jointe,
un fichier qu'il a produit, un document qu'il est en train de rédiger ou un
document de l'espace. Il peut aussi ajouter une nouvelle version d'un document
de l'espace à partir de l'un de ces fichiers : le document garde son nom, son
dossier et ses liens, et la version précédente reste disponible. Il peut enfin
renommer, déplacer dans un autre dossier de l'espace ou supprimer un document ou
un dossier.

**Toujours avec votre accord** — avant chaque création, enregistrement, nouvelle
version, changement de nom, déplacement ou suppression, une carte vous montre l'action, le
nom du document ou du dossier, le dossier où il se trouve et l'espace.
**Enregistrer**, **Créer**, **Ajouter la version**, **Renommer**, **Déplacer** ou
**Supprimer**
le fait avec vos droits ; **Refuser** ne change
rien. Une carte correspond à une seule action ; si elle échoue pour un moment,
**Réessayer** la relance, sinon elle se ferme et l'agent apprend pourquoi.

**Où sont les brouillons** — un document que l'agent rédige reste dans la
conversation, visible dans le panneau **Fichiers**, tant que personne ne
l'enregistre. Vous pouvez aussi l'enregistrer vous-même depuis ce panneau.

**Comment l'activer** — dans l'onglet **Capacités** de l'agent, activez le
pack **Documents de l'espace**, qui l'inclut. Pour l'activer seule, ou pour la
retirer du pack, passez en vue **Avancé** et utilisez l'interrupteur
**Dossiers de documents**.

**Ses limites** — l'agent n'agit que dans l'espace de la conversation, et
seulement si vous pouvez y ajouter des documents ; sinon, il vous dit pourquoi
il n'a rien changé. Il enregistre une copie : si le nom est déjà pris, la copie
reçoit un numéro, et l'agent peut alors proposer une nouvelle version du
document existant, même s'il est encore en cours d'analyse. Si le document a
changé entre sa proposition et votre accord, la nouvelle version n'est pas
ajoutée : redemandez-la à l'agent. Il ne
supprime qu'un dossier sans document, ses sous-dossiers vides partant avec lui ;
pour un dossier qui contient des documents, il vous le dit et ne propose rien.
Un document supprimé disparaît comme si vous l'aviez supprimé vous-même.

**Un exemple** — « Range le compte rendu que tu viens d'écrire dans le
dossier Réunions. » L'agent vous montre la carte ; vous acceptez, et le
document apparaît dans le dossier.

## Production de documents

### Générer un document Word

**Ce qu'elle fait** — l'agent rédige un document dans un panneau latéral ouvert
à côté de la conversation. Le document se retravaille au fil des échanges, vous
pouvez l'éditer vous-même, puis le télécharger au format Word ou Markdown.

**Ses limites** — c'est un document texte : titres, paragraphes, listes. Il n'y
a ni gabarit d'entreprise, ni mise en page complexe, ni maîtrise fine de la
typographie.

**Un exemple** — « Rédige une note de synthèse à partir des trois rapports que
nous venons de parcourir. »

### Remplir un document PowerPoint

**Ce qu'elle fait** — l'agent remplit un modèle PowerPoint que vous avez
déposé sur l'agent. Chaque emplacement à remplir est un repère placé dans une
diapositive et décrit dans les commentaires de celle-ci ; un repère peut
attendre du texte ou une image tirée d'un dossier de Documents.

**Ses limites** — l'agent remplit un modèle, il ne conçoit pas de
présentation : sans modèle déposé, la capacité ne fonctionne pas. Le modèle est
vérifié au dépôt et les erreurs de repérage vous sont signalées. Un agent
dupliqué ou copié dans une autre équipe emporte son propre exemplaire du modèle.

**Un exemple** — un modèle de revue mensuelle en cinq diapositives, que l'agent
remplit chaque mois à partir des documents de la période.

### Générer une présentation

**Ce qu'elle fait** — l'agent construit une présentation PowerPoint à partir de
votre demande, sur le template de votre entreprise ou, à défaut, sur le
template de la plateforme. Pour chaque slide, il choisit la slide du template qui
convient le mieux au contenu et la remplit. Quand le template a une
slide qui peut recevoir un graphique, les chiffres deviennent des
graphiques modifiables, aux couleurs du template, des barres et secteurs
jusqu'aux radars, nuages de points et bulles ; un graphique en secteurs
affiche des pourcentages, sauf si vous donnez une unité (M€, personnes…) :
il affiche alors les valeurs. La présentation s'affiche dans un
aperçu à côté de la conversation et se télécharge en `.pptx`. Le bouton
d'information à côté du téléchargement montre **Ce qui a été construit** :
chaque slide, son type, et ce qui a été raccourci, laissé de côté ou
continué sur une autre slide.

**Comment la configurer** — activez la génération de présentations sur l'agent.
Il utilise le modèle partagé choisi par un administrateur plateforme, ou le modèle
Fred intégré. L'administrateur peut déposer un `.pptx`, suivre son analyse en
arrière-plan et vérifier les diapositives dans
[Administration](/help/fr/features/administration#le-template-de-présentation-de-la-plateforme).
Le dépôt d'un modèle propre à l'agent et son statut de préparation ne sont pas
encore raccordés.

**Utiliser un modèle de vision** — cette option n'est pas disponible dans Weaver.
L'analyse et les noms reposent sur des règles de structure. Les administrateurs
peuvent corriger les noms et les types détectés à la main.

Pour préparer un modèle partagé, consultez
[Préparer votre template PowerPoint](/help/fr/guides/prepare-powerpoint-template).

**Forcer de la variété** — limite le nombre de fois qu'une même slide
revient dans une présentation. **Par nom de slide** (par défaut) : chaque
slide du template sert au plus le nombre de fois choisi. **Par type de slide
identifié** : chaque type (des listes à puces, par exemple) revient au plus ce
nombre de fois, même sur des slides différentes. Avec **1**, chaque
slide est différente ; avec **2** (par défaut), une slide peut
revenir une fois. La limite compte dans chaque section : une section (un pays,
par exemple) peut reprendre les mêmes slides qu'une autre. Des
slides identiques à la suite ne sont faites que si vous le demandez. Quand le template contient trop peu de slides pour la
présentation demandée, l'agent fait au mieux. Sur la première présentation
d'une conversation, l'agent est invité à revoir celles qui se répètent trop.
Interrupteur coupé : aucune limite. Le changement vaut dès la présentation
suivante, sans relire le template.

**Le fil de la présentation** — pour chaque slide, l'agent décide
d'abord ce que le public doit en retenir, en une phrase, puis choisit ce qu'il
montre pour le prouver. Cette phrase ouvre les notes de l'orateur, et le
titre la résume en quelques mots. Elle n'est affichée sur les slides que
si vous demandez les messages clés sur les slides, et seulement sur
celles dont le template prévoit une place pour elle.
Quand le contenu vient de vos documents ou de ce que vous avez écrit dans la
conversation, les notes disent d'où il vient ; les connaissances générales
n'ont pas de source. L'agent n'invente des chiffres que si vous demandez
des données d'exemple ou fictives ; le graphique l'indique alors
(« illustratif »). L'agent ne vérifie pas les chiffres : vérifiez-les avant de
présenter.

**Valider le plan avant de construire** — désactivé par défaut. Activé, l'agent
montre d'abord son plan pour la première présentation d'une conversation : le
public, le message principal, une ligne par slide et ce que la
construction changerait (une slide construite sous un autre type, par
exemple). Il attend votre
réponse : validez-le ou dites ce qu'il faut changer, et il construit. Pour
passer cette étape une fois, demandez-lui de construire directement, sans plan.
Une fois le plan validé, les slides restent telles que convenu : l'agent
n'est pas invité à revoir celles qui se répètent. Les modifications d'une
présentation déjà livrée n'attendent jamais.

**Modifier une présentation livrée** — demandez-le dans la même conversation :
l'agent modifie la dernière présentation qu'il y a livrée, jamais une plus
ancienne. Désignez les slides par leur numéro dans le fichier : changez
le texte de la slide 4, ajoutez une slide après la 2, déplacez la
6 après la 3, supprimez la 5. Pour donner à une slide l'apparence d'une
autre, demandez « la même mise en page que la slide 3 ». Les autres
slides restent telles quelles.

**Les images** — l'agent prend les images dans un dossier des documents de
votre équipe : nommez le dossier dans votre demande (« les images de
Images/Sites »). Seules les slides du template qui ont une zone d'image
en affichent une. Un fichier qui n'est pas une image utilisable est laissé de
côté, et **Ce qui a été construit** le signale.

**Ses limites** — l'agent n'utilise que les slides que le template
contient : il n'en dessine pas de nouvelles. Quand un contenu ne tient dans
aucune slide (trop d'éléments, par exemple), il le découpe ou le
raccourcit. Si la lecture du template échoue, l'agent reste indisponible : le
formulaire en donne la raison ; enregistrez l'agent pour le relire.

**Un exemple** — « Prépare une présentation de dix slides sur nos
résultats trimestriels pour le comité de direction. »

### Générer un fichier Excel

**Ce qu'elle fait** — l'agent transforme des données de la conversation en un
fichier Excel que vous téléchargez depuis le chat. Un tableau standard a une
ligne d'en-tête figée et filtrable. Les colonnes peuvent afficher du texte, des
nombres, des pourcentages, des montants avec leur devise ou des dates au
format de votre ordinateur. L'agent peut ajouter une ligne de totaux calculée
par Excel (somme, moyenne, minimum, maximum, nombre), ainsi que des colonnes
calculées ligne par ligne à partir d'autres colonnes, avec de vraies formules
Excel : addition, soustraction, multiplication, division ou part du total (par
exemple « une colonne TTC égale à HT × 1,2 »). Il peut aussi écrire d'autres
formules Excel : recherches dans un autre onglet, sommes sous condition,
statistiques (écart type, centiles, rang), calculs de prêt et
d'investissement, mise en forme de texte, jours ouvrés et autres dates, ou un
onglet de synthèse qui reprend les autres (« ajoute un onglet Synthèse avec le
total de chaque onglet »). Les fichiers gardent leurs formules et affichent
leurs résultats même dans une visionneuse qui ne recalcule pas. La date du
jour est celle de la création du fichier, indiquée par **Calculé le** dans
l'aperçu ; Excel la met à jour à l'ouverture.

**Mise en page et formatage** - Une feuille peut contenir un titre fusionné,
des en-têtes ou des totaux en couleur, des bordures et des dimensions ajustées.
Décrivez la présentation souhaitée ou joignez une capture lisible si le modèle
de l'agent accepte les images. L'agent peut aussi choisir la présentation selon
le contenu. À partir d'une capture, il reprend les valeurs lisibles et le
formatage visible et peut estimer les dimensions.

**Modifier un fichier généré** — indiquez le fichier et demandez le changement :
« ajoute une colonne Écart », « ajoute une ligne avec ces valeurs », « sépare
ce tableau en 2 onglets, avec le Nord dans le premier ». L'agent ne modifie
que ce que vous demandez, le reste du fichier ne change pas, et les formules
suivent les lignes et colonnes déplacées. Chaque modification produit une
nouvelle version (« Budget-v2.xlsx », « Budget-v3.xlsx ») ; la carte de la plus
récente porte la mention **Dernière version**, et les précédentes restent
téléchargeables. Cela fonctionne même longtemps après la création du fichier,
tant qu'il reste disponible dans la même conversation. Choisissez la version à
modifier ; une version qui a déjà un successeur ne peut pas en produire un autre.
Pour changer la structure ou les styles d'une feuille
mise en forme, l'agent peut régénérer le classeur avec la présentation demandée.
Lorsqu'une fusion masquerait une valeur ou une formule pendant la génération
d'une feuille, le classeur garde les cellules concernées séparées.

**Ses limites** — l'agent écrit lui-même chaque valeur, le fichier reste donc
de taille modeste : au plus 10 feuilles, 5 000 lignes par feuille et 50 000
cellules en tout ; au-delà, l'agent vous le dit et propose de découper les
données. Les graphiques ne sont pas encore disponibles : ajoutez-les dans Excel
à partir des données. Pas de couleurs selon les valeurs, pas de macro. L'agent
modifie les fichiers qu'il a générés dans la conversation ; il ne reprend pas un
fichier que vous avez modifié vous-même dans Excel. Les modifications
qui ne peuvent pas conserver les références des formules sont refusées avec une
explication. Certaines
formules ne sont pas disponibles, comme les nombres aléatoires, les liens vers des
sites ou vers d'autres fichiers. Supprimer la conversation retire aussi ses
fichiers générés lors du nettoyage de la conversation.

**L'aperçu** - Le bouton **Aperçu** ouvre une vue en lecture seule à côté de
la conversation. Il affiche les cellules fusionnées, les couleurs et les autres
styles du classeur, jusqu'à 2 000 lignes par feuille. Le bouton sous la grille
affiche jusqu'à 500 lignes supplémentaires à la fois. Faites glisser le
bord droit d'un en-tête de colonne ou le bord inférieur d'un numéro de ligne
pour le redimensionner. Double-cliquez sur le bord pour ajuster la dimension au
contenu de l'aperçu. Double-cliquez dans le coin supérieur gauche de la grille
pour ajuster toutes les colonnes et les lignes affichées sur la feuille.
Ces ajustements ne modifient que l'aperçu, pas le classeur téléchargé.
Téléchargez le fichier pour modifier les cellules dans Excel ou voir le reste
de la feuille.

**Un exemple** - « Mets ces dépenses dans un fichier Excel avec un titre
fusionné, une ligne d'en-tête bleue, les montants en euros et le total surligné. »

### Générer une page web (HTML/CSS)

**Ce qu'elle fait** — l'agent produit une page ou un composant web, affiché
dans un aperçu à côté de la conversation. L'aperçu se télécharge en HTML, PDF
ou image.

**Ses limites** — HTML et CSS uniquement : pas de JavaScript, donc rien
d'interactif. L'aperçu est en lecture seule et la page produite reste de taille
modeste ; au-delà, l'agent doit l'alléger. Ce n'est pas un outil de publication :
rien n'est mis en ligne.

**Un exemple** — « Présente ces indicateurs sous forme d'un tableau de bord
d'une page, que je puisse exporter en PDF. »

## Intelligence et orchestration

### Raisonnement

**Ce qu'il fait** — un mode où l'agent prend le temps de décomposer le
problème avant de répondre. Ce n'est pas une capacité à activer sur l'agent :
il suit le modèle de langage choisi, et se règle dans la conversation (voir
[Les conversations](/help/fr/features/chat#choisir-le-modele-et-le-raisonnement)).

**Ses limites** — il n'est proposé qu'avec les modèles pour lesquels
l'administrateur l'a activé. Les réponses sont plus lentes et plus coûteuses. Il apporte peu sur une
recherche simple, davantage sur une analyse en plusieurs étapes.

**Un exemple** — comparer deux offres sur une dizaine de critères et justifier
un classement.

### Solliciter d'autres agents

**Ce qu'elle fait** — l'agent peut confier une tâche à d'autres agents, qui
répondent avec leurs propres instructions et connecteurs. Par défaut, il peut
solliciter **tous les agents de l'espace** où se tient la conversation : dans
un projet, ce sont les agents du projet et ceux de l'équipe ajoutés au projet,
y compris quand l'agent lui-même vient de l'équipe. Un agent ajouté plus tard à
l'espace peut être sollicité tout de suite, sans rien régler. L'autre agent
travaille dans l'espace de la conversation : il lit tous les documents de cet
espace, plus ceux de son propre espace, limités aux dossiers choisis dans ses
réglages.

Pour limiter la liste, choisissez **Agents spécifiques…** sur la carte de la
capacité, cochez les agents voulus et, pour chacun, indiquez comment :
**Autonome** (l'agent décide quand le solliciter) ou **Sur demande** (il ne
peut le solliciter que si l'utilisateur le mentionne avec `@` dans un message,
voir [Les conversations](/help/fr/features/chat#mentionner-un-agent)).

Un agent choisi qui n'est plus disponible (désactivé, supprimé ou plus
accessible) n'est plus sollicité : la liste le signale comme plus disponible,
décochez-le pour le retirer. Ce que consomme l'autre agent est compté sur
l'espace de la conversation : un projet qui sollicite un agent de son équipe
paie cette consommation.

**Ses limites** — l'autre agent ne reçoit que la demande que l'agent rédige
pour lui, jamais la conversation. Il ne peut ni vous poser de questions ni
lancer d'actions qui demandent votre accord, et il ne peut pas solliciter à son
tour un autre agent.

**Un exemple** — un assistant commercial qui demande à l'agent juridique de
vérifier une clause avant de rédiger sa réponse.

## En dehors des packs

La vue **Simple** présente des packs : des ensembles cohérents, activés d'un
clic sur leur carte. La vue **Avancé** peut faire apparaître des capacités qui
n'appartiennent à aucun pack — notamment des capacités d'administration
réservées à des agents d'exploitation. Elles obéissent à la même règle que les
autres : votre équipe ne les voit que si l'administrateur les lui a ouvertes.

Certains agents, comme les agents à parcours guidé, viennent avec leurs
capacités et ne proposent pas de packs. Le formulaire les liste sous **Inclus
avec cet agent** : elles restent actives, et vous y réglez leurs options, par
exemple pour lier l'agent à des bibliothèques précises.

## Diagrammes techniques

Activez Diagrammes techniques dans les outils avancés de l'agent lorsque votre organisation le propose. Les outils imposés restent régis par l'administrateur. Décrivez les éléments, les connexions et la disposition du graphe dans le chat. Le diagramme sélectionné est la cible par défaut des modifications ; une référence explicite est prioritaire.

Ouvrez les diagrammes depuis Fichiers. Chaque diagramme dispose d'un onglet avec zoom, ajustement et export draw.io ou PNG. Une référence dans une réponse ouvre sa révision historique exacte ; Dernière version revient à la version courante. L'aperçu fonctionne localement sans accès réseau externe. Les diagrammes restent accessibles après réouverture de la conversation ou de sa branche préparée, même si la conversation d'origine a été supprimée. L'import XML arbitraire et la suppression individuelle des diagrammes ne sont pas proposés.
