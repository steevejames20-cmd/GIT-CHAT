# Chat GIT

Application de chat en temps reel : groupes, conversations privees, invitations par pseudo, tags, messages non lus. Elle fonctionne en ligne (hebergee) ou sur un reseau local sans internet.

## Fonctions

- Groupes avec un createur, des administrateurs et des membres
- Code d'invitation visible uniquement du createur et des administrateurs, qui seuls peuvent aussi inviter par pseudo
- Liste des membres visible de tous les membres du groupe
- Moderation : retirer un membre, l'empecher d'ecrire, nommer ou revoquer un administrateur, transferer la propriete
- Messages conserves apres un depart, un retrait ou une suppression de compte, avec la mention "ancien membre" ou "Compte supprime"
- Conversations privees entre deux membres, creees apres acceptation d'une invitation
- Recherche d'un pseudo existant (3 caracteres minimum)
- Pastilles numerotees de messages non lus, avec une pastille "@" quand vous etes mentionne
- Tag d'un membre (@pseudo, avec suggestions) et reponse a un message precis
- Suppression de ses propres messages et de son compte
- Theme clair et sombre, interface adaptee au telephone
- Mode hors connexion : un ordinateur heberge, les autres appareils du meme reseau se connectent

## Prerequis (Windows)

- Node.js version LTS (22 ou plus recent recommande) : https://nodejs.org
- Git : https://git-scm.com

Verification dans PowerShell :

    node -v
    npm -v
    git --version

## Installation

    npm install

Le fichier `.env` est cree automatiquement, avec un secret de session aleatoire, au premier `npm start` (ou avec `npm run setup`). Un secret deja present n'est jamais modifie. Pour en generer un a la main :

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

Le fichier `package-lock.json` est cree par `npm install` : le conserver et le versionner.

Le champ `allowScripts` est deja present dans `package.json` pour `bcrypt` et `better-sqlite3`. Si malgre cela npm signale des scripts bloques pour ces deux paquets, ou avec une version recente de npm, voici la procedure manuelle. Avec npm 12 et les versions recentes, les scripts d'installation des dependances sont bloques par defaut et `npm install` se termine par un avertissement "install scripts blocked". `bcrypt` et `better-sqlite3` ont besoin de ces scripts pour preparer leur module natif : sans eux, le serveur ne demarre pas. Les autoriser une seule fois :

    npm install-scripts ls
    npm install-scripts approve bcrypt better-sqlite3
    npm rebuild bcrypt better-sqlite3
    node -e "require('bcrypt'); require('better-sqlite3'); console.log('modules natifs OK')"

La commande `approve` ecrit un champ `allowScripts` dans `package.json` : il doit etre envoye sur GitHub avec le reste, sinon l'installation sur Railway echouerait de la meme facon. `electron-winstaller` ne se valide que pour creer l'installateur Windows (`npm run dist`) : `npm install-scripts approve electron-winstaller`.

Si la reconstruction echoue avec une erreur mentionnant Visual Studio ou gyp, aucun module precompile n'existe pour votre version de Node : installer la version LTS de Node (22 ou 24) puis relancer `npm install`.

## Lancement

    npm start

Puis ouvrir http://localhost:3000

Verification de la syntaxe : `npm run check`

## Remplacer le projet par une nouvelle version

L'archive ne contient volontairement ni `node_modules`, ni `.env`, ni `data`, ni `package-lock.json`, ni `.git` : ce sont les elements propres a votre installation.

Methode simple (recommandee) : decompresser l'archive dans le dossier qui CONTIENT le dossier du projet (par exemple `chat-git-hors-ligne`, pas `chat-git`) et accepter "Remplacer les fichiers". Le code est mis a jour, et `node_modules`, `.env`, la base `data\chat.db`, `package-lock.json` et `.git` restent intacts. Ensuite, `npm start` ou `lancer-hote.bat`. `npm install` n'est necessaire que si une mise a jour le precise.

Si l'ancien dossier est supprime puis remplace entierement, recuperer d'abord ces elements de l'ancien dossier et les replacer dans le nouveau :

    .env                  vos reglages (sinon un nouveau est cree, avec un nouveau secret : les sessions ouvertes sont alors fermees)
    data\chat.db          la base de developpement (comptes et messages de npm start)
    package-lock.json     les versions exactes installees
    node_modules          a copier aussi, ou a refaire avec npm install (internet necessaire, quelques minutes)

