# Mise en ligne : GitHub puis Railway

Les libelles de l'interface Railway evoluent : si un nom de bouton differe, chercher l'equivalent. Les points techniques (variables, volume, port) restent valables.

## Pourquoi ces etapes

- GitHub conserve le code et declenche le deploiement a chaque envoi.
- Railway construit et lance `node src/server.js`, fournit le HTTPS et un nom de domaine.
- La base est un fichier SQLite : sans volume persistant, elle est effacee a chaque deploiement. Le volume est donc obligatoire.
- SQLite impose une seule instance du service : ne pas augmenter le nombre de replicas.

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

## 1. Preparer le projet

Dans le dossier du projet, PowerShell :

    npm install
    npm audit --omit=dev
    npm test

`npm install` cree `package-lock.json` (indispensable pour des installations identiques sur Railway). Le fichier `.env` ne doit jamais etre envoye : il est deja exclu par `.gitignore`.

## 2. Envoyer sur GitHub

1. Sur https://github.com : New repository, nom au choix, visibilite Private, sans README ni .gitignore
2. Dans le dossier du projet :

        git init
        git add .
        git status

3. Verifier que `.env`, `node_modules` et la base ne figurent pas dans la liste, puis :

        git commit -m "Chat GIT"
        git branch -M main
        git remote add origin https://github.com/VOTRE-COMPTE/VOTRE-DEPOT.git
        git push -u origin main

## 3. Creer le service sur Railway

1. https://railway.com : se connecter avec GitHub
2. New Project, puis Deploy from GitHub repo, choisir le depot (autoriser l'acces si demande)
3. Railway detecte Node.js et utilise `railway.json` (commande de demarrage et controle de sante `/health`)

## 4. Variables d'environnement

Onglet Variables du service :

    NODE_ENV                       production
    SESSION_SECRET                 valeur aleatoire de 96 caracteres hexadecimaux (a generer, voir ci-dessous)
    DB_PATH                        /data/chat.db
    ELECTRON_SKIP_BINARY_DOWNLOAD  1

Generer le secret (PowerShell) :

    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

Ne jamais reutiliser le secret du fichier `.env` local : l'utiliser pour la production reviendrait a le partager. `PORT` est fourni automatiquement par Railway. `TRUST_PROXY` vaut deja 1 en production, ce qui est correct derriere le proxy de Railway.

`ELECTRON_SKIP_BINARY_DOWNLOAD` evite le telechargement d'Electron (inutile sur le serveur) pendant l'installation.

## 5. Volume persistant

1. Dans le projet, ajouter un Volume (clic droit sur le canevas, ou la palette de commandes) et l'attacher au service
2. Chemin de montage : `/data`
3. Verifier que `DB_PATH` vaut `/data/chat.db`
4. Redeployer

## 6. Adresse d'acces

Service, Settings, Networking : Generate Domain. L'adresse `https://nom.up.railway.app` est le lien a partager. Un domaine personnalise peut etre ajoute au meme endroit.

## 7. Verification

1. Ouvrir `https://votre-domaine/health` : la reponse est `{"status":"ok"}`
2. Creer deux comptes dans deux navigateurs, envoyer un message, tester une conversation privee
3. Redeployer le service puis verifier que les comptes et messages sont toujours la (preuve que le volume fonctionne)

## 8. Mises a jour

    git add .
    git commit -m "Description du changement"
    git push

Railway redeploie automatiquement. La base est migree au demarrage, sans perte de donnees.

## 9. Sauvegardes

Dans le service, ouvrir un terminal (Railway CLI : `railway ssh`) puis :

    npm run backup

Les copies sont ecrites dans `/data/backups` (14 conservees). Activer aussi les sauvegardes de volume de Railway si votre offre les propose, et telecharger regulierement une copie hors de Railway.

## 10. Limites a connaitre

- Aucun acces sans internet : contrairement au mode hors connexion, il faut une connexion pour utiliser la version hebergee.
- Pas de recuperation de mot de passe : il n'y a ni adresse e-mail ni procedure de reinitialisation. Un compte dont le mot de passe est perdu est inaccessible.
- Une seule instance : pas de repartition de charge.
- Les bases en ligne et hors connexion sont independantes : les comptes ne sont pas partages.
