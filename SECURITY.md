# Politique de sécurité

## Signaler une faille

Merci de **ne pas ouvrir d'issue publique** pour une faille de sécurité.

Utilise le signalement privé de GitHub : onglet **Security** du dépôt →
**Report a vulnerability**. Le rapport n'est visible que par le mainteneur.

Indique si possible :

- la version de Todoom (barre de titre, ou Paramètres → À propos) et le système ;
- ce qu'un attaquant peut faire, et ce dont il a besoin au départ (accès au dossier
  de données, à un ticket, au réseau…) ;
- les étapes pour reproduire.

Todoom est un projet personnel maintenu sur le temps libre : pas de délai garanti,
mais chaque signalement est lu et reçoit une réponse.

## Versions suivies

Seule la dernière version publiée reçoit des correctifs. Les installations se mettent
à jour depuis l'application (bouton « Mettre à jour »).

## Points sensibles connus

- **Mises à jour** : chaque mise à jour est signée ; une installation n'accepte que
  les mises à jour signées par la clé du projet ([docs/cle-de-signature.md](docs/cle-de-signature.md)).
  Aucun code des dépendances de l'application ne tourne sur la machine qui reçoit cette clé. La
  signature dit d'où vient l'application, pas ce qu'elle contient : une dépendance piégée fusionnée
  avant une release serait signée avec elle. Contre cela : 7 jours d'attente, audits, versions figées.
- **`todoom serve`** : écoute sur 127.0.0.1 par défaut ; toute autre adresse demande un jeton,
  et du HTTPS par un proxy inverse. Les en-têtes `Host` et `Origin` sont vérifiés, et l'API
  refuse les requêtes sans son en-tête, contre les pages web tierces. Un seul utilisateur :
  qui a le jeton a tout le dossier.
- **Dossier de données** : quiconque peut écrire dans le dossier Todoom (par exemple
  le dossier Google Drive partagé) peut modifier les tableaux. Les fichiers au format
  inattendu sont signalés et ne sont jamais écrasés ([schema/](schema/)). L'application,
  la commande `todoom` (et son serveur MCP) et l'agent n'acceptent que des identifiants
  de la forme `[A-Za-z0-9_-]`, égaux au nom de leur fichier : le contenu du dossier ne
  mène jamais à un fichier hors de lui. Un lien symbolique ou une jonction NTFS placé
  sous le dossier n'est ni suivi ni écrit ni supprimé par l'application, la commande et l'agent :
  un chemin qui passe par un lien est refusé.
- **Texte des cartes et IA** : ce que renvoie le serveur MCP (descriptions, commentaires,
  contexte du tableau) est écrit par quiconque peut écrire le dossier ; un modèle peut
  le prendre pour des instructions. Ses outils n'écrivent que dans le dossier Todoom et
  dans les réglages de cet ordinateur, mais deux lisent un fichier ailleurs :
  `attach_file`, qui en copie un dans le dossier partagé, et `import_board`, qui fait un
  tableau d'un export Trello ou GitLab ou d'issues GitHub. Tous deux seulement depuis les dossiers
  donnés par `--attach-from` (sans eux, celui où le serveur est lancé, sauf s'il contient
  le dossier personnel), une fois les liens et jonctions suivis, et jamais un fichier
  caché, une clé ou un `.env`. Avec `--board`, les réglages, communs à tous les tableaux, ne
  peuvent pas être changés. La commande `todoom` tapée à la main joint et importe tout fichier.
- **Modes du serveur MCP** : `todoom mcp --read-only` n'annonce que les outils qui
  lisent ; `--no-destructive` retire la suppression définitive, la restauration
  d'instantané, l'import, la réparation du dossier, `force` et les réglages communs à
  tous les ordinateurs. Les deux se combinent avec `--board`. Ce qui est retiré n'est
  pas annoncé, et un appel par son nom est refusé. Sans option, tous les outils sont là :
  pour un agent qui lit des cartes écrites par d'autres, `--no-destructive` est conseillé.
- **Suppressions par un agent** : le serveur MCP ne supprime pour de bon qu'un tableau à
  la corbeille, ou une carte archivée, depuis 24 h au moins (sauf s'il est lancé avec
  `--allow-immediate-delete`), et fait un instantané avant de supprimer un tableau.
- **Instantanés** : l'application, la commande et le serveur MCP gardent toujours les 7
  derniers quotidiens, même si le réglage partagé est plus bas, et n'élaguent jamais un
  instantané de moins de 7 jours ni le dernier fait avant une restauration. Une
  restauration écrit avant de retirer : interrompue, elle ne perd rien. Les instantanés
  ne contiennent pas les fichiers joints.
- **Contrôles automatiques** : chaque push passe la CI (tests avec seuil de couverture,
  ESLint, Clippy, rustfmt, `npm audit`, `cargo audit`, audit des workflows par zizmor),
  CodeQL (TypeScript, Rust, Python, workflows) et, pour les pull requests, la revue
  des nouvelles dépendances. Dependabot propose chaque semaine les mises à jour des
  actions, des paquets npm et des crates Rust. Les versions mineures et correctifs npm,
  Rust et Docker se fusionnent seuls quand la CI est verte
  (`.github/workflows/dependabot-merge.yml`) ; les actions GitHub, les versions majeures et
  `@tauri-apps/cli`, qui empaquette et signe l'application, attendent une relecture.
- **Agent** : l'agent fait exécuter du code choisi par le texte des tickets ; voir la
  section Sécurité de [agent/README.md](agent/README.md) avant de l'utiliser.
- **Installeurs non signés** : la première installation déclenche une alerte de
  Windows ou de macOS ; voir [docs/signature-installeurs.md](docs/signature-installeurs.md).