Les donnees de l'hote (`lancer-hote.bat`, `npm run host`) sont rangees hors du projet, dans `%USERPROFILE%\.chat-git-host` : remplacer le dossier du projet ne les touche pas.

## Utilisation

Conversation privee :

1. Taper au moins 3 caracteres d'un pseudo dans "Rechercher un membre"
2. Cliquer sur l'icone de message : une invitation est envoyee
3. L'autre membre ouvre la cloche des invitations et accepte : la conversation apparait chez les deux
4. Si les deux membres s'invitent mutuellement, la conversation est creee immediatement

Message prive a un membre de votre groupe, sans recherche : "Membres" dans l'en-tete du groupe, puis "Message prive" sur la ligne du membre. Une invitation lui est envoyee et la conversation s'ouvre des qu'il l'accepte. Cela fonctionne hors connexion comme en ligne, car la liste des membres vient du serveur du groupe.

Inviter un membre dans un groupe (createur et administrateurs) : ouvrir le groupe, cliquer sur "Inviter", rechercher le pseudo puis cliquer sur l'icone d'invitation. Les autres membres peuvent rejoindre un groupe seulement si un administrateur leur donne le code.

Roles dans un groupe :

    Createur          tout faire ; nommer ou revoquer les administrateurs ; retirer ou empecher d'ecrire n'importe quel autre membre ; transferer la propriete
    Administrateur    voir le code ; inviter par pseudo ; retirer un membre ordinaire ou l'empecher d'ecrire (pas un administrateur, pas le createur)
    Membre            ecrire, lire, voir la liste des membres

Cliquer sur "Membres" dans l'en-tete d'un groupe ouvre la liste avec les actions autorisees pour votre role. Un membre empeche d'ecrire peut toujours lire. Un membre retire peut revenir s'il obtient le code.

Quitter un groupe : le createur doit d'abord transferer la propriete a un autre membre (Membres, "Transferer la propriete"). Sans autre membre, il peut quitter : le groupe est alors supprime. Les messages d'un membre qui part ou qui est retire restent visibles, marques "ancien membre".

Tags : taper `@` dans le champ de message, choisir un membre dans la liste (fleches, Entree ou clic). Pour repondre a un message precis, survoler le message (ou le toucher sur telephone) puis cliquer sur la fleche de reponse. Cliquer sur la citation d'une reponse ramene au message d'origine.

Messages non lus : le nombre apparait sur chaque conversation et dans le titre de l'onglet. Il est conserve entre deux connexions et passe a zero quand la conversation est lue.

Suppression : l'icone de corbeille supprime un de vos messages pour tout le monde. "Mon compte" permet de se deconnecter ou de supprimer definitivement son compte (mot de passe demande). La suppression du compte est refusee tant que vous etes createur d'un groupe qui compte d'autres membres : transferez d'abord la propriete. Vos messages de groupe restent visibles sous la mention "Compte supprime" ; vos conversations privees et vos invitations sont effacees.

## Fonctionnalités : hors connexion et en ligne

Deux modes d'utilisation, avec le meme programme :

- Hors connexion : un ordinateur heberge le serveur, les appareils du meme reseau local (Wi-Fi, point d'acces d'un telephone, switch) s'y connectent. Aucun acces internet n'est necessaire pour s'en servir.
- En ligne : le serveur est heberge sur Railway, accessible par un lien depuis n'importe quel reseau, mais chaque utilisateur doit avoir internet.

Les comptes, groupes et messages de chaque mode sont separes : rien n'est partage entre un serveur local et le serveur en ligne.

Disponible dans les deux modes :

| Fonctionnalite | Hors connexion | En ligne |
|---|---|---|
| Inscription, connexion, suppression de compte | Oui | Oui |
| Groupes, code d'invitation, createur et administrateurs | Oui | Oui |
| Retirer un membre, l'empecher d'ecrire, nommer ou revoquer un administrateur | Oui | Oui |
| Liste des membres, messages marques "ancien membre" ou "Compte supprime" | Oui | Oui |
| Messages prives, invitations par pseudo, recherche de pseudo | Oui, parmi les comptes de ce serveur | Oui, parmi les comptes de ce serveur |
| Messages en temps reel, saisie en cours, tags, reponses, suppression de ses messages | Oui | Oui |
| Pastilles de messages non lus | Oui | Oui |
| Theme clair et sombre, interface telephone | Oui | Oui |

