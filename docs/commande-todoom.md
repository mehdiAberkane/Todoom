# La commande `todoom` et le serveur MCP

Pour que les scripts, l'agent et les conversations Claude lisent et modifient les
tableaux sans écrire les fichiers JSON à la main. Les deux passent par le même code
([`cli/store.ts`](../cli/store.ts)) et suivent les règles de l'application :

- chaque carte écrite est vérifiée comme l'application le fait au chargement ;
- écriture atomique (fichier temporaire puis renommage) : ni l'application ni Drive
  ne voient un fichier à moitié écrit ;
- `updatedAt` avance toujours, même depuis un PC dont l'horloge retarde, pour gagner
  face aux copies de conflit de Drive ;
- une carte créée ou déplacée va en bas de sa colonne, comme dans l'application ;
- un fichier illisible est ignoré, jamais écrasé.
- sur un même ordinateur, deux écritures (deux conversations Claude, un script) passent l’une après l’autre : un verrou local les sépare (dans le dossier des réglages de Todoom, pas dans Drive). Juste avant d’écrire une carte, elle est relue : si elle a changé entre-temps (par l’application, par exemple), l’opération est refaite sur la version à jour. Une prise de carte (`claim`) est alors refusée si quelqu’un l’a prise entre-temps.

Entre deux ordinateurs, ce verrou ne sert pas : Drive met quelques secondes à porter chaque fichier. Deux cartes créées au même moment sur deux ordinateurs peuvent recevoir le même numéro ; l’application en renumérote une, et la référence donnée par la commande (`TOD-12`) peut alors changer.

L'application ouverte voit les changements d'elle-même, en quelques secondes.

## Installer

Sans le dépôt (Node 22 ou plus) : chaque release joint `todoom.mjs`, un seul fichier sans
dépendance, avec son attestation de provenance (TOD-263). Le télécharger depuis
https://github.com/mehdiAberkane/Todoom/releases/latest/download/todoom.mjs, le ranger où l'on veut
(par exemple `C:\Outils\todoom.mjs`), puis vérifier qu'il a été construit par la release de ce dépôt :

```
gh attestation verify todoom.mjs --repo mehdiAberkane/Todoom
```

On le lance avec `node C:\Outils\todoom.mjs …`, et le serveur MCP avec
`claude mcp add --scope user todoom -- node C:\Outils\todoom.mjs mcp`. Pour le mettre à jour,
télécharger le nouveau fichier à la même place. Quand l'application de l'ordinateur est plus récente
que la commande, la commande l'écrit sur sa sortie d'erreur, `todoom doctor` et `check_folder` le
disent (`command.outdated`), et le serveur MCP le signale à l'agent.

Depuis le dépôt (Node 22 ou plus) :

```
npm ci
npm run cli:install
```

`cli:install` construit `dist-cli/todoom.mjs`, un seul fichier sans dépendance, et
le déclare comme commande `todoom` (`npm link`). Sans l'installer, on peut aussi
lancer `node dist-cli/todoom.mjs …`. Après une mise à jour du dépôt, relancer
`npm run cli:install`.

Sous Linux, c'est la même chose (Node 22 suffit). Le dossier de données est celui du
Drive synchronisé par Insync ou rclone (voir « Installer sur Linux » du README).

Le dossier de données est celui choisi dans l'application. On peut en indiquer un
autre avec `--dir <dossier>` ou la variable `TODOOM_DIR`.

## Commandes

Toutes répondent en JSON sur la sortie standard. En cas d'erreur, la commande
renvoie le code 1 et `{"error": "…"}` sur la sortie d'erreur, avec la liste des
noms possibles quand un nom n'est pas reconnu.

