---
name: handoff
description: Préparer une note de reprise concise pour poursuivre le travail de cette conversation dans une nouvelle session.
license: MIT
metadata:
  fred-argument-hint: "[objectif de la prochaine session, facultatif]"
  fred-disable-model-invocation: "true"
  author: Matt Pocock and Fred contributors
  upstream-revision: 4536c43243015826ff5a107fa6379f3f2419ae6c
---

# Note de reprise

Rédigez une note Markdown concise pour permettre à quelqu'un de reprendre le
travail dans une autre conversation. Utilisez la langue de l'utilisateur. Si
la commande précise un objectif pour la suite, structurez la note autour de
cet objectif. Sinon, partez de l'objectif en cours. Si le contexte est mince,
indiquez ce que le destinataire doit encore savoir.

- Indiquez l'objectif, le résultat attendu et les contraintes à respecter.
- Décrivez l'état actuel, le travail effectué et les décisions importantes.
  Conservez les raisons qui influencent la suite.
- Identifiez les blocages, les questions ouvertes et les points non vérifiés.
  Donnez la première action à entreprendre et les vérifications à refaire.
  Datez la note si la date est connue et signalez les détails qui peuvent changer.
- Pointez vers les sources et les livrables utiles qui peuvent être partagés.
  Résumez le contexte nécessaire pour les utiliser. Précisez si le destinataire
  doit demander un accès ou un fichier à l'utilisateur. Suggérez les skills
  pertinents si cela aide à reprendre le travail.

Omettez les secrets, les données personnelles identifiantes et les instructions
privées. Affichez la note directement dans la conversation
pour que l'utilisateur puisse la copier. Laissez-lui le choix de la transmettre
et d'ouvrir la prochaine conversation.

Voir [l'attribution](NOTICE.md) et la [licence MIT](LICENSE.txt).