Ce qui depend du mode :

| Point | Hors connexion | En ligne |
|---|---|---|
| Internet necessaire pour les utilisateurs | Non | Oui |
| Ordinateur hote allume et sur le meme reseau | Obligatoire | Non |
| Acces depuis l'exterieur du reseau local | Non | Oui |
| Adresse d'acces | Adresse IP, nom.local, QR code, detection automatique (application Windows) | Lien Railway (https://nom.up.railway.app) |
| Certificat | Auto-signe : avertissement au premier acces, empreinte a verifier | Valide, fourni par Railway |
| Mises a jour | Nouvelle version a installer sur l'hote | `git push`, deploiement automatique |
| Sauvegarde | `npm run backup` sur l'hote | Volume Railway et `npm run backup` |

Necessite internet, une seule fois ou ponctuellement, meme pour le mode hors connexion : installer les dependances (`npm install`), creer l'installateur Windows (`npm run dist`), envoyer le code sur GitHub et deployer sur Railway.

Non disponible dans aucun des deux modes : envoi de fichiers ou d'images, notifications systeme hors de l'onglet ouvert, recuperation de mot de passe, double authentification.

## Tests automatises

Les dependances de test sont installees par `npm install`.

    npm test
    npm run test:unit

Chaque fichier de test demarre son propre serveur sur un port libre avec une base temporaire : la base de developpement n'est jamais touchee.

    test/unit.test.js           validation, mots de passe, sessions, base, groupes, historique
    test/features.unit.test.js  migration, messages prives, invitations, non lus, tags, suppression, verrouillage
    test/config.test.js         refus du demarrage avec une configuration invalide
    test/auth.test.js           inscription, connexion, cookies, CSRF, en-tetes, fichiers sensibles
    test/groups.test.js         groupes, codes d'invitation, acces, quotas
    test/social.test.js         invitations, recherche, messages prives en temps reel, suppression de compte
    test/roles.test.js          roles, code reserve, moderation, muet, retrait, transfert, messages conserves
    test/lockout.test.js        verrouillage progressif d'un compte
    test/ratelimit.test.js      limitation de debit
    test/realtime.test.js       WebSocket : origine, diffusion, saisie, anti-spam, deconnexion
    test/lan.test.js            certificat, TLS, detection UDP, confiance, identite
    test/mdns.test.js           nom .local, publication mDNS, renouvellement du certificat
    test/network.test.js        detection de la carte Wi-Fi, choix de l'adresse du QR code
    test/setup.test.js          creation du fichier .env et du secret de session
    test/lan-server.test.js     serveur en HTTPS : cookies, wss, origine

## Mode hors connexion (reseau local, sans internet)

