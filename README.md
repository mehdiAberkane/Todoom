# 💀 Todoom

Gestionnaire de tickets façon kanban, pour Windows, macOS et Linux (Tauri 2 + React).
Les données sont des petits fichiers JSON dans un dossier Google Drive synchronisé,
ce qui permet de retrouver ses tableaux sur tous ses PC.

![Un tableau Todoom : colonnes, étiquettes, priorités, checklists](docs/images/tableau.png)

## Ce que fait Todoom

- **Tableaux kanban** : colonnes libres, glisser-déposer (souris ou clavier), étiquettes, priorités,
  échéances, rappels, estimations, checklists, pièces jointes, commentaires, historique.
- **Cartes liées** : une carte qui dépend d'une autre est « Bloquée » jusqu'à sa fin ; la vue
  « ⇢ Dépendances » dessine le graphe d'un tableau.
- **Plusieurs vues** : tableau, calendrier, métriques, activité, « Mon travail » sur tous les tableaux.
- **Suivi du code** : PR/MR de GitHub et GitLab et leur CI à côté du tableau, branche par carte, carte
  déplacée quand sa PR est fusionnée.
- **Sans serveur ni compte** : un dossier synchronisé, un instantané par jour sur chaque ordinateur,
  une corbeille, un résumé lisible sur le téléphone et une boîte de réception pour ses idées.
- **Ouvert aux scripts et aux agents** : la commande `todoom`, un serveur MCP, un agent Python.
- **Au clavier** : `Ctrl+K` cherche une carte ou une action, `?` donne tous les raccourcis.

![Une carte ouverte : description, checklist, liens, commentaires](docs/images/carte.png)

