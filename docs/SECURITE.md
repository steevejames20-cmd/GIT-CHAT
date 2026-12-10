# Securite

## Mesures deja presentes et conservees

- Mots de passe haches avec bcrypt (cout 12), limites a 72 octets
- Sessions cote serveur, jeton aleatoire stocke sous forme hachee, cookie HttpOnly, SameSite Strict, prefixe `__Host-` en HTTPS
- Verification de l'origine sur toutes les requetes qui modifient des donnees (protection CSRF) et sur les WebSocket
- En-tetes Helmet, politique CSP stricte (aucun script, style ou ressource externe), Permissions-Policy, Cache-Control no-store sur l'API
- Requetes SQL preparees uniquement, corps JSON limites a 10 Ko
- Limitation de debit par adresse et par utilisateur : inscription, connexion, creation de groupe, codes, messages, saisie, historique
- Reponse de connexion identique pour un pseudo inconnu et un mot de passe faux, avec temps de calcul comparable
- Configuration validee au demarrage : le serveur refuse de demarrer avec un secret faible

## Ajouts de cette version

Comptes :

- Verrouillage progressif par pseudo apres 8 echecs (1 minute, puis doublement jusqu'a 60 minutes), stocke en base. Il s'applique de la meme facon a un pseudo qui n'existe pas, pour ne reveler aucun compte. Compromis : une personne malveillante peut verrouiller temporairement le compte d'autrui, mais ne peut pas y entrer. Les sessions deja ouvertes restent valides.
- Suppression de compte protegee par le mot de passe, limitee a 5 echecs par 15 minutes, avec effacement des mentions, invitations et conversations privees, conservation des messages de groupe sous la mention "Compte supprime" et fermeture des connexions en temps reel.

Roles et moderation :

- Trois roles par groupe : createur (un seul, garanti par un index unique en base), administrateur, membre
- Toutes les verifications sont faites par le serveur dans des transactions : le client n'affiche que les boutons autorises, il ne decide de rien
- Le code d'invitation n'est jamais transmis a un simple membre (ni dans la liste des groupes, ni par temps reel) ; il est retire de l'affichage d'un administrateur revoque
- Un administrateur ne peut agir ni sur un autre administrateur ni sur le createur ; seul le createur nomme, revoque et transfere
- Aucune action sur soi-meme ; la moderation ne s'applique pas aux conversations privees
- Un membre empeche d'ecrire est bloque par le serveur (messages et indicateur de saisie), pas seulement par l'interface
- Un membre retire quitte aussitot les salons temps reel du groupe
- Les invitations en attente envoyees par un membre retire, un administrateur revoque ou un membre qui quitte sont annulees, et l'acceptation reverifie que l'invitant est toujours administrateur
- L'etat "muet" n'est visible que des administrateurs et de la personne concernee
- Actions de moderation limitees a 30 par minute et par utilisateur

Messages conserves :

- Un message n'est plus supprime quand son auteur part ou est retire : il est marque "ancien membre"
- Quand un compte est supprime, ses messages de groupe sont rattaches a un compte de substitution "[supprime]". Son pseudo contient des crochets (refuses a l'inscription et aux recherches) et son mot de passe ne correspond a aucune saisie : on ne peut ni s'y connecter ni l'inviter
- La connexion refuse sans calcul superflu tout pseudo hors du format autorise, avec la meme reponse generique
- Les conversations privees d'un compte supprime sont effacees, car elles n'ont plus de sens avec un seul membre
- La suppression d'un compte createur d'un groupe peuple est refusee tant que la propriete n'est pas transferee

Conversations privees et invitations :

- Aucune conversation n'est creee sans acceptation de l'autre membre
- Une invitation ne revele pas le code d'un groupe
- Seuls le createur et les administrateurs d'un groupe peuvent y inviter ; l'acceptation reverifie les droits et la limite de groupes
- Limites : 30 invitations en attente, 30 envois par heure, delai de 24 heures apres un refus, expiration a 30 jours
- Le code d'invitation d'un groupe ne permet jamais de rejoindre une conversation privee
- Les conversations privees ne peuvent pas etre quittees ni rejointes par code

Recherche de pseudo :

- Authentifiee, 30 requetes par minute, 3 caracteres minimum, resultats limites a 8, uniquement des pseudos (aucun identifiant)
- Les caracteres joker (% et _) sont neutralises : `_` est un caractere valide de pseudo et jouerait sinon le role de joker

Messages :

- Les tags sont calcules par le serveur : seul un membre du groupe peut etre mentionne, un client ne peut pas forger une mention
- Une reponse n'est acceptee que vers un message non supprime du meme groupe
- Seul l'auteur supprime son message ; le texte est efface en base (pas seulement masque) et l'API ne le renvoie jamais
- Le contenu est toujours insere dans la page comme du texte (jamais comme du HTML)

Base de donnees :

- Migrations versionnees et non destructives, executees dans une transaction
- Contraintes de base : pas d'auto-invitation, coherence type d'invitation et groupe, une seule invitation en attente par couple

Mode hors connexion :

- Le certificat n'est regenere que si un nom DNS requis manque ou s'il expire : un changement d'adresse IP ne modifie pas l'empreinte deja approuvee
- Regles de pare-feu limitees aux reseaux prives par defaut

## Risques residuels et recommandations

- Les limiteurs de debit Express sont en memoire : ils sont remis a zero au redemarrage. Acceptable avec une seule instance ; passer a un stockage partage si le service est un jour replique.
- La recherche permet par conception de decouvrir des pseudos existants. Elle est limitee en debit et en precision, pas supprimee.
- Un membre retire peut revenir s'il connait encore le code (un retrait n'est pas un bannissement). Un administrateur revoque connait le code qu'il a vu : il n'existe pas encore de fonction pour le changer.
- Aucune recuperation de mot de passe, aucune double authentification.
- En mode hors connexion, le certificat est auto-signe : verifier l'empreinte au premier acces.
- Lancer regulierement `npm run audit:prod` et mettre a jour les dependances.
- Changer le SESSION_SECRET invalide toutes les sessions : a faire en cas de fuite.
- Un secret qui a ete partage (fichier `.env` envoye dans une archive, par exemple) doit etre considere comme compromis et remplace.
