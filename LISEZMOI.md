# Ma Compta

> **Version en ligne** (GitHub Pages + base Supabase, sans PC allumé) : voir
> [GUIDE-EN-LIGNE.md](GUIDE-EN-LIGNE.md). Ce fichier-ci décrit la version qui tourne sur le PC.

Petite application web de suivi des recettes et des dépenses. Les données restent sur ce PC,
dans `data/compta.db`, et on peut les consulter depuis un autre appareil.

## Démarrer

1. Double-cliquer sur **`demarrer.bat`** (Node.js 22.13 ou plus récent doit être installé).
2. Le navigateur s'ouvre sur `http://localhost:8080`.
3. **Première fois** : choisir un mot de passe. Pour des raisons de sécurité, cette étape
   ne fonctionne que depuis ce PC.

Pour l'arrêter, fermer la fenêtre noire.

## Ce que l'application affiche

- **Indicateurs de l'année** : total des recettes, total des dépenses, résultat
  (recettes − dépenses, et quelle part des recettes a été épargnée), solde au 31/12
  (solde reporté des années précédentes + résultat).
- **Graphique** des recettes et dépenses mois par mois. Survoler un mois affiche le détail,
  cliquer dessus filtre la liste des opérations sur ce mois.
- **Bilan mois par mois** avec le solde cumulé.
- **Répartition par catégorie** des dépenses et des recettes.
- **Liste des opérations** avec recherche et filtres (type, mois, catégorie).
  - Cliquer sur une ligne pour la modifier ou la supprimer.
  - Le bouton « Copier » duplique une opération à la date du jour (pratique pour le loyer,
    les abonnements…).
  - Touche **N** : ajouter une opération.
- **Deux comptes : Banque et Caisse (le liquide)**. Chaque recette ou dépense est rattachée
  à l'un des deux. En choisissant « Espèces » comme moyen de paiement, la Caisse est
  sélectionnée automatiquement ; pour les autres moyens, c'est la Banque.
  - **Transfert** (3e choix en haut du formulaire) : pour noter un mouvement entre les
    deux comptes, comme un retrait au distributeur (Banque → Caisse) ou un dépôt d'espèces
    (Caisse → Banque). Un transfert n'est ni une recette ni une dépense : il ne change pas le
    résultat de l'année, seulement la répartition entre banque et caisse.
  - La partie « Comptes au 31/12 » montre le solde de la banque, celui de la caisse, et le total.
  - Le filtre « Banque / Caisse » de la liste affiche les mouvements d'un seul compte,
    transferts compris, avec la variation de ce compte.
- **Chèques** : pour une opération payée par chèque, une case « Encaissé » apparaît sur sa
  ligne. Un nouveau chèque est d'abord **en attente** (case vide). Cochez la case quand il
  est passé sur le compte. Deux soldes sont affichés :
  - **Solde réel** : sans les chèques encore en attente, donc ce qui est vraiment sur le compte ;
  - **Solde prévu** : avec tous les chèques, une fois qu'ils seront tous passés.

  Le filtre « Chèques non encaissés » de la liste montre ceux qui restent en attente.
- **Solde de départ** (menu ⋯ › « Solde de départ… », ou lien sous « Solde au 31/12 ») :
  si vous commencez à utiliser l'application en 2027, indiquez ce que vous aviez au
  1er janvier 2027 en banque et en caisse (par exemple le résultat de 2026). Ce montant sert de point
  de départ aux soldes de 2027 et des années suivantes, sans être compté comme une recette.
  Les opérations éventuellement saisies avant cette année ne comptent plus dans le solde.
- **Compte rendu AG** (bouton en haut) : un compte rendu financier prêt à imprimer pour
  l'assemblée générale. Il contient la synthèse, les recettes et dépenses par catégorie
  comparées à l'année précédente, la trésorerie avec le rapprochement bancaire, l'évolution
  mois par mois, les commentaires du trésorier et les signatures. Le détail des opérations
  peut être ajouté en annexe.
  - Le nom de l'association, les noms des signataires et les commentaires se saisissent
    directement sur la page, en cliquant dans les zones en pointillés. Ils sont enregistrés.
  - « Imprimer / PDF » permet d'imprimer, ou d'enregistrer en PDF en choisissant
    « Enregistrer au format PDF » comme imprimante.
  - Tant que l'exercice n'est pas clôturé, le document porte la mention « Document provisoire ».
