# Mettre Ma Compta en ligne (GitHub Pages + Google Drive)

La version en ligne se trouve dans le dossier **`docs/`**. Une fois installée :

- le site est accessible partout, à une adresse du type `https://votre-pseudo.github.io/compta/` ;
- les données sont dans **un fichier de votre Google Drive** (« Ma Compta - données.json ») ;
- on se connecte avec son **compte Google** ;
- le trésorier, qui a le droit de modifier le fichier, saisit les opérations. Les personnes
  avec qui le fichier est partagé en **lecture** consultent les comptes, sans pouvoir rien modifier ;
- le site lui-même ne contient aucune donnée : sans le fichier Drive, il est vide.

Comptez environ 30 minutes. Les étapes 1 à 3 ne se font qu'une fois.

---

## Étape 1 : publier le site sur GitHub

Le code est déjà envoyé sur le dépôt **https://github.com/tsmalbeen/Compta** : le dossier
`data/`, qui contient les comptes de l'association, est exclu et n'est jamais envoyé.

1. Ouvrez https://github.com/tsmalbeen/Compta › **Settings**. Tout en bas de la page
   *General*, vérifiez que le dépôt est **Public**. C'est obligatoire pour GitHub Pages sur un
   compte gratuit, et sans risque, car le dépôt ne contient **aucune donnée**.
2. **Settings** › **Pages** :
   - *Source* : **Deploy from a branch** ;
   - *Branch* : **main**, dossier **/docs** ;
   - **Save**.
3. Après une ou deux minutes, le site est accessible à l'adresse
   **https://tsmalbeen.github.io/Compta/**.
   Si vous l'ouvrez maintenant, un message indique que l'application n'est pas encore reliée à
   Google : c'est normal. Vous pouvez déjà l'essayer avec
   https://tsmalbeen.github.io/Compta/?demo.

Dans la suite du guide, `votre-pseudo` correspond à **tsmalbeen**.

---

## Étape 2 : autoriser le site à utiliser Google Drive

Faites-le avec le compte Google du trésorier, ou celui de l'association.

1. Ouvrez https://console.cloud.google.com et acceptez les conditions si c'est demandé.
2. **Créez un projet** : en haut à gauche, le sélecteur de projet › **Nouveau projet** ›
   nom `Ma Compta` › **Créer**. Vérifiez ensuite qu'il est bien sélectionné en haut.
3. **Activez les deux services** : menu ☰ › **API et services** › **Bibliothèque**.
   Cherchez puis cliquez sur **Activer** pour :
   - **Google Drive API**
   - **Google Picker API**
4. **Écran de connexion** : menu ☰ › **API et services** › **Écran de consentement OAuth**,
   ou « Google Auth Platform », puis **Commencer** :
   - *Nom de l'application* : `Ma Compta`, *e-mail d'assistance* : le vôtre ;
   - *Cible* (audience) : **Externe** ;
   - *Coordonnées* : votre e-mail, puis acceptez et **Créer**.
   - Dans **Audience**, cliquez sur **Publier l'application** (« En production »).
     L'application n'accède qu'aux fichiers qu'on ouvre avec elle : Google ne demande pas de
     vérification pour ce type d'accès.
     *Si Google refuse la publication* : laissez « En test » et ajoutez dans **Utilisateurs
     test** l'adresse Gmail de chaque personne qui utilisera l'application.
5. **Identifiant de connexion** : **Clients** (ou *Identifiants* › **Créer des identifiants** ›
   **ID client OAuth**) :
   - *Type d'application* : **Application Web** ;
   - *Origines JavaScript autorisées* › **Ajouter un URI** : `https://votre-pseudo.github.io`
     (sans `/compta` à la fin) ;
   - **Créer**, puis copiez l'**ID client**, qui se termine par `.apps.googleusercontent.com`.
6. **Clé pour le sélecteur de fichiers** : **API et services** › **Identifiants** ›
   **Créer des identifiants** › **Clé API**, puis **Modifier la clé** :
   - *Restrictions relatives aux applications* : **Sites Web** ›
     ajoutez `https://votre-pseudo.github.io/*` ;
   - *Restrictions relatives aux API* : **Restreindre la clé** › cochez **Google Picker API** ;
   - **Enregistrer**, puis copiez la clé, qui commence par `AIza`.
