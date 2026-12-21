---
title: Les capacités
order: 15
description: Ce que chaque capacité permet, ce qu'elle ne fait pas, et quand elle est utile.
icon: extension
---

# Les capacités

Une **capacité** est une chose qu'un agent sait faire en plus de répondre :
chercher dans les documents de l'équipe, remplir une présentation, produire une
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
- **Documents de l'équipe** - l'agent recherche dans les documents de l'équipe
  et cite les passages utiles. Vous pouvez le limiter à certains dossiers.

Avec l'un ou l'autre pack, l'agent peut aussi lire le texte d'un document ou
en relever les informations demandées. Les façons de lire sont détaillées
sur [Les ressources](/help/fr/features/resources).

**Ses limites** - la recherche dans les documents de l'équipe ne voit que les
bibliothèques rattachées à l'agent. Une pièce jointe reste dans sa conversation
et n'est jamais ajoutée aux documents de l'équipe. La recherche remonte les
passages qu'elle juge pertinents : elle est rapide, mais pas exhaustive. La
comparaison de documents ne fonctionne que sur les documents de l'équipe : elle
vient donc avec le pack **Documents de l'équipe**.

Le mode **Documents uniquement** utilise les sources documentaires autorisées par l'agent, pièces jointes comprises. Voir [Les conversations](/help/fr/features/chat#choisir-les-sources-de-la-reponse).

**Exemples** - avec **Pièces jointes** seulement, joindre un contrat et demander
à l'agent d'en relever les échéances. Avec **Documents de l'équipe**, demander
ce que prévoient les procédures de l'équipe pour un incident.

Cette capacité en regroupe plusieurs, que la vue **Avancé** sépare :

| Fonction                          | Ce qu'elle fait                                                                | À savoir                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Documents                         | Recherche dans les pièces jointes, les documents de l'équipe, ou les deux      | Peut afficher un trombone et un sélecteur de bibliothèque ou de document dans la conversation                      |
| Exploiter les fichiers tabulaires | Interroge les fichiers tabulaires des bibliothèques et les CSV ou Excel joints | Les nouveaux CSV et Excel joints sont interrogeables en SQL ; les anciens Excel peuvent n’avoir qu’un aperçu texte |
| Résumer un document               | Produit le résumé d'un document                                                | Confirmation activée par défaut ; longueur réglable                                                                |
| Comparer des documents            | Retrouve les passages proches d'un passage donné                               | Travaille sur les documents de l'équipe, jamais sur une pièce jointe                                               |
| Lire le texte d'un document       | Lit le texte extrait du fichier, par portions                                  | La conversion peut perdre des détails du fichier original                                                          |
| Extraire des informations         | Relève les informations correspondant à votre demande                          | Peut manquer des éléments ; limites signalées et confirmation activée par défaut                                   |

Utilisez les outils tabulaires pour lire les tableaux complets des CSV et Excel
joints ; les outils de lecture documentaire sont destinés aux pièces jointes
textuelles.

En mode **Simple**, désactiver un pack conserve ce que l'autre utilise encore ;
désactiver les deux retire la capacité **Documents**. En mode **Avancé**, la
carte **Documents** commence par les interrupteurs **Pièces jointes** et
**Documents de l'équipe** : si vous désactivez les deux, la carte se
désactive. Les agents existants conservent leurs réglages tant que vous ne les
modifiez pas.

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
directement dans la demande d'approbation. Le wiki est un espace de règles et de notes rédigées par l'équipe, pas
un substitut au corpus documentaire.

**Un exemple** — une équipe consigne dans son wiki ses conventions de nommage ;
l'agent chargé de rédiger des comptes rendus les applique sans qu'on les lui
rappelle à chaque fois.

### Rechercher sur le Web

En mode **Simple**, sélectionnez **Rechercher sur le Web** pour permettre à
l'agent de rechercher des sources publiques et de lire des pages Web.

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
attendre du texte ou une image tirée d'un dossier de ressources.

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

**Comment la configurer** — déposez un template `.pptx` sur l'agent et
enregistrez. Le template est alors lu en arrière-plan : pendant ce temps,
l'agent affiche **En préparation — lecture du template PowerPoint en cours** et
n'est pas disponible ; il le redeviendra tout seul dans quelques minutes, quand
la lecture sera terminée, et vous pouvez fermer la
fenêtre en attendant. Ensuite, **Vérifier les slides** montre chaque
slide trouvée, avec son nom et son type : renommez une slide,
changez son type ou mettez-la de côté. Rien n'est obligatoire.
Le template et **Valider le plan avant de construire** s'affichent d'emblée ;
**Vérifier les slides**, le modèle de vision et la variété sont sous
**Paramètres avancés**. **Vérifier les slides** apparaît aussi sous le template
quand la lecture a mis des slides de côté.
Pour préparer un template que l'agent comprend bien, voir
[Préparer son template PowerPoint](/help/fr/guides/prepare-powerpoint-template).