- **Export Excel / CSV** (menu ⋯) : le fichier s'ouvre directement dans Excel et contient,
  à la suite :
  1. une **synthèse par exercice** : recettes, dépenses, résultat, soldes banque, caisse et
     total au 1/01 et au 31/12, chèques non encaissés au 31/12, et solde attendu sur le
     relevé bancaire ;
  2. les **recettes et dépenses par catégorie**, avec une colonne par année ;
  3. le **détail mois par mois** avec les soldes de fin de mois (export d'une année seulement) ;
  4. la **liste des opérations**, avec des colonnes Recette, Dépense et Transfert séparées,
     et le solde de la banque, de la caisse et du total après chaque ligne.
- **Numéro de pièce** (colonne N°) : chaque opération a un numéro unique. Reportez-le sur le
  justificatif (facture, ticket, relevé…) pour retrouver la pièce de chaque ligne.
- **Clôture de l'exercice** (menu ⋯) : à faire une fois les comptes approuvés par l'AG.
  Les opérations de l'année, et des années précédentes, ne peuvent alors plus être ajoutées,
  modifiées ou supprimées. Seul l'encaissement des chèques reste possible, puisqu'un chèque
  de décembre peut passer en banque en janvier. On peut rouvrir l'exercice pour corriger
  une erreur.
- **Date d'encaissement des chèques** : quand on coche « Encaissé », la date du jour est
  enregistrée. On peut la modifier dans la fiche de l'opération. Elle permet au compte rendu
  de lister les chèques qui n'étaient pas encore passés au 31/12.
- Menu **⋯** : export Excel/CSV, téléchargement d'une sauvegarde, changement du mot de passe,
  déconnexion.

## Accès à distance

**Sur le même réseau (Wi-Fi de la maison)** : au démarrage, la fenêtre affiche une adresse du
type `http://192.168.1.20:8080`. Ouvrez-la depuis le téléphone ou un autre PC. Au premier
lancement, Windows demande s'il faut autoriser Node.js sur le réseau : répondez oui pour les
réseaux **privés**.

**Depuis l'extérieur (travail, 4G…)** : la solution recommandée est **Tailscale**
(gratuit, https://tailscale.com) :
1. Installer Tailscale sur ce PC et sur le téléphone ou l'ordinateur distant, avec le même compte.
2. Sur l'appareil distant, ouvrir `http://<nom-du-pc>:8080`. Le nom du PC est indiqué dans
   l'application Tailscale.

Ainsi, rien n'est exposé sur Internet : seuls vos appareils peuvent joindre l'application.
Il n'est **pas recommandé** d'ouvrir le port 8080 sur la box : le site ne serait pas chiffré (HTTP).

Pour que le PC reste joignable, il doit être allumé, ne pas passer en veille, et l'application
doit tourner. Pour la lancer au démarrage de Windows : touches `Win + R`, taper `shell:startup`,
puis placer dans ce dossier un raccourci vers `demarrer.bat`.

## Sauvegardes

Toutes les données tiennent dans un seul fichier : `data/compta.db`. Pensez à faire
régulièrement « Télécharger une sauvegarde » depuis le menu, ou à copier ce dossier sur une
clé USB ou un cloud.

**Restaurer une sauvegarde** : menu ⋯ › « Restaurer une sauvegarde… », puis choisir le fichier
`.db`. Cela marche aussi à distance.
- Le fichier est vérifié avant de remplacer quoi que ce soit. Un mauvais fichier ou un fichier
  abîmé est refusé, et les données ne sont pas touchées.
- Les données remplacées sont d'abord copiées sur le PC, dans
  `data/avant-restauration-<date>.db`. On peut donc revenir en arrière en restaurant ce fichier.
- Le mot de passe reste celui utilisé au moment de la restauration.
- Une sauvegarde faite avec une ancienne version de l'application est mise à jour automatiquement.

## Réglementation : ce qu'il faut savoir (association loi 1901)

Ces repères sont indicatifs et ne remplacent pas l'avis d'un expert-comptable. Vérifiez aussi
ce que prévoient vos **statuts**.

- **Comptabilité de trésorerie** (recettes et dépenses) : c'est ce que fait cette application.
  Elle convient aux petites associations qu'aucun texte n'oblige à tenir une comptabilité
  particulière.
- **Plus de 153 000 € de subventions publiques ou de dons** ouvrant droit à réduction d'impôt
  par an, ou activité économique importante : l'association doit établir des comptes annuels
  selon le plan comptable des associations (bilan, compte de résultat, annexe, comptabilité
  d'engagement). Elle doit aussi nommer un commissaire aux comptes et publier ses comptes.
  **Cette application ne suffit plus** dans ce cas : il faut un logiciel comptable complet ou
  un expert-comptable.
- **Subventions, même modestes** : le financeur peut demander un compte rendu financier de
  l'action subventionnée (souvent sur le formulaire Cerfa n° 15059). Les catégories de
  l'application aident à isoler les dépenses concernées.
- **Approbation des comptes** : les comptes sont présentés chaque année à l'assemblée
  générale, en général dans les 6 mois après la fin de l'exercice. Le compte rendu de
  l'application sert à cela. Après le vote, clôturez l'exercice.
- **Conservation** : gardez les justificatifs (factures, relevés, talons de chèques) et les
  comptes **10 ans**. Les sauvegardes et exports de l'application ne remplacent pas les pièces
  elles-mêmes.
- **Données personnelles (RGPD)** : si vous notez des noms d'adhérents dans les libellés,
  ces données restent sur le PC, protégées par le mot de passe. Ne les gardez pas plus que
  nécessaire.

## Mot de passe oublié

Arrêter l'application, ouvrir un terminal dans ce dossier et lancer :

    node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/compta.db').exec(\"DELETE FROM settings WHERE key='password'; DELETE FROM sessions\")"

Au prochain démarrage, l'application redemande de choisir un mot de passe (depuis ce PC).
Les opérations sont conservées.

## Changer le port

Avant `node server.js`, définir la variable `PORT` (par exemple `set PORT=9000` dans `demarrer.bat`).