7. **Numéro du projet** : menu ☰ › **IAM et administration** › **Paramètres**, puis copiez le
   **Numéro du projet** (uniquement des chiffres).

---

## Étape 3 : renseigner ces trois valeurs dans le site

1. Sur GitHub, dans le dépôt `Compta`, ouvrez le dossier **docs**, cliquez sur le fichier
   **config.js**, puis sur le crayon ✏️. Vous pouvez aussi me donner les trois valeurs : je
   les mettrai dans le fichier et l'enverrai sur GitHub.
2. Remplacez les trois `A_REMPLIR` par l'**ID client**, la **clé API** et le **numéro du projet**,
   en gardant les guillemets :
   ```js
   clientId: '123456789-abc.apps.googleusercontent.com',
   apiKey: 'AIzaSy...',
   appId: '123456789012',
   ```
3. Cliquez sur **Commit changes**, puis attendez une minute.

Ces valeurs ne sont pas des mots de passe : elles identifient l'application et ne donnent accès
à aucune donnée. Elles peuvent donc être publiques.

---

## Étape 4 : première utilisation (trésorier)

1. Ouvrez `https://votre-pseudo.github.io/compta/` › **Se connecter avec Google**.
   Autorisez les fenêtres pop-up si le navigateur les bloque.
2. Cliquez sur **Créer un nouveau fichier (trésorier)**. Le fichier « Ma Compta - données.json »
   est créé dans votre Google Drive.
3. **Pour reprendre les données de la version PC** :
   - dans la version PC (`http://localhost:8080`), menu ⋯ ›
     **Exporter pour la version en ligne (Google Drive)** ;
   - dans la version en ligne, menu ⋯ › **Restaurer / importer des données…**, puis choisissez
     le fichier téléchargé.

   Tout est repris : opérations, soldes de départ, clôtures, textes du compte rendu.

---

## Étape 5 : donner accès au président ou aux membres du bureau

1. Dans **Google Drive**, faites un clic droit sur **« Ma Compta - données.json »** ›
   **Partager**.
2. Ajoutez l'adresse Gmail de la personne, avec le rôle :
   - **Lecteur** : consultation seulement. L'application se met d'elle-même en lecture seule ;
   - **Éditeur** : peut aussi saisir. À réserver au trésorier ou à son suppléant.
3. Envoyez-lui l'adresse du site. À sa première visite, elle se connecte avec Google, clique sur
   **Ouvrir le fichier de l'association** et choisit le fichier dans la liste (onglet des
   fichiers partagés avec elle). Ensuite, l'application s'en souvient.

Pour retirer un accès, il suffit de modifier le partage dans Google Drive.

---

## Bon à savoir

- **Sauvegardes** : Google Drive garde les versions précédentes du fichier (clic droit ›
  *Informations sur le fichier* › *Gérer les versions*). Faites aussi de temps en temps
  menu ⋯ › **Télécharger une sauvegarde**.
- **Session expirée** : la connexion Google dure environ une heure. Ensuite, un bandeau
  « Se reconnecter » apparaît. Cliquez dessus : rien de ce qui est affiché n'est perdu.
- **Deux saisies en même temps** : si le fichier a été modifié ailleurs entre-temps,
  l'application ne l'écrase pas. Elle recharge les données et demande de refaire la dernière
  saisie.
- **Essayer sans Google** : ajoutez `?demo` à la fin de l'adresse
  (`…/compta/?demo`). Les données restent alors dans ce navigateur seulement.
- **Mettre à jour le site** : il suffit d'envoyer les modifications sur le dépôt GitHub
  (`git push`). Le site se met à jour en une ou deux minutes. Les données ne sont pas
  touchées, puisqu'elles sont sur le Drive.
- **La version PC** (`demarrer.bat`) continue de fonctionner de son côté, mais les deux versions
  ne sont pas synchronisées. Une fois passé en ligne, n'utilisez plus que la version en ligne.