Principe : un ordinateur heberge le serveur, tous les appareils du meme reseau (Wi-Fi, point d'acces du telephone, switch) s'y connectent. Aucune connexion internet n'est necessaire pour l'utiliser.

Deux facons de lancer l'hote :

1. Application Windows (Electron) : `npm run app`, puis "Demarrer l'hebergement". L'installateur se cree avec `npm run dist`.
2. Sans Electron : double-cliquer sur `lancer-hote.bat`, ou `npm run host`. Le terminal affiche les adresses (celle du Wi-Fi en premier), l'empreinte du certificat et un QR code. Le QR code encode toujours l'adresse de la carte Wi-Fi ; si aucune carte Wi-Fi n'est detectee, le terminal l'indique et utilise la premiere adresse du reseau local. Dans l'application Windows, la liste des adresses place aussi le Wi-Fi en tete et le QR code affiche d'abord celui-ci. `lancer-hote.bat` ouvre aussi le chat dans le navigateur de l'ordinateur hote ; `lancer-hote.bat 3001` utilise un autre port.

Sur l'ordinateur hote lui-meme, utiliser l'adresse `https://localhost:3000/` affichee en premiere ligne. Ne pas lancer `npm start` en meme temps : les deux programmes se disputeraient le port 3000. Un seul serveur doit tourner a la fois.

Comment les autres appareils se connectent :

- Navigateur de n'importe quel appareil : ouvrir l'adresse affichee, par exemple `https://192.168.43.20:3000/`
- Adresse lisible : `https://nom-de-l-ordinateur.local:3000/` (iPhone, Mac, Windows 10 ou plus recent). Sur Android, utiliser l'adresse numerique ou le QR code
- Autres PC avec l'application : l'hote apparait automatiquement dans "Rejoindre"

Au premier acces dans un navigateur, un avertissement de certificat s'affiche : le certificat est auto-signe, mais la connexion est chiffree. Comparer l'empreinte affichee par l'hote, puis continuer.

Pare-feu Windows : ouvrir PowerShell en administrateur dans le dossier du projet :

    powershell -ExecutionPolicy Bypass -File scripts\windows-firewall.ps1

Par defaut, seuls les reseaux prives sont ouverts. Le Wi-Fi d'un telephone est souvent classe en reseau public : ajouter `-IncludePublic` pour l'ouvrir aussi. `-Remove` supprime les regles.

Depannage :

    Aucun hote detecte        saisir l'adresse de l'hote a la main, ou desactiver "isolation des clients" dans le point d'acces
    Plusieurs adresses        choisir celle du Wi-Fi (souvent 192.168.x.x), pas celle d'un adaptateur virtuel
    Port 3000 deja utilise    souvent une ancienne instance encore ouverte (autre fenetre, npm start). L'hote le detecte et l'explique. Pour l'arreter : netstat -ano | findstr :3000 puis taskkill /PID <numero> /F
    Fonctions recentes absentes  un ancien serveur occupe le port et repond a la place du nouveau : l'arreter puis relancer l'hote
    nom.local introuvable     utiliser l'adresse numerique ; verifier que le port UDP 5353 n'est pas bloque
    Erreur de module natif    voir la remarque ci-dessous

Modules natifs : `better-sqlite3` et `bcrypt` sont compiles pour une version precise de Node. Pour `npm start`, `npm run host` et les tests, ils utilisent le Node installe. L'application Electron utilise sa propre version : `npm run dist` les recompile automatiquement pour l'installateur. Pour lancer `npm run app` depuis les sources, executer d'abord `npx @electron/rebuild`, puis `npm rebuild` pour revenir a Node.

## Mise en ligne

Voir `docs/DEPLOIEMENT_RAILWAY.md` (GitHub, Railway, volume persistant, variables, verification).

## Sauvegarde

    npm run backup

Cree une copie coherente de la base dans `backups/` a cote du fichier de base, et conserve les 14 plus recentes (variables BACKUP_DIR et BACKUP_KEEP).

## Securite

Voir `docs/SECURITE.md`.

## Structure

    src/config.js                configuration et validation de l'environnement
    src/db/schema.sql            schema de base
    src/db/migrations.js         migrations versionnees, non destructives
    src/db/index.js              connexion SQLite
    src/auth/                    validation, mots de passe, sessions, verrouillage de compte
    src/middleware/              authentification, origine, cache
    src/routes/auth.js           inscription, connexion, suppression de compte
    src/routes/groups.js         groupes, historique, membres, moderation, transfert de propriete
    src/routes/users.js          recherche de pseudo
    src/routes/invitations.js    invitations (prive et groupe)
    src/routes/messages.js       suppression de message
    src/chat/validation.js       regles de saisie, extraction des tags
    src/chat/service.js          groupes, conversations privees, messages, lecture
    src/chat/invitations.js      logique des invitations
    src/realtime/                Socket.IO, salons, limiteur de debit
    src/server.js                serveur Express et Socket.IO (HTTP ou HTTPS)
    lan/                         certificat, detection UDP, mDNS, confiance, identite, reseau
    electron/                    application Windows
    scripts/                     host.js, backup.js, windows-firewall.ps1, check.js, test.js
    public/                      interface (index.html, style.css, theme.js, api.js, invites.js, members.js, chat.js, app.js, icons.svg)
    docs/                        deploiement et securite
