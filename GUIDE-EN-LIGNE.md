# Mettre Ma Compta en ligne (GitHub Pages + Supabase)

La version en ligne se trouve dans le dossier **`docs/`**. Une fois installée :

- le site est accessible partout, à l'adresse **https://tsmalbeen.github.io/Compta/** ;
- les données sont rangées dans une **petite base de données Supabase** (gratuite, sans carte bancaire) ;
- chaque personne se connecte avec **son email et son mot de passe** ;
- le trésorier (rôle **éditeur**) saisit les opérations, et les autres membres du bureau
  (rôle **lecteur**) consultent les comptes sans rien pouvoir modifier ;
- le site lui-même ne contient aucune donnée.

Comptez environ 15 minutes. Tout ne se fait qu'une fois.

---

## Étape 1 : activer le site sur GitHub

Le code est sur **https://github.com/tsmalbeen/Compta**. Le dossier `data/`, qui contient les comptes
de la version PC, est exclu et n'est jamais envoyé.

1. Ouvrez https://github.com/tsmalbeen/Compta › **Settings**. Tout en bas de la page *General*,
   vérifiez que le dépôt est **Public**. C'est obligatoire pour GitHub Pages sur un compte gratuit,
   et sans risque, car le dépôt ne contient **aucune donnée**.
2. **Settings** › **Pages** :
   - *Source* : **Deploy from a branch** ;
   - *Branch* : **main**, dossier **/docs** (pas « root ») ;
   - **Save**.
3. Après une ou deux minutes, le site s'ouvre à l'adresse **https://tsmalbeen.github.io/Compta/**.
   Pour l'essayer sans base de données : https://tsmalbeen.github.io/Compta/?demo

---

## Étape 2 : préparer la base Supabase

Le projet Supabase est déjà créé (adresse `https://humscwckogjrzfncmgbq.supabase.co`).
Le **mot de passe de la base** choisi à la création ne sert pas à l'application : vous n'en aurez
pas besoin.

### 2a. Copier la clé publique
1. Dans Supabase, cliquez sur le bouton vert **Connect** en haut de la page (ou menu de gauche
   ⚙️ **Project Settings** › **API Keys**).
2. Copiez la **Publishable key**, qui commence par `sb_publishable_`. Si vous ne voyez que des
   « Legacy API keys », prenez la clé **anon public**, qui commence par `eyJ`.
   **Ne prenez jamais** la clé *secret* ni *service_role* : celles-là ne doivent jamais être publiées.
3. Mettez-la dans le fichier **docs/config.js**, à la place de `A_REMPLIR` (en gardant les
   guillemets). Sur GitHub : ouvrez `docs/config.js`, cliquez sur le crayon ✏️, modifiez, puis
   **Commit changes**. Vous pouvez aussi me la donner et je m'en occupe.

### 2b. Créer votre compte (trésorier)
1. Menu de gauche › **Authentication** › **Users** › **Add user** › **Create new user**.
2. Votre email et un mot de passe, cochez **Auto Confirm User**, puis **Create user**.

### 2c. Créer les tables
1. Menu de gauche › **SQL Editor** › **New query**.
2. Copiez tout le contenu du fichier [supabase/installation.sql](supabase/installation.sql) et
   collez-le dans l'éditeur.
3. **Tout en bas**, remplacez `VOTRE_EMAIL@exemple.fr` par l'email utilisé en 2b.
4. Cliquez sur **Run**. Le message « Success. No rows returned » indique que tout s'est bien passé.

### 2d. Réglages de connexion
1. **Authentication** › **URL Configuration** › *Site URL* : `https://tsmalbeen.github.io/Compta/`,
   puis **Save**. C'est là que mènent les liens des emails (invitation, mot de passe oublié).
2. **Authentication** › **Sign In / Providers** (ou *Settings*) : désactivez
   **Allow new users to sign up**, puis **Save**. Ainsi, seules les personnes que vous ajoutez
   peuvent avoir un compte.

---

## Étape 3 : première utilisation (trésorier)

1. Ouvrez https://tsmalbeen.github.io/Compta/ et connectez-vous avec l'email et le mot de passe
   de l'étape 2b.
2. **Pour reprendre les données de la version PC** :
   - dans la version PC (`http://localhost:8080`), menu ⋯ › **Exporter pour la version en ligne** ;
   - dans la version en ligne, menu ⋯ › **Restaurer / importer des données…**, puis choisissez
     le fichier téléchargé.

   Tout est repris : opérations, soldes de départ, clôtures, textes du compte rendu.

---

## Étape 4 : donner accès au président ou aux membres du bureau

1. Supabase › **Authentication** › **Users** › **Add user** › **Send invitation**, avec son email.
   Elle reçoit un email : le lien ouvre le site, où elle choisit son mot de passe.
2. Supabase › **SQL Editor** › **New query**, puis **Run** :
   ```sql
   insert into public.membres (email, role) values ('son-email@exemple.fr', 'lecteur');
   ```
   Mettez `'editeur'` à la place de `'lecteur'` pour quelqu'un qui doit aussi saisir
   (suppléant du trésorier).

Pour retirer un accès : `delete from public.membres where email = 'son-email@exemple.fr';`

---

## Bon à savoir

- **Mise en pause** : avec l'offre gratuite, Supabase met la base en pause après une semaine
  sans activité. Un petit robot GitHub (onglet **Actions** du dépôt, « Réveil de la base Supabase »)
  l'interroge tous les 3 jours pour l'éviter. Si la base est quand même en pause, Supabase
  prévient par email : ouvrez le projet sur supabase.com et cliquez sur **Restore project**.
  Les données ne sont pas perdues.
- **Sauvegardes** : l'offre gratuite de Supabase ne garde pas d'historique. Faites régulièrement
  menu ⋯ › **Télécharger une sauvegarde** (par exemple après chaque saisie importante, et à chaque
  clôture d'exercice).
- **Mot de passe oublié** : lien sous le bouton « Se connecter ». Pour changer de mot de passe :
  menu ⋯ › **Changer mon mot de passe**.
- **Deux saisies en même temps** : si les données ont été modifiées ailleurs entre-temps,
  l'application n'écrase rien. Elle recharge les données et demande de refaire la dernière saisie.
- **Mettre à jour le site** : il suffit d'envoyer les modifications sur le dépôt GitHub. Le site
  se met à jour en une ou deux minutes, sans toucher aux données.
- **La version PC** (`demarrer.bat`) continue de fonctionner de son côté, mais les deux versions
  ne sont pas synchronisées. Une fois passé en ligne, n'utilisez plus que la version en ligne.
