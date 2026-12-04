# Phases-Chat

![Phases-Chat : tes consignes dans une fenêtre](docs/banniere.png)

tes consignes dans une fenêtre

Fonctionne avec Codex CLI d'OpenAI.

Donne une consigne dans le chat, laisse Codex travailler dans le dossier choisi et retrouve les commandes, fichiers et images produits dans le même fil.

**Ce projet n'a pas été réalisé par OpenAI.** C'est un projet libre et indépendant, fait pour aider ceux qui préfèrent donner une consigne dans une fenêtre plutôt que dans un terminal. Il n'est ni affilié à OpenAI, ni approuvé par OpenAI.

> Première version, pour Windows.

## En images

![Aperçu de Phases-Chat dans un atelier de démonstration](docs/apercu.png)

*Une session : la consigne, le fichier créé, la commande lancée et sa sortie, dans le même fil. Compte, dossier et conversation de démonstration fictifs.*

![Écran affiché quand Codex CLI n'est pas installé : Phases-Chat propose de l'installer](docs/ecran-installation.png)

*Sur un PC sans Codex CLI, Phases-Chat le dit et propose de l'installer. Rien ne s'installe sans ton accord. Capture réelle.*

## Prérequis

- Windows 10 ou 11.
- Python 3.12 : s'il manque, le lanceur propose de l'installer par Windows (winget), après ton accord.
- Le [Codex CLI officiel](https://developers.openai.com/codex/cli/) : s'il manque, le chat s'ouvre quand même et propose de l'installer par Windows (paquet `OpenAI.Codex`, édité par OpenAI), après ton accord. Il te demande ensuite de te connecter.
- Microsoft Edge ou Google Chrome pour la fenêtre dédiée. Le navigateur par défaut sert de solution de repli.

## Installer et démarrer

1. Télécharge le dépôt (bouton **Code**, puis **Download ZIP**) et décompresse-le. Le ZIP contient un dossier qui porte le même nom que lui : c'est ce dossier intérieur, celui où se trouve `Lancer-Phases-Chat.bat`, qu'il faut garder.
2. Double-clique sur `Lancer-Phases-Chat.bat` **dans ce dossier**. Au premier lancement, il crée l'environnement Python (`.venv`), installe les dépendances, puis ouvre l'application dans sa fenêtre.
3. Pour un raccourci sur le Bureau, crée un raccourci vers ce fichier. Ne déplace pas le `.bat` lui-même : il a besoin des fichiers qui l'entourent.
4. Pour le garder dans la barre des tâches : pendant qu'il est ouvert, clic droit sur son icône, puis « Épingler à la barre des tâches ». Un clic sur cette icône relance ensuite le chat.

Fermer la fenêtre pendant que Codex travaille ne coupe pas le travail : il se termine en arrière-plan, puis le chat s'arrête. Au lancement suivant, le chat rouvre la dernière session affichée.

Si tu avais épinglé l’ancienne version, détache son icône. Ouvre Phases-Chat et épingle sa nouvelle icône.

Si le lanceur s'arrête sur un message, il indique ce qui manque : Python, Codex ou l'accès à PyPI. Si l'application s'ouvre mais que le moteur ne démarre pas, la cause s'affiche dans la fenêtre et dans `phases-chat.log`, dans le dossier de l'application.

**Réparations automatiques.** Si le moteur Codex s'arrête en cours de route, le chat le relance tout seul (trois fois au plus en cinq minutes) et le signale. S'il manque un module Python, il le dit dans une fenêtre au lieu de rester muet. Quand une réparation demande ton accord, un bandeau l'explique avec un bouton « Réparer » ou « Relancer le moteur ». Le menu de compte, en bas à gauche, a une entrée « Diagnostic » : port utilisé, état du moteur et pannes récentes, avec la date et ce qui a été réparé.

**Port réservé par Windows.** Au démarrage du PC, Windows peut donner le port du chat (8420) à Docker, WSL ou Hyper-V. Le chat démarre alors tout seul sur un port de secours, avec tes réglages et ta dernière session. Pour retrouver le port habituel une fois pour toutes, double-clique sur `Reserver-le-port.bat` et accepte la demande de Windows : le port est réservé au chat une fois pour toutes. Le partage réseau de Windows est coupé quelques secondes ; si Docker était ouvert, redémarre-le.

**Réseau.** Les dépendances sont téléchargées depuis PyPI. Si la résolution DNS de Windows échoue pour `pypi.org` ou `files.pythonhosted.org`, l'installateur demande leurs adresses au résolveur public de Cloudflare (`1.1.1.1`, en HTTPS), pour ces deux noms seulement ; le certificat de PyPI reste vérifié. Sur un réseau où ce contact n'est pas souhaité, installe les dépendances à la main, depuis le dossier de l'application :

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe serveur.py
```

Le serveur écoute sur `127.0.0.1`, sur le port `8420` par défaut. Pour ouvrir une deuxième copie de l'application, choisis un autre port avec `PHASES_CHAT_PORT`. Choisis ensuite ton dossier de travail dans l'interface et ouvre une session.

Le menu du modèle décrit les niveaux de raisonnement disponibles et indique le niveau par défaut du modèle. Les niveaux avancés **Max** et **Ultra**, lorsqu'ils sont proposés, consomment le quota plus rapidement.

Les anciens réglages `CHAT_CODEX_*` restent utilisables. Chaque variable `PHASES_CHAT_*` correspondante a priorité. Au premier lancement, Phases-Chat reprend le dossier `%LOCALAPPDATA%\ChatCodex` sous le nom `PhasesChat`. Si Windows refuse, Phases-Chat le signale et continue avec les données existantes.

## Mettre à jour Codex CLI

Codex CLI se met à jour tout seul : au lancement, au plus une fois par jour, avant le démarrage du moteur. Le chat passe par npm si Codex a été installé avec Node.js, sinon par l'installateur de Windows. Chaque mise à jour est notée dans « Diagnostic ». Pour la couper, mets `"maj_auto": false` dans `reglages.json` (ou `PHASES_CHAT_MAJ_AUTO=0`).

La carte de version lit la version installée et consulte le registre npm pour connaître la dernière publication. Son bouton de mise à jour installe la version indiquée de `@openai/codex` avec npm. Cette opération modifie aussi le Codex CLI global utilisé dans ton terminal. Termine ton travail avant de lancer la mise à jour, qui redémarre le moteur local.

Pour imposer un délai après chaque publication, copie `reglages.example.json` vers `reglages.json` et règle `delai_maj_heures`. La valeur par défaut est `0`. La variable `PHASES_CHAT_DELAI_MAJ_HEURES` a priorité sur le fichier.

## Se connecter

Utilise ton propre compte. Le panneau **Compte** propose **Se connecter avec ChatGPT** pour un abonnement compatible et un champ **Clé API OpenAI** pour la facturation à l'usage. La connexion est gérée par le moteur Codex local. La disponibilité des modèles et des outils dépend du compte et du mode de connexion.

Pour connecter Codex depuis un terminal, utilise `codex login`. Tu peux vérifier l'état de cette connexion avec `codex login status`. Garde les clés et les fichiers de connexion en dehors du dépôt. La déconnexion s'applique au profil Codex local et peut aussi déconnecter le CLI qui l'utilise.

## Configurer ses sources

Les intégrations mémoire sont facultatives. Pour définir le port ou l'emplacement du coffre Obsidian, copie `config.example.ps1` vers `config.local.ps1`, complète les réglages dont tu as besoin, puis charge-les dans le PowerShell qui lance l'application :

```powershell
. .\config.local.ps1
.\.venv\Scripts\python.exe serveur.py
```

- **Obsidian** lit les notes Markdown du coffre que tu indiques.
- **MemPalace** passe par le serveur MCP `mempalace` configuré dans ton propre Codex.
- **Graphify** utilise les rapports dans le dossier de travail et la commande `graphify` locale pour les actualiser.

## Dictée et polices

L'interface et les consignes intégrées sont en français. La dictée est facultative et traite l'audio localement. Pour l'activer, installe le module et télécharge toi-même le modèle avant le premier usage. Ce téléchargement nécessite Internet.

```powershell
.\.venv\Scripts\python.exe -m pip install faster-whisper==1.1.1
.\.venv\Scripts\python.exe -c "from serveur import MODELE_DICTEE; from faster_whisper.utils import download_model; print(download_model(MODELE_DICTEE))"
```

Configure si besoin `PHASES_CHAT_DICTEE_MODELE`, `PHASES_CHAT_DICTEE_LANGUE` et `PHASES_CHAT_DICTEE_VOCABULAIRE` dans le fichier local. La langue est détectée automatiquement quand le réglage est vide. Choisis par exemple `fr` pour forcer le français. Avec un vocabulaire vide, la dictée utilise le modèle sans liste personnalisée.

Les polices sont demandées à Google Fonts par le navigateur, une fois l'interface lancée, pour ne pas retarder son affichage. Sans accès à Google Fonts, le texte utilise les polices du système et les icônes peuvent apparaître sous forme de mots. L'affichage peut inclure des images web citées dans les réponses. Le moteur communique avec le service du modèle choisi.

## Permissions

Le mode **Ignorer les permissions** donne à Codex un accès étendu aux fichiers et commandes accessibles à ton compte Windows, sans demande de confirmation du moteur. Pour découvrir l'application, commence dans un dossier de test et utilise un mode qui demande ton accord. Garde le serveur accessible uniquement depuis ton PC.

## Vérifier le pont

```powershell
.\.venv\Scripts\python.exe -B test_serveur.py
```

Ce test vérifie les protections du pont local sans utiliser le moteur connecté. Le portail de connexion et les parcours qui exécutent un vrai tour font l'objet d'essais séparés.

## Projet indépendant

Phases-Chat est un projet indépendant. Il n'est ni affilié à OpenAI, ni approuvé ou soutenu par OpenAI. « Codex », « ChatGPT » et « OpenAI » sont des marques d'OpenAI, citées ici uniquement pour indiquer avec quel moteur l'application fonctionne. L'application n'inclut ni le moteur Codex ni aucun logo d'OpenAI : chaque utilisateur installe Codex lui-même et l'utilise avec son propre compte, selon les conditions d'OpenAI.

Le code et la documentation ont été écrits avec l'assistance d'outils d'intelligence artificielle, puis relus et testés.

## Crédits

Phases-Chat s'appuie sur le travail d'autres projets libres. Merci à leurs auteurs.

**Inclus dans ce dépôt** (dossier `static/vendor/`, avec le texte de chaque licence) :

| Composant | Version | Auteurs | Licence |
| --- | --- | --- | --- |
| [React](https://github.com/react/react) et React DOM | 18.3.1 | Facebook, Inc. et ses affiliés | [MIT](static/vendor/LICENSE-react.txt) |
| [Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) | 3.4.17 | Tailwind Labs, Inc. | [MIT](static/vendor/LICENSE-tailwindcss.txt) |
| [HTM](https://github.com/developit/htm) | non indiquée dans le fichier | projet developit/htm | [Apache 2.0](static/vendor/LICENSE-htm.txt) |

**Installés sur ton PC par le lanceur** (non inclus dans ce dépôt) :

| Composant | Version | Auteurs | Licence |
| --- | --- | --- | --- |
| [FastAPI](https://github.com/fastapi/fastapi) | 0.141.1 | Sebastián Ramírez | MIT |
| [Uvicorn](https://github.com/Kludex/uvicorn) | 0.32.1 | Tom Christie, Marcelo Trylesinski | BSD 3 clauses |
| [websockets](https://github.com/python-websockets/websockets) | 16.0 | Aymeric Augustin | BSD 3 clauses |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper), facultatif, pour la dictée | 1.1.1 | SYSTRAN | MIT |

**Chargés par ton navigateur depuis Google Fonts** (non inclus dans ce dépôt) :

| Police ou icônes | Auteurs | Licence |
| --- | --- | --- |
| [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) | Atelier Triay | SIL Open Font License 1.1 |
| [IBM Plex Sans et IBM Plex Mono](https://github.com/IBM/plex) | IBM | SIL Open Font License 1.1 |
| [Material Symbols](https://github.com/google/material-design-icons) | Google | Apache 2.0 |

**Moteur** : [Codex CLI](https://github.com/openai/codex), d'OpenAI, sous licence Apache 2.0. Il n'est pas inclus : chacun l'installe et l'utilise avec son propre compte.

Ces mentions sont des remerciements. Aucun de ces auteurs n'est associé à Phases-Chat ni ne le soutient.

## Licence

Le code et la documentation du projet sont publiés sous [licence MIT](LICENSE) : tu peux les utiliser, les modifier et les redistribuer librement, à condition de conserver la mention de droit d'auteur et le texte de la licence. Les bibliothèques incluses gardent leurs licences [React et React DOM](static/vendor/LICENSE-react.txt), [Tailwind CSS](static/vendor/LICENSE-tailwindcss.txt) et [HTM](static/vendor/LICENSE-htm.txt).