**Sans template sur l'agent** — l'agent utilise celui choisi par
l'administrateur pour toute la plateforme (le formulaire affiche **Template
défini par l'administrateur** et le nom du fichier, voir
[Administration](/help/fr/features/administration#le-template-de-presentation-de-la-plateforme)) ;
à défaut, le template intégré. Déposer un template sur l'agent reprend
toujours la main.

**Bibliothèque d'images**. Si l'option est disponible, déposez un ZIP d'images
JPEG, PNG, SVG, WebP ou GIF dans les réglages de la fonctionnalité, puis
enregistrez. La carte indique les fichiers ignorés et leur motif après
préparation. Décrivez le picto ou l'image souhaitée dans votre demande de
présentation : si un modèle de vision est disponible, chaque image est décrite
à la préparation, l'agent la trouve donc par ce qu'elle montre, en français ou
en anglais. Sinon, il la trouve par son nom de fichier. Le ZIP de l'agent est
prioritaire. Un agent qui a son propre template sans ZIP n'a pas
de bibliothèque d'entreprise. Un agent qui hérite de son template peut
utiliser la bibliothèque de la plateforme. Le template et le ZIP partagent
une limite totale de 64 Mio.
Le template détermine combien d'images tiennent sur chaque slide. Une slide
composée seulement d'images et d'un titre facultatif peut se poursuivre sur
plusieurs slides si elle manque d'emplacements.

**Utiliser un modèle de vision** — le modèle de vision configuré dans
Knowledge Flow regarde chaque slide du template pour la nommer et comprendre
à quoi elle sert. Quand ce modèle est indisponible, l'interrupteur est
verrouillé et les slides sont nommées par des règles : cela fonctionne, mais
les noms sont moins précis.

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

**Les images** — l'agent prend les images dans un dossier des ressources de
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

**Modifier le dernier fichier** — demandez simplement le changement :
« ajoute une colonne Écart », « ajoute une ligne avec ces valeurs », « sépare
ce tableau en 2 onglets, avec le Nord dans le premier ». L'agent ne modifie
que ce que vous demandez, le reste du fichier ne change pas, et les formules
suivent les lignes et colonnes déplacées. Chaque modification produit une
nouvelle version (« Budget-v2.xlsx », « Budget-v3.xlsx ») ; la carte de la plus
récente porte la mention **Dernière version**, et les précédentes restent
téléchargeables. Cela fonctionne même longtemps après la création du fichier,
dans la même conversation. Pour changer la structure ou les styles d'une feuille
mise en forme, l'agent peut régénérer le classeur avec la présentation demandée.
Lorsqu'une fusion masquerait une valeur ou une formule pendant la génération
d'une feuille, le classeur garde les cellules concernées séparées.

**Ses limites** — l'agent écrit lui-même chaque valeur, le fichier reste donc
de taille modeste : au plus 10 feuilles, 5 000 lignes par feuille et 50 000
cellules en tout ; au-delà, l'agent vous le dit et propose de découper les
données. Les graphiques ne sont pas encore disponibles : ajoutez-les dans Excel
à partir des données. Pas de couleurs selon les valeurs, pas de macro. Seul le
dernier fichier créé dans la conversation peut être modifié ; l'agent ne
reprend pas un fichier que vous avez modifié vous-même dans Excel. Les modifications
qui ne peuvent pas conserver les références des formules sont refusées avec une
explication. Certaines
formules ne sont pas disponibles, comme les nombres aléatoires, les liens vers des
sites ou vers d'autres fichiers. Les classeurs et leurs aperçus sont
supprimés avec la conversation selon les règles de conservation de votre espace.

**L'aperçu** - Le bouton **Aperçu** ouvre une vue en lecture seule à côté de
la conversation. Il affiche les cellules fusionnées, les couleurs et les autres
styles du classeur, jusqu'à 2 000 lignes par feuille. Le bouton sous la grille
affiche jusqu'à 500 lignes supplémentaires à la fois. Faites glisser le
bord droit d'un en-tête de colonne ou le bord inférieur d'un numéro de ligne
pour le redimensionner. Double-cliquez sur le bord pour ajuster la dimension au
contenu de l'aperçu. Double-cliquez dans le coin supérieur gauche de la grille
pour ajuster toutes les colonnes et les lignes affichées sur la feuille.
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