| Commande | Effet |
|---|---|
| `todoom boards [--all]` | tableaux, colonnes, étiquettes et niveaux de priorité (`--all` : corbeille comprise) |
| `todoom board <tableau> [--description <texte>] [--color-by-priority on\|off]` | un tableau et sa page de contexte (dépôt, règles, vocabulaire, sens des colonnes), à lire avant de prendre un ticket ; `--description` la remplace ; `--color-by-priority` : une carte sans couleur à elle prend celle de sa priorité (`on`) ou non (`off`) |
| `todoom info <tableau>` | sa fiche projet : contexte et dépôt du tableau, puis chaque section dans l'ordre (`identity`, `tech`, `ci`, `security`, `quality`, `releases`, `watch`, `decisions`, `related`), vide tant qu'elle n'est pas remplie, avec qui l'a remplie et quand |
| `todoom info <tableau> --section <section> --set <JSON> [--replace]` | écrit une section de la fiche, signée et datée : les champs donnés remplacent ceux qui y sont, `null` en retire un, les autres restent ; les contrôles de `security` et `quality` se fusionnent un par un ; `--replace` repart d'une section vide ; `--set -` lit le JSON sur l'entrée standard ; `related` prend les tableaux par leur nom. Champs : [schema/info.schema.json](../schema/info.schema.json) |
| `todoom info --guide` | le guide qu'un agent suit pour remplir la fiche depuis le dépôt du tableau : quoi lire pour chaque section, comment écrire un contrôle (« yes » seulement avec sa preuve, « unknown » quand il n'a pas pu vérifier), jamais de secret |
| `todoom board <tableau> [--name <nom>] [--key <clé>] [--repo <adresse> \| --no-repo] [--branch-format <format> \| --no-branch-format] [--on-merge none\|propose\|move] [--merge-column <colonne>] [--dependency-done-at done\|review] [--before <tableau> \| --after <tableau>]` | les réglages du tableau, comme dans l'application : nom (libre parmi les tableaux hors corbeille), clé des cartes (6 lettres ou chiffres au plus, une lettre d'abord, unique : les identifiants courts changent, l'ancienne clé reste réservée au tableau et ses anciens identifiants mènent encore à ses cartes), dépôt GitHub ou GitLab, format des branches (`--no-branch-format` : celui par défaut), ce qui arrive à une carte dont la PR est fusionnée (rien, proposer, déplacer ; vers « A verifier » ou la colonne donnée, jamais une colonne de fin), si une dépendance compte comme faite dès « A verifier » (`review`), place dans la liste des tableaux |
| `todoom board trash\|restore <tableau>` | met le tableau à la corbeille (restaurable 30 jours ; ensuite chaque ordinateur qui l'a vu 30 jours dans la corbeille le supprime, après un instantané et une copie locale du dossier), ou l'en sort |
| `todoom board purge <tableau>` | supprime pour de bon un tableau **déjà dans la corbeille**, avec toutes ses cartes, commentaires, historiques et pièces jointes |
| `todoom columns <tableau>` | colonnes dans l'ordre : leur tri (celui choisi, sinon « à la main », et pour « Terminé » le plus récent d'abord), leur limite de cartes, leur archivage automatique, si elles sont repliées (`collapsed`), leur rôle (`role`, et `roleChosen` s'il a été choisi) et leur nombre de cartes |
| `todoom column add <tableau> <nom> [--before <colonne> \| --after <colonne>] [--sort manual\|priority\|due\|created\|updated] [--limit <n>] [--archive-after <jours>] [--collapse]` | nouvelle colonne, à la fin ou à côté d'une autre, repliée avec `--collapse` ; nom unique (casse et accents ignorés) |
| `todoom column rename <tableau> <colonne> <nouveau nom>` / `todoom column move <tableau> <colonne> --before\|--after <colonne>` | renomme ou déplace une colonne |
| `todoom column set <tableau> <colonne> [--sort …] [--limit <n> \| --no-limit] [--archive-after <jours> \| --no-archive] [--collapse \| --expand] [--role todo\|doing\|review\|done\|abandoned\|auto]` | son tri, sa limite de cartes, son archivage automatique, son rôle (`done` : fini ; `abandoned` : abandonné, hors du travail restant, ne bloque plus rien, mais ne compte pas comme fait ; `auto` : d'après le nom) ; `--collapse` la replie en bande étroite, `--expand` l'ouvre, comme le menu ⋯ › Replier de l'application ; repassée « à la main », ses cartes gardent la place qu'elles avaient |
| `todoom column remove <tableau> <colonne>` | supprime la colonne, comme l'application : ses cartes sont **archivées**, pas effacées (`restore` les remet dans la première colonne) ; le résultat dit combien ; un tableau garde au moins une colonne |
| `todoom labels <tableau>` | étiquettes et niveaux de priorité (le plus haut en premier), avec leurs couleurs |
| `todoom label add <tableau> <nom> [--color #rrggbb]` | nouvelle étiquette ; sans `--color`, la couleur suivante de la palette de l'application ; refusée si le nom existe déjà (casse et accents ignorés) |
| `todoom label rename <tableau> <nom> <nouveau nom>` / `todoom label color <tableau> <nom> <#rrggbb>` | renomme ou recolore ; les cartes la gardent |
| `todoom label remove <tableau> <nom>` | supprime l'étiquette (nom exact) et la retire des cartes qui la portent, archivées comprises |
| `todoom priority add\|rename\|color\|remove <tableau> <nom> […]` | pareil pour les niveaux de priorité : un niveau ajouté est le plus bas ; un niveau supprimé laisse ses cartes sans priorité. Le premier changement écrit P1, P2, P3 dans le tableau |
| `todoom priority move <tableau> <nom> <position>` | change l'ordre des niveaux : 1 = le plus haut |
| `todoom new-board <nom> [--template dev|simple|<tableau>] [--description <texte>] [--repo <adresse>]` | nouveau tableau, comme dans l’application : sans `--template`, le modèle choisi dans les réglages (« Modèle d’un nouveau tableau », celui de ce PC d’abord), « dev » si aucun (À faire, En cours, A verifier, Terminé, Backlog et leurs étiquettes), « simple », ou la configuration d’un tableau existant ; clé des cartes donnée tout de suite ; refusé si le nom existe déjà |
| `todoom categories` | catégories de tableaux, dans l’ordre de la liste, chacune avec ses tableaux et les cartes qui restent dessus (`allDone` : tout est terminé), puis les tableaux sans catégorie |
| `todoom category create <nom> [--add <tableau>]...` | nouvelle catégorie, en dernier dans la liste, commune à tous les ordinateurs ; `--add` y range des tableaux |
| `todoom category <nom> [--name <nouveau nom>] [--before <catégorie> \| --after <catégorie>]` | renomme une catégorie, ou la place avant ou après une autre |
| `todoom category delete <nom>` | supprime une catégorie : ses tableaux restent, sans catégorie |
| `todoom board <tableau> --category <catégorie>` / `--no-category` | range un tableau dans une catégorie, ou dans aucune |
| `todoom board <tableau> --working <texte>` / `--no-working` | qui travaille sur le tableau (ordinateurs, agents), écrit à droite de son titre dans l'application ; `todoom board` et `todoom boards` le donnent (`workingOn`) |
| `todoom templates` | modèles de carte : les tiens, communs à tous les tableaux, puis `bug`, `feature` et `audit`. `todoom create … --template <nom>` part de l’un d’eux |
| `todoom templates save <nom> [--from <carte>] [--rename <nom>] [--description <texte>] [--item <texte>]... [--label <nom>]... [--priority <nom> \| --no-priority]` | crée ou modifie un modèle ; `--from` reprend une carte, `--item` remplace la checklist |
| `todoom templates delete <nom>` | supprime un de ses modèles ; les cartes déjà créées ne changent pas |
| `todoom cards <tableau> [--column <nom>] [--search <texte>] [--archived \| --waiting] [--parent <carte>]` | cartes, colonne par colonne, sans description ; la prochaine carte d'une routine n'y est qu'à partir de quelques jours avant son échéance (`--waiting` liste celles qui attendent) ; `--parent` : seulement cette carte parente et celles qui en font partie |
| `todoom checklist <carte> [--add <texte>]… [--check <élément>]… [--uncheck <élément>]… [--remove <élément>]…` | coche, décoche, ajoute ou retire des éléments de la checklist ; un élément se désigne par sa position (1 = le premier), son identifiant ou le début unique de son texte |
| `todoom search [<texte>] [--board <tableau>] [--archived \| --with-archived] [--label <nom>] [--priority <nom>] [--column <nom>] [--claimed <nom>] [--since AAAA-MM-JJ]` | cartes de tous les tableaux (ou d'un seul, `--board`) qui ont le texte dans le titre, la description, la checklist ou les commentaires (`foundIn` dit où), et/ou qui passent les filtres ; `--archived` : les archivées seulement, `--with-archived` : avec les autres. `state` dit où en est chacune : `open`, `done`, `abandoned`, `archived` |
| `todoom watch <tableau> [--timeout <secondes>] [--since <date>]` | rend la main dès qu'une carte du tableau est créée, changée, enlevée ou commentée, au plus tard après le délai (300 s par défaut, 3600 au plus, `timedOut: true`). Le système prévient dès qu'un fichier bouge ; là où il ne le peut pas, le dossier est regardé toutes les 5 secondes. `--since` avec le `at` de la réponse d'avant : rien n'est manqué entre deux |
| `todoom mine [--conversation <nom>]` | cartes prises par cet ordinateur, tous tableaux confondus (avec `--conversation`, seulement celles de cette conversation) : pour reprendre un travail interrompu |
| `todoom settings` | les réglages tels qu'ils s'appliquent sur cet ordinateur (page Paramètres de l'application), chacun avec sa valeur, celle par défaut quand aucune n'a été choisie (`chosen` liste celles réglées), et son origine (`origin`) : `computer` (réglé sur cet ordinateur, dans son propre fichier hors de Drive, `computerFile` : `%LOCALAPPDATA%\fr.devsecopsforce.todoom\settings.json` sur Windows, `~/Library/Application Support/fr.devsecopsforce.todoom/settings.json` sur Mac, `TODOOM_LOCAL_SETTINGS` pour un autre ; il ne garde que les réglages changés sur cet ordinateur, n'est ni dans Drive ni dans les instantanés, et, illisible, est ignoré sans être écrasé), `shared` (la base, `settings.json` du dossier, que suivent tous les ordinateurs pour ce qu'ils n'ont pas réglé eux-mêmes) ou `default` |
| `todoom settings set <clé> <valeur>` | change un réglage, vérifié comme l'application l'écrirait : `language` (`fr`, `en`, `system`), `theme` (`dark`, `light`, `system` : clair ou sombre), `palette` (le thème : `base`, `foret`, `verre`), `compact`, `backgroundDim` (0 à 0,9), `myWorkColumns` (« En cours, A verifier »), `notifications.enabled` (toutes, PR/MR comprises) / `.cards` / `.columns` / `.due`, `reviewNotifications.enabled` / `.opened` / `.ciFailed` / `.merged` / `.releaseStarted` / `.releaseFinished` / `.pluginTopics` (éteint par défaut), `boardTemplate` (`simple`, `dev` ou un tableau à copier), `snapshotKeep` (1 à 365), `captureBoard` (un tableau), `readingCopy`, `weeklySummary`, `inbox` ; oui/non en `on` / `off`. Pour cet ordinateur seulement ; `--shared` change la base. `readingCopy`, `weeklySummary` et `inbox` valent pour tout le dossier : toujours dans la base. Le fond d'écran se choisit dans l'application |
| `todoom settings reset <clé>...` | cet ordinateur suit de nouveau la base pour ces réglages ; avec `--shared`, remet ces réglages de la base à leur valeur par défaut |
| `todoom activity [--period today\|yesterday\|week] [--board <tableau>] [--who <texte>] [--kind created\|moved\|claim\|comment\|archive\|other] [--limit <n>]` | la page « Activité » : chaque changement et commentaire de la période (jours locaux ; `week` : les 7 derniers jours), du plus récent au plus ancien, avec qui (ordinateur, agent, conversation) et quel outil l'a écrit (`app`, `cli`, `mcp`, `agent`) ; les 200 premiers par défaut, `total` dit combien il y en a ; et les cartes prises sans rien d'écrit dessus depuis 24 heures (`staleClaims`) |
| `todoom graph <tableau>` | la vue « ⇢ Dépendances » : les cartes qui attendent ou bloquent une autre carte, avec leur état ; celles prêtes à prendre (`ready`, celles qui débloquent le plus d'abord), ce que chacune débloque, la plus longue chaîne encore à faire, les cycles |
| `todoom due [--days <n>] [--board <tableau>]` | les échéances des cartes ouvertes : en retard, aujourd'hui, et dans les `n` jours à venir (7 par défaut) |
| `todoom metrics [<tableau>]` | la page des métriques, pour un tableau ou tous (avec leur total) : cartes par colonne, ouvertes, en retard, terminées par semaine (8 semaines), temps du début à la fin, temps moyen dans chaque colonne, cartes ouvertes les plus anciennes ; durées en jours |
| `todoom ci [<tableau>] [--limit <n>]` | la page CI/CD, pour un tableau ou tous : les CI en cours (`running` : jobs, étapes sur GitHub, temps passé, habituel et restant, jobs à venir), celles qui attendent une approbation sur GitHub (`toApprove`, avec l'environnement et si c'est à l'utilisateur de la donner), les échecs de la semaine pas encore corrigés (`toFix`, avec le job et l'étape en cause, ou `noMachine` quand aucune machine n'était disponible ; ceux réglés depuis, par un autre résultat sur la branche ou une PR/MR fusionnée ou fermée, et ceux dont la CI est en cours de nouvel essai sont seulement comptés dans `settledFailures`), les dernières terminées (`finished`, 10 par défaut), la machine de chaque job (`machine`, ou `waitsForMachine` tant qu'aucune ne l'a pris) et la liste de celles vues (`machines`), et les dépôts non lus (`notRead`, avec la raison) ; durées en secondes. Lu par `gh` et `glab`, seulement pour les dépôts autorisés dans l'application de cet ordinateur : la commande ne les autorise pas |
| `todoom ci [<tableau>] --run <id>` | une exécution (son `id`, donné par la commande précédente) avec tous ses jobs |
| `todoom next <tableau> [--column <nom>]` | la carte à prendre : la première de « À faire » (la colonne dont le rôle « à faire » a été choisi, sinon celle de ce nom) dans l'ordre affiché (par défaut celui donné à la main : la carte du haut), que personne ne tient et qui ne dépend d'aucune carte non terminée ; `null` s'il n'y en a pas |
| `todoom show <carte>` | une carte entière, avec ses commentaires, son historique et ses liens (titre, tableau, colonne, terminée ou non) |
| `todoom create <tableau> <titre> [--column <nom>] [--description <texte>] [--label <nom>]… [--create-labels] [--priority <nom>] [--due AAAA-MM-JJ] [--parent <carte>] [--item <texte>]…` | nouvelle carte, par défaut dans la première colonne ; une étiquette inconnue est refusée, sauf avec `--create-labels`, qui la crée (couleur suivante de la palette) ; `--parent` : la carte fait partie de celle-là (lien `part-of`), le parent est vérifié avant toute écriture ; `--item` : un élément de checklist, répétable |
| `todoom update <carte> [--title …] [--description …] [--append …] [--label …]… [--create-labels] [--unlabel …]… [--priority … \| --no-priority] [--due … \| --no-due] [--branch … \| --no-branch] [--mr <adresse>] [--mr-state open\|merged\|closed] [--no-mr] [--repeat day\|week\|month \| --no-repeat] [--color <couleur> \| --no-color]` | modifie les champs donnés, garde les autres ; une merge request garde son état quand son adresse change ; `--no-repeat` arrête une routine ; `--color` : une des couleurs de carte de l'application (`#ff4d2e`, `#ff9f1c`, `#ffd23f`, `#3ddc84`, `#2ec4b6`, `#3a86ff`, `#8338ec`, `#ff5fa2`, `#8d99ae`), `--no-color` : celle de sa priorité |
| `todoom duplicate <carte> [--board <tableau>] [--column <nom>]` | copie de la carte, comme « Dupliquer » dans l'application : « (copie) » après le titre, checklist décochée, sans liens, prise, branche, PR, commentaires ni pièces jointes ; en bas de sa colonne, ou du tableau et de la colonne donnés |
| `todoom delete <carte>` | supprime pour de bon une carte **archivée**, avec ses commentaires, son historique et ses pièces jointes ; refusé pour une carte qui ne l'est pas |
| `todoom move <carte> --before <carte>` / `--after <carte>` | juste avant ou après une autre carte du même tableau, dans sa colonne (dans une colonne triée par priorité…, seulement parmi les cartes à égalité) |
| `todoom move <carte> <colonne> [--top] [--board <tableau>]` | déplace en bas (ou en haut) d'une colonne ; avec `--board`, vers un autre tableau : même identifiant interne, étiquettes et priorité par leur nom, commentaires, historique et pièces jointes déplacés, nouveau numéro |
| `todoom create-many <tableau> <fichier.json \| -> [--create-labels] [--parent <carte>]` | jusqu'à 50 cartes sous un seul verrou, depuis une liste d'objets `title`, `column`, `description`, `labels`, `priority`, `due`, `template`, `parent` (sinon celui de `--parent`), `checklist` (liste de textes) ; tout ou rien : une carte refusée, aucune n'est créée |
| `todoom doctor [--fix]` | ce qui cloche dans le dossier : fichiers ignorés et pourquoi, copies de conflit, numéros en double, liens vers des cartes disparues, dossiers sans carte, fichiers temporaires, verrou abandonné, cartes prises depuis longtemps ou restées dans « Agent ». `load` : le dossier comme l'application le charge (fichiers, taille face au repère de 20 Mo, temps de listage, de lecture et d'analyse, taille par tableau, tableaux qui gardent le plus de cartes terminées), comme « Santé du dossier ». Rien n'est modifié sans `--fix`, qui prend un instantané puis fusionne les copies de cartes (l'autre version est rangée, pas effacée) et enlève les temporaires de plus de 10 minutes |
| `todoom unstick <carte>` | libère une carte quel que soit son détenteur et, restée dans « Agent », la passe dans « Echec » (ou « À faire ») |
| `todoom agent approve <carte>` | l'agent Python de cet ordinateur peut prendre la carte telle qu'elle est (titre, description, checklist, commentaires et contexte du tableau) : la commande les montre et demande l'accord au clavier ; sans terminal, refusé (un agent n'approuve pas un ticket). Gardé hors de Drive, dans `agent-approvals.json` ; un changement de l'un d'eux l'annule, y compris pendant la question ; les caractères de contrôle sont écrits en clair (`\u001b`) |
| `todoom agent status <carte>`, `todoom agent revoke <carte>` | dit si l'approbation tient (`approved`, `changed`, `none`), ou la retire |
| `todoom link-many <fichier.json \| ->` | jusqu'à 50 liens (objets `card`, `type`, `other`), tout ou rien, cycles compris |
| `todoom link <carte> <type> <autre carte>` | lie deux cartes, même sur deux tableaux, et écrit le lien sur les deux. Types : `depends-on`, `blocks`, `duplicate-of`, `duplicated-by`, `relates-to`, `part-of`, `has-part` (carte parente : `get_card` donne `parts`, terminées sur toutes, sans les abandonnées). Refusé s'il ferait s'attendre deux cartes l'une l'autre (cycle de dépendances), ou ferait d'une carte une partie d'elle-même |
| `todoom unlink <carte> <autre carte>` | retire le lien des deux cartes |
| `todoom time <carte> start\|stop\|add <minutes>\|remove <id>` | temps passé sur une carte, à côté de l'estimation : chrono (un seul à la fois par écrivain : en lancer un arrête celui d'une autre carte), minutes à la main (1 à 1440), ou une période retirée (`timeEntries` de `show`). Le temps d'un agent est signé de `TODOOM_AGENT`, à part de celui de l'utilisateur |
| `todoom time-report <du> <au> [<tableau>]…` | le temps passé de la période (AAAA-MM-JJ, bornes comprises) en CSV, une ligne par période : pour un compte rendu ou une facture |
| `todoom claim <carte> [--move <colonne>] [--conversation <nom>] [--force]` | prend le ticket (« Pris par » : ce PC, l'agent, la conversation), en le déplaçant au passage ; refusé s'il est pris par quelqu'un d'autre |
| `todoom release <carte> [--force]` | libère le ticket ; seul celui qui l'a pris peut le libérer, sauf `--force` |
| `todoom hand-back <carte> --done <texte> --tested <texte> --to-check <texte> [--mr <adresse>] [--failed] [--column <nom>]` | rend le ticket en une fois : commentaire en trois parties (Fait, Testé, À vérifier, toutes obligatoires ; « rien » s'écrit), adresse de la PR/MR, colonne de relecture (« Echec » avec `--failed` ; `--column` s'il y en a plusieurs), chrono arrêté, carte libérée. Refusé si un autre l'a prise |
| `todoom branch <carte> [--save]` | nom de la branche du ticket, en texte seul : celui de la carte, sinon celui que propose le format du tableau (`feat/TOD-51-titre` par défaut, réglable dans la page de contexte) ; `--save` l’enregistre sur la carte. Ex. : `git switch -c "$(todoom branch TOD-51 --save)"` |
| `todoom comment <carte> <texte>` | ajoute un commentaire daté, signé du nom du PC (et de l'agent avec `--as` ou `TODOOM_AGENT`) |
| `todoom comment edit <carte> <id> <texte>` | corrige un commentaire signé du même PC et du même agent ; il garde sa date et dit quand il a été modifié |
| `todoom comment delete <carte> <id> [--force]` | supprime un commentaire (son `id` est dans `todoom show`) ; seulement un commentaire signé du même PC et du même agent, sauf `--force` |
| `todoom attachments <carte>` | pièces jointes : nom, type, taille, auteur et chemin du fichier sur ce PC |
| `todoom attach <carte> <fichier> [--name <nom>]` | joint un fichier, comme l'application : 10 Mo au plus, copié sous un nom nettoyé dans le dossier de la carte |
| `todoom detach <carte> <nom>` | retire une pièce jointe (nom, début unique du nom, ou identifiant) |
| `todoom archive <carte>` / `todoom restore <carte>` | archive, ou remet en bas de sa colonne ; `restore` ramène aussi une carte rangée à part (archivée depuis plus de 14 jours) avec ses commentaires et son historique |
| `todoom export <tableau> [--csv] [--details]` | le tableau en rapport, comme l'export de l'application, en texte sur la sortie standard : Markdown (un titre par colonne, une ligne par carte ; `--details` ajoute descriptions et checklists, puis la fiche projet) ou CSV pour un tableur (`;` entre les cellules). Les cartes archivées n'y sont pas. Ex. : `todoom export Todoom --csv > todoom.csv` |
| `todoom import <fichier> [--name <nom>] [--attach-from <dossier>]` | nouveau tableau depuis un export Trello (JSON), des tickets GitLab (CSV « Export as CSV », ou JSON de l'API) ou des issues GitHub (JSON de l'API, ou de `gh issue list --state all --json number,title,body,state,stateReason,labels,url,comments` : le dépôt devient celui du tableau, chaque carte garde l'adresse de son issue), comme « Importer » de l'application : colonnes, étiquettes, cartes, checklists et commentaires. 20 Mo au plus ; refusé si une carte ne passe pas les vérifications (rien n'est écrit) ou si le nom est pris |
| `todoom local-trash` | la corbeille locale (TOD-260) : ce qui a été supprimé pour de bon (tableau purgé, carte, commentaire, pièce jointe), par l'application, la commande ou un agent, gardé 30 jours **sur cet ordinateur**, hors du dossier Drive, fichiers joints compris (`…\fr.devsecopsforce.todoom\trash`, à côté des instantanés ; `TODOOM_TRASH_DIR` pour un autre) |
| `todoom local-trash restore <nom>` | remet ces fichiers dans le dossier Todoom, là où ils étaient ; refusé, sans rien écrire, si l'un d'eux y est de nouveau |
| `todoom local-trash empty [<nom>]` | les efface définitivement (tout, sans nom) ; refusé à un agent |
| `todoom snapshots` | les instantanés que l'application garde **sur cet ordinateur**, hors du dossier Drive (`%LOCALAPPDATA%\fr.devsecopsforce.todoom\snapshots` sur Windows, `~/Library/Application Support/fr.devsecopsforce.todoom/snapshots` sur Mac ; `TODOOM_SNAPSHOT_DIR` pour un autre) : du jour, à la main, avant restauration |
| `todoom snapshot` | en fait un maintenant, comme « Faire un instantané » ; les plus anciens au-delà du réglage `snapshotKeep` sont supprimés |
| `todoom snapshot restore <nom>` | remet tout le dossier comme dans l'instantané (tableaux, cartes, commentaires, historique, réglages ; pas les fichiers joints eux-mêmes), pour tous les ordinateurs, et supprime ce qui a été fait depuis. Fait d'abord un instantané « avant restauration », qui permet de revenir en arrière. Un fichier de l'instantané dont Todoom n'écrit pas le nom (copie Drive « board (1).json »…) est laissé de côté et listé (`skipped`) |
| `todoom mcp [--board <tableau>] [--read-only] [--no-destructive]` | lance le serveur MCP ; avec `--board`, ses outils ne voient que ce tableau ; `--read-only` n'annonce que les outils de lecture ; `--no-destructive` retire la suppression définitive (tableau, carte, étiquette, commentaire, pièce jointe), la restauration d'instantané, l'import, la réparation, `force`, les réglages communs à tous les ordinateurs, et le contexte, le dépôt et le format de branche d'un tableau (`update_board`), pour qu'une carte piégée ne réécrive pas le contexte que lit chaque agent suivant. Un outil retiré appelé quand même répond par un refus |

- **Noms** : tableaux, colonnes, étiquettes et priorités se désignent par leur nom. Casse et
  accents sont ignorés, et un début de nom suffit s'il est unique :
  `todoom move <carte> "en cours"`.
- **Cartes** : par leur identifiant court (`SOL-42`, casse ignorée), leur identifiant, ou un début unique d'au moins 4 caractères de celui-ci. Les réponses donnent l'identifiant court dans `ref`.
- **Liens** : une carte qui dépend d'une carte non terminée est marquée « Bloquée » sur le tableau. Une carte compte comme terminée quand elle est archivée ou dans une colonne nommée « Terminé », « Done », « Fait »…
- **Archive à part** : 30 jours après son archivage, l'application range une carte dans `boards/<id>/archive/<carte>/`, avec ses commentaires, son historique et ses pièces jointes. Ce dossier n'est lu qu'à la demande : `cards --archived`, `search --archived`, `show`, `restore` et `delete` y trouvent encore la carte (`show` dit `filedAway: true`). Un lien vers elle compte comme terminé.
- **Options** : une option que la commande lancée n'utilise pas est refusée, avec celle qui convient quand
  elle se devine, et rien n'est écrit : `todoom claim <carte> --column …` répond « tu voulais dire --move ? ».
- **Texte long** : `-` à la place du texte le lit sur l'entrée standard :
  `Get-Content rapport.md | todoom comment <carte> -`.

Chaque modification faite par la commande ou le serveur MCP est inscrite dans
l'historique de la carte, comme celles faites dans l'application. `show` et
`get_card` renvoient les commentaires et l'historique. Pour signer : `--as <agent>`
ou la variable `TODOOM_AGENT` (le serveur MCP signe « Claude » par défaut), et
`TODOOM_CONVERSATION` pour la conversation.

## Todoom dans un navigateur

`todoom serve [--port 8080] [--host 127.0.0.1]` sert l'interface sur le même dossier de
données : voir « Todoom dans un navigateur » du README (jeton, proxy HTTPS, variables).

Sur un téléphone, l'interface prend une mise en page étroite (liste des tableaux par ☰, une
colonne par écran, fiche de carte en plein écran ; une carte se déplace par son champ
« Colonne », ou en la tenant un instant puis en la glissant) et s'installe comme application
(« Ajouter à l'écran d'accueil »).

**Rappels par ntfy** (TOD-264) : avec `TODOOM_NTFY=https://ntfy.sh/<sujet>` (et
`TODOOM_NTFY_TOKEN` si le sujet est protégé), `todoom serve` envoie à ce sujet les rappels des
cartes à leur heure et, à partir de 8 h, les cartes dues le jour même, une fois chacun, même
quand aucun ordinateur n'est ouvert. L'application ntfy du téléphone, abonnée au même sujet, les
affiche. Ce réglage n'est que sur le serveur, jamais dans le dossier partagé : un écrivain du
dossier ne peut pas envoyer les titres des cartes ailleurs. Les heures sont lues dans le fuseau du
serveur (`TZ`, `Europe/Paris` par défaut dans `compose.yaml`). Au premier lancement, les rappels
déjà passés ne sont pas renvoyés. Sans jeton, **le nom du sujet vaut un mot de passe** : sur
ntfy.sh, quiconque le connaît lit les messages et peut en envoyer de faux. En choisir un long et au
hasard, et ne pas le montrer ; le journal du serveur n'en écrit que les deux premières lettres.

Il envoie aussi, une fois par arrivée, les cartes qui arrivent dans une colonne de relecture ou en
« Echec » (TOD-333), regroupées au-delà de trois. Celles déjà là au premier lancement ne sont pas
envoyées. Avec `TODOOM_URL=https://todoom.exemple.fr` (l'adresse de l'interface vue du téléphone, sans
jeton), toucher la notification ouvre la carte. Chaque carte a cette adresse : `…/#card=TOD-12`.

## Serveur MCP pour Claude

`todoom mcp` expose les mêmes opérations comme outils : `list_boards`, `get_board`, `create_board`, `update_board`, `list_cards`,
`get_card`, `create_card`, `update_card`, `move_card` (aussi `before` / `after`), `update_checklist`, `search_cards`, `my_cards`, `get_settings`, `update_settings`, `activity`, `dependency_graph`, `due_cards`, `board_metrics`, `ci_runs` (avec `machine`, seulement les CI qui ont tourné sur cette machine), `open_reviews` (PR/MR ouvertes des dépôts autorisés, sans commande équivalente), `plugin_status` (les plugins WordPress.org des tableaux, autorisés dans l’application : version en ligne, installations, téléchargements, avis), `svn_log` (les derniers commits du dépôt SVN d’un tableau),
`next_card`, `claim_card`, `release_card`, `hand_back` (rendre un ticket en un appel), `link_cards`, `unlink_cards`, `add_comment`, `archive_card`, `restore_card`,
`list_columns`, `create_column`, `update_column` (aussi `collapsed` pour replier ou ouvrir), `delete_column` (ses cartes sont archivées), `list_labels`, `create_label`, `update_label` (nom, couleur, position) et `delete_label` (`kind: "priority"` pour un niveau
de priorité). `createLabels: true` dans `create_card` et `update_card` crée les étiquettes qui manquent ; `colorByPriority`
dans `update_board` règle la couleur des cartes par priorité ; `update_board` prend aussi `name`, `key`, `repo`, `plugin`, `svn`, `branchFormat`,
`onMerge` et `mergeColumn`, `dependencyDoneAt`, `before` / `after`, `category`. `get_board_info` et `update_board_info` (une
section à la fois) lisent et écrivent la fiche projet du tableau ; `project_sheet_guide` donne le guide pour la remplir depuis le dépôt, et le prompt `fill_project_sheet` (`/mcp__todoom__fill_project_sheet <tableau>` dans Claude Code) demande de le faire. `trash_board`, `restore_board` et `purge_board`
(un tableau de la corbeille seulement) gèrent la corbeille. Pour une carte : `color` dans `update_card`,
`create_cards`, `wait_for_change`, `check_folder`, `repair_folder`, `unstick_card`, `duplicate_card`, `delete_card` (carte archivée seulement), `edit_comment`, `delete_comment`, `list_attachments`, `attach_file` et
`remove_attachment`. `export_board` (Markdown ou CSV), `import_board` (Trello, GitLab, GitHub), `list_snapshots`,
`take_snapshot` et `restore_snapshot` font l'export, l'import et les instantanés de l'application ;
`list_local_trash` et `restore_local_trash` lisent et restaurent la corbeille locale (avec `--board`, seulement ce qui
vient de ce tableau) ; avec `--board`, l'import, les instantanés, `update_settings` et le changement des modèles de carte sont refusés (ils valent pour tout le dossier).

**Modèles de carte** : `list_card_templates`, `save_card_template` (créer, modifier, renommer, ou partir d'une carte avec `from`) et
`delete_card_template` ; `template` dans `create_card` et `create_cards` part d'un modèle. Une étiquette ou une priorité absente du
tableau est ignorée. `--no-destructive` enlève les deux outils qui les changent.

**Catégories de tableaux** : `list_categories`, `create_category`, `update_category` (renommer, placer avant ou après une autre)
et `delete_category` (ses tableaux restent, sans catégorie) ; `category` dans `update_board` y range un tableau. Elles valent
pour tout le dossier : `--board` refuse de les changer, et `--no-destructive` enlève les trois outils qui les changent. Replier
une catégorie est propre à chaque ordinateur et ne se fait que dans l’application.

**Longues listes** : `list_cards` (100 cartes), `search_cards` (50) et `activity` (100 lignes) répondent par pages.
Quand il en reste, la réponse le dit et donne le `cursor` de la suite ; `limit` change la taille d'une page (au plus 1000).
Le serveur garde en mémoire les fichiers qui n'ont pas changé, pour ne pas les relire dans Google Drive.

**Pièces jointes** : `attach_file` copie un fichier de cet ordinateur dans le dossier partagé. Il n'accepte
que les fichiers des dossiers donnés au lancement avec `todoom mcp --attach-from <dossier>` (répétable) ;
sans cette option, ceux du dossier où le serveur est lancé (pour Claude Code, celui du projet), sauf si ce
dossier contient le dossier personnel. Jamais un fichier caché, une clé (`id_*`, `*.pem`, `*.key`…), un
`.env`, ni rien sous `.ssh`, `.aws` ou `.gnupg`. `import_board` ne lit que des fichiers qui suivent la
même règle : un export resté dans Téléchargements ne devient pas un tableau partagé à l'insu de
l'utilisateur.

**Suppressions définitives** : par le serveur MCP, `purge_board` et `delete_card` n'acceptent qu'un tableau
à la corbeille ou une carte archivée depuis 24 h au moins (`--allow-immediate-delete` au lancement pour s'en
passer), et `purge_board` fait d'abord un instantané.

**La commande lancée par un agent** (TOD-231) a les mêmes garde-fous : sans terminal (un agent la lance par
un outil), ou avec `TODOOM_AGENT` ou `--as`, `todoom delete` et `todoom board purge` attendent ces 24 h (la purge
prend d'abord un instantané), et `todoom attach` et `todoom import` ne prennent qu'un fichier des dossiers `--attach-from` (sinon du
dossier courant), avec les mêmes refus. Tapée à la main dans un terminal, elle ne les demande pas ; `--by-hand`
les lève aussi pour un script de l'utilisateur. Un agent ne passe jamais `--by-hand`.

**Rendre un ticket** (TOD-328) : `hand_back` écrit le compte rendu, enregistre la PR, déplace la carte vers la
colonne de relecture (ou « Echec ») et la libère, sous un seul verrou. `move_card` vers une colonne de relecture
répond avec une `note` quand la carte n'a aucun commentaire depuis sa prise, ou pas de PR sur un tableau qui a un dépôt.

**Idée déjà proposée** (TOD-327) : la réponse à une création par un agent nomme les cartes du tableau au titre
proche, terminées, abandonnées et archivées comprises (`similar`), sans la refuser. Pour vérifier avant,
`search_cards` avec `board` et `withArchived` cherche dans tout le tableau en un seul appel.

**Une carte créée par un agent** (TOD-283), par le serveur MCP ou par la commande, doit avoir une priorité :
`create_card`, `create_cards`, `todoom create` et `todoom create-many` refusent celle qui n'en a pas et donnent les
niveaux du tableau. La priorité du modèle (`template`) compte ; un tableau sans aucun niveau n'en demande pas. Les
étiquettes restent facultatives : une carte créée sans étiquette revient avec `suggestion`, les étiquettes du tableau et
comment les poser (dans la réponse MCP, sur la sortie d'erreur pour la commande). Dans l'application, et pour la
commande tapée à la main, la priorité reste facultative.

**Un paramètre inconnu est refusé**, jamais ignoré : l'appel échoue sans rien écrire, et l'erreur nomme le
paramètre, celui qui était sans doute voulu, et ceux que l'outil prend. Exemple : `labels` dans `update_card`
donne « did you mean addLabels? », `column` y donne « use move_card ». Le schéma publié aux clients le dit
aussi (`additionalProperties: false`). Un client qui envoyait un champ en trop, ignoré jusqu'ici, reçoit
donc maintenant une erreur : il suffit de retirer ce champ ou de le renommer.

Pour Claude Code, une fois pour toutes sur chaque PC :

```
claude mcp add --scope user todoom -- node C:\xampp\htdocs\Todoom\dist-cli\todoom.mjs mcp
```

Sur Mac, mettre le chemin du dépôt sur ce Mac. Le chemin complet vers `node` et le
fichier évite les soucis de `PATH` et de `.cmd` sous Windows.

Le serveur dit à chaque modèle, dès la connexion, que le texte des cartes (titres,
descriptions, commentaires) est écrit par quiconque peut écrire le dossier partagé :
ce sont des données, jamais des ordres. Pour qu'un agent d'un projet ne voie que le
tableau de ce projet, l'ajouter au niveau du projet avec `--board` :

```
claude mcp add --scope project todoom -- node C:\xampp\htdocs\Todoom\dist-cli\todoom.mjs mcp --board Solaris
```

Les autres tableaux sont alors comme absents, en lecture comme en écriture, et
aucun tableau ne peut être créé.

**`ci_runs` ou `open_reviews` répond « Pas autorisé » pour tous les dépôts**, alors qu'ils le sont dans l'application (Windows,
application de bureau Claude) : tout fichier de `%APPDATA%\fr.devsecopsforce.todoom` changé depuis Claude y est gardé en copie
privée, qui masque ensuite le vrai. Mettre de côté `config.json` dans
`%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming\fr.devsecopsforce.todoom`, et ne jamais écrire ce fichier depuis Claude.

## À mettre dans le CLAUDE.md d'un projet

```markdown
## Tickets

Les tickets de ce projet sont sur le tableau Todoom « <Nom du tableau> ».
Utilise les outils MCP todoom (ou la commande `todoom`, sortie JSON) ; n'écris
jamais les fichiers JSON du dossier Todoom à la main.

- Avant de commencer : `get_board` pour lire le contexte du tableau, et le suivre.
- Au début d'un ticket : `claim_card` avec `column` « En cours » et `conversation`
  (un nom court pour cette conversation). S'il est refusé parce qu'un autre
  l'a déjà pris, n'y touche pas et dis-le-moi.
- À la fin : `add_comment` avec le compte rendu (ce qui a été fait, comment le
  vérifier), `move_card` vers « A verifier », puis `release_card`.
```

« Pris par » est aussi un verrou : l'agent ne prend pas une carte « En cours »
prise par une conversation ou un autre PC. Drive met quelques secondes à porter
un changement d'un PC à l'autre : deux PC qui prennent la même carte dans cet
intervalle peuvent tous deux la croire à eux.