![Le graphe des dépendances d'un tableau](docs/images/dependances.png)

Installer : prends l'installeur de la [dernière version](https://github.com/mehdiAberkane/Todoom/releases/latest)
(`.msi` pour Windows, `.dmg` pour Mac, [Linux plus bas](#installer-sur-linux)), ouvre Todoom, et
choisis où ranger les données. L'application se met ensuite à jour elle-même. Au premier lancement de
l'installeur, Windows peut afficher « Windows a protégé votre ordinateur » : « Informations complémentaires »,
puis « Exécuter quand même » ([pourquoi, et comment vérifier le fichier](docs/signature-installeurs.md)).

## Développer

Prérequis :

| | Version | Pour |
|---|---|---|
| [Node.js](https://nodejs.org) | 22 ou plus | l'interface, la commande `todoom`, `todoom serve` |
| [Rust](https://rustup.rs) | stable à jour | l'application de bureau (avec les [outils de Tauri](https://v2.tauri.app/start/prerequisites/) : sur Windows, les « Build Tools » C++ de Visual Studio) |
| [Python](https://www.python.org) | 3.10 ou plus | seulement l'agent ([agent/README.md](agent/README.md)) |
| `gh` ou `glab`, connecté | | seulement le panneau PR/MR |

```bash
npm ci --ignore-scripts   # comme la CI : aucun script d'installation lancé
npm run dev               # l'interface seule sur http://localhost:1420, données dans le navigateur
npm run tauri dev         # l'application de bureau, avec des données à elle
npm run tauri build       # installeur (.msi/.exe sur Windows, .dmg/.app sur macOS, .AppImage/.deb sur Linux)
```

`npm run tauri dev` ouvre « Todoom (dev) », une application à part : elle a ses propres réglages et range ses
données dans son dossier local (`%LOCALAPPDATA%\fr.devsecopsforce.todoom.dev\Todoom` sur Windows), jamais
dans le dossier de l'application installée. Un autre dossier : la variable `TODOOM_DEV_DIR`. Les
vérifications à passer avant une PR sont dans [AGENTS.md](AGENTS.md#vérifier-avant-de-livrer).

L'installeur macOS doit être construit sur un Mac, celui de Linux sur Linux (la release
le fait). Sur Linux il faut les bibliothèques de Tauri (Debian/Ubuntu) :
`sudo apt install libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf`.

## Installer sur Linux

La Release GitHub joint un `.AppImage` et un `.deb` (Ubuntu 22.04 et plus récent).
- **AppImage** : `chmod +x Todoom_x.y.z_amd64.AppImage`, puis le lancer. C'est lui que la mise
  à jour automatique remplace : garde-le dans un dossier où tu peux écrire.
- **.deb** : `sudo apt install ./Todoom_x.y.z_amd64.deb`. Les mises à jour passent alors par
  un nouveau `.deb`.

Il n'y a pas de client Google Drive officiel sous Linux : Todoom cherche le dossier dans
`~/GoogleDrive`, `~/Google Drive`, `~/google-drive`, `~/gdrive` et `~/Insync/<compte>/Google Drive`,
sinon tu le choisis au premier lancement. Pour qu'il soit synchronisé :
- **Insync** (payant) ou **rclone** (`rclone mount` ou `rclone bisync`, gratuit) : un vrai dossier
  local, suivi par l'application ;
- **Comptes en ligne de GNOME** : le Drive est monté dans `gvfs` (`/run/user/…/gvfs`), un point de
  montage que Todoom ne peut pas surveiller : préfère rclone.

## Stockage

Au premier lancement, choisis le dossier de données (un dossier `Todoom` dans
ton Google Drive, là où Drive le place sur cette machine). Le chemin est
mémorisé par machine.

```
Todoom/
  boards/<idTableau>/board.json         nom, clé, colonnes, étiquettes, contexte, dépôt
  boards/<idTableau>/cards/<idCarte>.json
  settings.json                         paramètres partagés, la base (chaque PC garde ceux changés chez lui hors de Drive)
  boards/<idTableau>/comments/<idCarte>/<id>.json      un fichier par commentaire
  boards/<idTableau>/history/<idCarte>/<auteur>.json   historique, un fichier par PC ou outil
  boards/<idTableau>/attachments/<idCarte>/…           pièces jointes
  boards/<idTableau>/agents/<nomDuPC>-agent.json       état de l'agent Python
  .presence/<nomDuPC>.json              « aussi ouvert sur… »
  lecture/                              résumés texte des tableaux, pour le téléphone
  boîte de réception/                   idées déposées depuis le téléphone, qui deviennent des cartes
```

Pour un agent (Claude, script) qui utilise les tableaux ou modifie le code :
[`AGENTS.md`](AGENTS.md).

Le format de chaque fichier est décrit dans [`schema/`](schema/) (schémas JSON) pour les
scripts et agents qui écrivent dans le dossier. Un fichier illisible ou d'un format
inattendu n'est pas affiché : il est listé dans la barre latérale (« ⚠ fichiers
ignorés ») avec la raison, et Todoom ne l'écrase jamais.

- Un fichier par carte : un conflit de synchro ne touche qu'une carte, et les copies
  de conflit de Drive (`xxx (1).json`) sont fusionnées en gardant la plus récente.
- Les cartes ont un `order` décimal : déplacer une carte ne réécrit que cette carte.
- L'app surveille le dossier et se recharge quand un autre PC modifie quelque chose
  (plus un rafraîchissement toutes les 2 min et au retour sur la fenêtre).
- La fenêtre rouvre où elle a été fermée (taille, place, écran, agrandie ou plein
  écran). C'est retenu par ordinateur, hors du dossier de données, dans
  `.window-state.json` (`%APPDATA%\fr.devsecopsforce.todoom` sur Windows,
  `~/Library/Application Support/fr.devsecopsforce.todoom` sur Mac). Pour revenir à la
  taille de départ, supprimer ce fichier, l'app fermée. Une fenêtre qui tomberait hors
  de vue, par exemple sur un écran débranché, revient au centre de l'écran principal.

## Todoom dans un navigateur

Sans installer l'application, ou depuis un serveur : `todoom serve` sert la même interface
dans un navigateur, sur le même dossier de données (Node 22 ou plus).

```bash
npm ci
npm run build
npm run build:cli
node dist-cli/todoom.mjs serve --dir "<dossier Todoom>"
```

Puis ouvre http://127.0.0.1:8080. Options et variables :

| | |
|---|---|
| `--dir` / `TODOOM_DIR` | le dossier de données (par défaut, celui choisi dans l'application) |
| `--port` / `TODOOM_PORT` | 8080 par défaut |
| `--host` / `TODOOM_HOST` | 127.0.0.1 par défaut : ce PC seulement |
| `TODOOM_TOKEN` | mot de passe demandé par le navigateur (nom d'utilisateur libre), 16 caractères au moins ; **obligatoire** hors de 127.0.0.1 |
| `TODOOM_HOSTS` | noms d'hôte acceptés en plus (derrière un proxy), séparés par des virgules |
| `TODOOM_HOSTNAME` | le nom sous lequel il signe (par défaut `<PC>-web`) ; jamais celui d'un PC où tourne l'application |
| `TODOOM_STATE_DIR` | ses instantanés et réglages, hors du dossier de données |

**Depuis le réseau** : le serveur ne fait pas de HTTPS. Mets-le derrière un proxy inverse qui
le fait (Caddy, nginx, Traefik), avec `TODOOM_TOKEN` et le nom public dans `TODOOM_HOSTS`.
Sans proxy HTTPS, le mot de passe passe en clair.

Dans le navigateur il manque ce qui n'existe que dans l'application : le choix du dossier, la
capture rapide, l'icône de la barre des tâches, la mise à jour automatique, « montrer dans
l'explorateur » et le panneau PR/MR (pas de `gh` ni de `glab`). Les exports se téléchargent.

## Todoom dans Docker

La même chose dans un conteneur, sans rien installer ni construire : chaque version publie son
image sur `ghcr.io/mehdiaberkane/todoom` (pour processeurs x86-64 et arm64 : Raspberry Pi, NAS, Mac Apple Silicon), avec sa provenance signée et
son SBOM joint à la release. Prends [compose.yaml](compose.yaml) (ou le dépôt) et crée un fichier
`.env` à côté (il est ignoré par git) :

```
TODOOM_DATA=C:/chemin/vers/Mon Drive/Todoom
TODOOM_TOKEN=<un mot de passe d'au moins 16 caractères>
```

puis `docker compose up -d`, et ouvre http://localhost:8080. Le navigateur demande un
mot de passe : celui de `TODOOM_TOKEN`, avec n'importe quel nom d'utilisateur. L'arrêter :
`docker compose down`.

- **Mettre à jour** : `compose.yaml` fixe la version. Prends celui de la nouvelle version
  (`git pull`), ou change le numéro, puis `docker compose pull` et `docker compose up -d`.
- **Construire depuis les sources** : depuis le dépôt,
  `docker compose -f compose.yaml -f compose.build.yaml up -d --build`.
- **Vérifier la provenance** :
  `gh attestation verify oci://ghcr.io/mehdiaberkane/todoom:<version> --repo mehdiAberkane/Todoom`.

- **Les données** restent dans ton dossier Todoom, monté sur `/data` : recréer le conteneur n'en
  perd aucune. Le dossier doit déjà exister et contenir `boards/` (celui de l'application) ; un
  chemin faux est une erreur, pas un dossier vide créé à côté. Les instantanés du conteneur sont
  dans le volume `todoom-state`.
- **La commande `todoom`** marche aussi dans le conteneur, par exemple
  `docker compose exec todoom node /app/todoom.mjs boards`.
- **Limites** : 1 Go de mémoire et 200 processus (`mem_limit`, `pids_limit` dans `compose.yaml`).
- **Sécurité** : publié sur 127.0.0.1 seulement ; conteneur sans privilège, système de fichiers en
  lecture seule, utilisateur non root. Pour y accéder depuis le réseau, garde ce port et mets un
  proxy HTTPS devant, avec son nom public dans `TODOOM_HOSTS`.
- **Docker Desktop sous Windows** : un dossier Google Drive est monté à travers WSL, qui peut
  être lent et voir les changements avec du retard (le serveur relit le dossier toutes les
  quelques secondes). Drive doit garder les fichiers disponibles hors connexion.
- **Linux** : le conteneur écrit avec l'utilisateur 1000. Si le tien a un autre numéro, ajoute
  `user: "<uid>:<gid>"` au service (les instantanés demandent alors un volume à ce même
  utilisateur).

## Commande `todoom` et serveur MCP

Pour les scripts, l'agent et Claude : `todoom cards Todoom --column "à faire"`,
`todoom move <carte> "en cours"`, `todoom comment <carte> "…"`… en JSON, avec les
mêmes vérifications que l'application. `todoom mcp` offre les mêmes opérations comme
outils MCP. Installation et détail : [`docs/commande-todoom.md`](docs/commande-todoom.md).

## Publier une version

`npm run release` (ou `minor`, `major`, `x.y.z`) monte la version, crée le tag et le
pousse ; GitHub Actions construit Windows + macOS + Linux, signe et publie la Release, que
Todoom propose d'installer. La clé de signature, sa sauvegarde et son remplacement :
[`docs/cle-de-signature.md`](docs/cle-de-signature.md).
Les installeurs ne sont pas signés par Windows ni Apple : alerte à la première installation
seulement, pas lors des mises à jour (étude et coûts :
[`docs/signature-installeurs.md`](docs/signature-installeurs.md)).
Chaque release joint aussi son SBOM (`Todoom_x.y.z_sbom.cdx.json`, CycloneDX) : la liste
des paquets npm, crates Rust et actions qu'elle contient, avec leurs versions. Il est
produit par la CI (job `sbom`, avec Syft) à chaque PR.

## Sécurité

Signaler une faille : [`SECURITY.md`](SECURITY.md).

## Licence

[MIT](LICENSE).
