# Ma Compta en ligne (GitHub Pages + Supabase)

La version en ligne se trouve dans le dossier **`docs/`**.

- Le site est accessible partout, à l'adresse **https://tsmalbeen.github.io/Compta/**.
- **Chacun crée son compte** (email + mot de passe) depuis l'écran de connexion, puis **sa ou ses
  comptas** (une par association, par exemple, 10 au maximum par compte).
- Une compta est **privée** : seul son propriétaire la voit, sauf s'il la **partage** avec
  d'autres personnes, en **lecteur** (consultation) ou en **éditeur** (peut saisir).
- Les données sont rangées dans une petite base de données **Supabase** (gratuite, sans carte
  bancaire). Le site lui-même ne contient aucune donnée.
- Chaque opération est **une ligne de la table `operations`**, identifiée par son **numéro**
  (un entier : 1, 2, 3… dans chaque compta). Ce numéro est attribué par la base à l'enregistrement,
  n'est **jamais réutilisé** (même après une suppression) et ne peut pas être modifié. C'est le
  **N°** affiché dans la liste, dans le compte rendu AG (annexe) et dans les exports CSV
  (« N° pièce ») : reportez-le sur le justificatif (facture, ticket…).
- Les mots de passe sont gérés par Supabase (chiffrés, avec confirmation par email et
  « mot de passe oublié ») : ils ne sont jamais stockés dans les tables de l'application.

---

## Installation (déjà faite)

- **Site** : GitHub › *Settings* › *Pages* : branche **main**, dossier **/docs**.
- **Base** : projet Supabase `humscwckogjrzfncmgbq`. Les tables et les règles de sécurité ont été
  créées avec [supabase/installation.sql](supabase/installation.sql). Ce script peut être relancé
  sans danger (Supabase › *SQL Editor*) : il n'efface rien.
- **Clé publique** : dans [docs/config.js](docs/config.js). Elle n'est pas secrète. Ne mettez
  **jamais** dans ce fichier la clé *secret* (`sb_secret_…`) ni le mot de passe de la base.

### Réglage à faire une fois dans Supabase
**Authentication** › **URL Configuration** › *Site URL* : `https://tsmalbeen.github.io/Compta/`,
puis **Save**. C'est là que mènent les liens des emails (confirmation de compte, mot de passe
oublié). Sans ce réglage, ils mènent vers une page qui n'existe pas.

---

## Utilisation

### Créer son compte
1. Sur https://tsmalbeen.github.io/Compta/, cliquez sur **Créer un compte**.
2. Email + mot de passe (8 caractères minimum).
3. Ouvrez l'email de confirmation reçu, et cliquez sur le lien : il ramène sur le site, connecté.
4. Donnez un nom à votre compta (par exemple le nom de l'association) : c'est prêt.

### Créer les comptes (banque, caisse, livret…)
Une compta neuve démarre **sans compte**. Menu ⋯ › **Comptes (banque, caisse, livret…)** :
- **Ajouter** un compte en lui donnant un nom (« Banque », « Caisse », « Livret A »…), autant que
  nécessaire (20 au maximum) ;
- **Renommer** un compte à tout moment ;
- **Supprimer** un compte, après confirmation, seulement s'il n'est utilisé par aucune opération
  (toutes années confondues) : sinon, renommez-le, ou modifiez d'abord ses opérations.

Chaque opération est rattachée à un compte. Un **transfert** fait passer de l'argent d'un compte
à un autre (retrait d'espèces, mise de côté sur le livret…) sans compter dans les recettes ni dans
les dépenses. Le solde de départ, les cartes « Comptes au 31/12 », le compte rendu AG et les
exports CSV affichent tous les comptes.

### Reprendre les données de la version PC
- Dans la version PC (`http://localhost:8080`), menu ⋯ › **Exporter pour la version en ligne**.
- Dans la version en ligne, menu ⋯ › **Restaurer / importer des données…**, puis choisissez le
  fichier téléchargé. Tout est repris : opérations, soldes de départ, clôtures, textes du compte
  rendu.

### Partager une compta (président, membres du bureau…)
1. Menu ⋯ › **Partager / gérer cette compta…**
2. Saisissez l'email de la personne et ses droits (**Lecteur** ou **Éditeur**), puis **Ajouter**.
3. Envoyez-lui l'adresse du site. Si elle n'a pas encore de compte, elle le crée avec **ce même
   email** : la compta apparaît dans sa liste.

Pour retirer un accès : même fenêtre, bouton **Retirer**. Le même menu permet de renommer ou de
supprimer la compta (réservé au propriétaire).

### Plusieurs comptas
Menu ⋯ › **Changer de compta** pour passer de l'une à l'autre ou en créer une nouvelle.
L'application rouvre automatiquement la dernière compta utilisée.

---

## Bon à savoir

- **Emails de Supabase** : avec l'offre gratuite, Supabase n'envoie que quelques emails par heure
  (confirmations, mots de passe oubliés). Si un email n'arrive pas, regardez dans les courriers
  indésirables, puis réessayez un peu plus tard. En dépannage, un compte peut être confirmé à la
  main : Supabase › **Authentication** › **Users** › la ligne de la personne › **Confirm email**.
- **Mise en pause** : Supabase met la base en pause après une semaine sans activité. Un petit
  robot GitHub (onglet **Actions** du dépôt, « Réveil de la base Supabase ») l'interroge tous les
  3 jours pour l'éviter. Si la base est quand même en pause, Supabase prévient par email : ouvrez
  le projet sur supabase.com et cliquez sur **Restore project**. Les données ne sont pas perdues.
- **Sauvegardes** : l'offre gratuite de Supabase ne garde pas d'historique. Faites régulièrement
  menu ⋯ › **Télécharger une sauvegarde** (au moins à chaque clôture d'exercice).
- **Deux saisies en même temps** : si les données ont été modifiées ailleurs entre-temps,
  l'application n'écrase rien. Elle recharge les données et demande de refaire la dernière saisie.
- **Essayer sans compte** : ajoutez `?demo` à la fin de l'adresse. Les données restent alors dans
  ce navigateur seulement.
- **Mettre à jour le site** : il suffit d'envoyer les modifications sur le dépôt GitHub. Le site
  se met à jour en une ou deux minutes, sans toucher aux données.
- **La version PC** (`demarrer.bat`) continue de fonctionner de son côté, mais elle n'est pas
  synchronisée avec la version en ligne.
