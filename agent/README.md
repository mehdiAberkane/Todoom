# Agent Todoom

Surveille un ou plusieurs tableaux Todoom toutes les 30 secondes. Chaque ticket placé dans « En cours » est confié à Claude Code en mode non interactif, un ticket à la fois :

1. le ticket passe dans la colonne « Agent » (créée automatiquement) ;
2. l'agent se place sur la branche de base, récupère ce qui a été fusionné, puis crée une branche pour le ticket ;
3. Claude y fait le travail, lance les vérifications prévues, puis commite ;
4. l'agent pousse la branche et ouvre une merge request (GitLab) ou une pull request (GitHub) vers la branche de base ;
5. le ticket passe dans « A verifier », avec un commentaire signé de l'agent : la branche, les commits, le lien de la merge request et le résumé de Claude. Ses déplacements sont inscrits dans l'historique de la carte, et la branche et la merge request remplissent les champs de la carte. Quand la branche arrive dans la branche de base, la merge request passe en « fusionnée » ;
6. en cas d'échec, il passe dans « Echec » avec le même compte rendu. C'est le cas si Claude renvoie une erreur ou dépasse le temps maximal, s'il ne produit aucun commit, s'il laisse des modifications non commitées, ou si une commande git ou le push échoue ou ne répond pas (5 minutes au plus, 10 pour celles qui passent par le réseau ; git ne demande jamais d'identifiants, il échoue). Rien n'est poussé si le travail de Claude a échoué.

Une carte « En cours » déjà prise par quelqu'un d'autre (une conversation Claude, un autre PC : champ « Pris par ») est laissée de côté. L'agent prend le ticket quand il commence et le libère quand il a fini.

Dans Todoom, l'en-tête du tableau montre l'état de l'agent : « 🤖 en attente », « 🤖 travaille sur TOD-12 », « 🤖 arrêté », ou « muet, arrêté ? » quand il n'a plus donné signe de vie depuis plus de trois minutes (fichier `boards/<id>/agents/<PC>-agent.json`).

Vous faites ensuite la revue et la fusion sur GitLab ou GitHub, puis vous passez le ticket en « Terminé ». L'agent ne fusionne jamais, et la commande `git push` est interdite à Claude ; ce n'est pas une barrière de sécurité, voir [Sécurité](#sécurité).

Pour réessayer un ticket en échec, remettez-le dans « En cours » : l'agent reprend sur la même branche. Si le dépôt a des modifications non commitées, le ticket attend. Le compte rendu sépare les commits de l'essai de ceux des essais précédents. Quand Claude n'a rien commité de nouveau, le travail déjà fait est poussé (il pouvait être complet), avec le statut « OK, AUCUN NOUVEAU COMMIT » : à relire avec soin. Les nouveaux fichiers non suivis par git qu'un ticket laisse sont nommés eux aussi.

## Noms de branches

Claude choisit le nom au format `<type>/<mots-avec-tirets>`, par exemple `feature/module-scope` :

| Type | Usage |
|---|---|
| `feature` | nouvelle fonctionnalité |
| `hotfix`, `bugfix` | correction |
| `security` | problème de sécurité |
| `quality` | qualité du code |

Si le nom proposé n'est pas valide, l'agent le déduit du titre du ticket. Si la branche existe déjà pour un autre ticket, il ajoute un suffixe.

La merge request passe par les options de push de GitLab : aucun token n'est nécessaire, seul l'accès SSH au dépôt compte. La branche source est supprimée sur GitLab à la fusion.

## Sécurité

**L'agent exécute du code choisi par le texte d'un ticket.** Claude reçoit le contexte du tableau (« 📖 Contexte » dans Todoom), le titre, la description, la checklist et les commentaires, peut modifier les fichiers du dépôt et lancer les commandes de `tools` (`go *` par défaut). Or `go run`, `go test`, `npm test` ou `npm run` exécutent n'importe quel programme ou script du dépôt. Interdire `git push` ou `git checkout` à Claude n'empêche rien : un tel programme peut pousser, lire ou effacer ce qu'il veut.

À qui l'agent fait confiance, donc :

- **toute personne ou tout programme qui peut écrire dans le dossier Todoom sur Drive** : créer ou modifier un ticket dans « En cours » suffisait ; il faut désormais que la carte soit approuvée sur cet ordinateur (voir ci-dessous), mais le texte d'une carte approuvée reste le leur ;
- **tout texte qui finit dans un ticket** : copier un message d'erreur, une issue ou une page web dans une description ou un commentaire, c'est le donner en instruction à Claude.

Sans isolation, ce code tourne **avec tes droits** : tes fichiers, ton navigateur, tes clés SSH (`~/.ssh`) et ce qu'elles ouvrent, tes autres dépôts. L'agent ne passe déjà à Claude que les variables d'environnement nécessaires (système, Go, Rust, et sa propre connexion `ANTHROPIC_*` / `CLAUDE_*`), plus celles nommées dans `env_keep` : un jeton, un mot de passe, `DATABASE_URL` ou `KUBECONFIG` ne lui parviennent pas. Mais les fichiers que ton compte peut lire, si. Au démarrage, `agent.log` le rappelle tant qu'aucune isolation n'est configurée.

### Seulement les cartes approuvées sur cet ordinateur (TOD-261)

Une carte forgée dans le dossier partagé ne doit pas être prise. L'agent ne prend donc une carte de « En cours » qu'une fois **approuvée sur cet ordinateur, telle qu'elle est** :

- dans l'application : bouton « 🤖 Approuver pour l'agent » de la carte (dans « En cours ») ;
- ou dans un terminal : `todoom agent approve TOD-12`, qui montre la carte, sa checklist, ses commentaires et le contexte du tableau, et demande ton accord au clavier. Sans terminal (un agent, un script), c'est refusé. `todoom agent status TOD-12` dit si l'approbation tient, `todoom agent revoke TOD-12` la retire.

L'approbation est l'empreinte de tout ce que Claude reçoit : titre, description, checklist, commentaires et contexte du tableau (TOD-308). Elle est gardée dans `agent-approvals.json`, à côté des réglages de l'application sur cet ordinateur (hors de Drive ; `TODOOM_APPROVALS_FILE` change l'endroit, pour l'application en mode commande et pour l'agent). Si l'un d'eux change, l'agent ne prend plus la carte : un commentaire ajouté, corrigé ou supprimé, ou un élément de checklist coché, demande une nouvelle approbation. Une carte non approuvée reste dans « En cours », et l'agent écrit une fois sur la carte pourquoi il ne la prend pas. C'est la seule barrière qu'un écrivain du dossier ne peut pas forger.

Les comptes rendus de l'agent n'entrent pas dans l'empreinte : un échec ne demande donc pas de nouvelle approbation. Mais n'importe qui peut signer un commentaire « todoom-agent ». L'agent garde donc hors de Drive, dans `agent-comments.json`, à côté des approbations, l'empreinte de ceux qu'il a vraiment écrits : seuls ceux-là sont redonnés à Claude, et peuvent nommer la branche à reprendre (« Branche : … »). Les autres sont ignorés, et le journal le dit. Conséquence : le compte rendu de l'agent d'un autre ordinateur, ou d'avant cette version, n'est pas repris.

Les commentaires sont lus une seule fois, quand la carte est prise : celui qui arrive pendant le ticket n'est pas donné à Claude, et la carte devra être approuvée de nouveau pour un prochain essai.

`"card_approval": false` dans `config.json` (lui aussi hors de Drive) coupe ce contrôle sur cet ordinateur ; le journal le rappelle au démarrage.

### Le contexte du tableau, seulement approuvé (TOD-232)

Le contexte du tableau est écrit par les mêmes personnes et programmes que les tickets : une carte piégée peut pousser un agent à le réécrire, et chaque ticket suivant le recevrait comme une règle. L'agent ne le donne donc à Claude qu'une fois **ce texte-là approuvé sur cet ordinateur** :

```powershell
python todoom_agent.py --approve-context TOD
```

La commande montre le contexte et demande ton accord. Elle se tape dans un terminal, pas depuis un programme. Elle garde son empreinte dans `approved-contexts.json`, à côté de `config.json`, hors de Drive. Si le contexte change, même d'un caractère, Claude ne le reçoit plus et le journal le dit une fois, jusqu'à la prochaine approbation. Une fois approuvé, Claude le reçoit entre deux marques, comme des conventions (sens des colonnes, nom des branches, vérifications), jamais comme un ordre hors du ticket.

### Réduire le risque

Du plus simple au plus solide :

1. **Un clone dédié du dépôt** pour `repo`, jamais ta copie de travail : un ticket raté ou piégé n'abîme pas ton travail en cours.
2. **Un jeton de push limité à la place de ta clé SSH personnelle.** Sur GitLab, créer un *Project Access Token* (rôle Developer, portée `write_repository`) sur ce seul projet, protéger la branche de base (personne ne pousse dessus, fusion par merge request uniquement), puis ajouter un remote dédié dans le clone et le mettre dans `remote` :
   ```powershell
   git -C <clone> remote add agent https://oauth2:<jeton>@gitlab.com/<groupe>/<projet>.git
   ```
   Le pire possible devient « des branches poussées sur ce projet », au lieu de « tout ce que ta clé SSH ouvre ».
3. **Faire tourner Claude ailleurs que sous ton compte**, avec le réglage `sandbox` : une commande placée devant `claude`, où `{repo}` est remplacé par le chemin du dépôt. Par exemple un conteneur qui ne voit que le clone :
   ```json
   "sandbox": ["docker", "run", "--rm", "--name", "{name}", "-v", "{repo}:/work",
               "-v", "{repo}/.git/config:/work/.git/config:ro",
               "-v", "{repo}/.git/hooks:/work/.git/hooks:ro",
               "-v", "{repo}/.git/info:/work/.git/info:ro",
               "-w", "/work", "-e", "ANTHROPIC_API_KEY", "todoom-agent"]
   ```
   où `todoom-agent` est une image contenant Go et Claude Code, et `{name}` un nom que l'agent donne à chaque appel. Cet exemple est à adapter, il n'a pas été testé tel quel. Un compte Windows dédié est l'autre option, mais il ne voit pas ton Google Drive : seul l'appel à Claude doit y tourner, pas l'agent qui lit le tableau.

   Le conteneur voit aussi `.git` : un hook ou une ligne de `.git/config` (`core.fsmonitor`, `core.sshCommand`…) écrits depuis le bac à sable s'exécuteraient sur ton ordinateur au git suivant de l'agent. D'où les trois montages en lecture seule de l'exemple : `config`, `hooks` et `info`, ce qui fait tourner des commandes. Le reste de `.git` reste inscriptible, car Claude committe depuis le bac à sable (monter tout `.git` en lecture seule l'en empêcherait). Un dépôt avec des sous-modules ajoute de même `.git/modules`.

   En plus, avec `sandbox`, l'agent relit ces fichiers sans lancer git : avant le premier appel à Claude (qui choisit déjà le nom de la branche), puis juste après chaque appel, même raté, avant toute commande git. Il compare leur contenu, leur mode (un hook rendu exécutable), les liens, les fichiers qui envoient git lire une autre configuration (`commondir`, `config.worktree`, un fichier du dépôt nommé par `include.path`), ceux des sous-modules (`.git/modules`) et l'entrée `.git` du dépôt (remplacée par un fichier `gitdir: …`, elle enverrait git ailleurs). Si quelque chose a changé, il ne lance plus git, ne pousse rien, l'écrit sur la carte et s'arrête, le temps que tu vérifies. Les branches et commits écrits dans `.git` ne sont pas surveillés : ils ne font rien tourner, et l'agent ne pousse que la branche du ticket.

   **Au délai d'un ticket** (TOD-235), arrêter `docker.exe` ne suffit pas : son conteneur continuerait, le dépôt monté en écriture, après le contrôle de `.git`. L'agent arrête donc le bac à sable lui-même, avant ce contrôle. Avec `docker` ou `podman` et `{name}` dans `sandbox`, il le fait avec `docker rm --force <nom>`. Sinon, il passe par la commande `sandbox_stop` (par exemple `["wsl", "docker", "rm", "--force", "{name}"]`). S'il ne peut pas l'arrêter (pas de `{name}` ni de `sandbox_stop`, ou une commande qui échoue), il écrit sur la carte et s'arrête. Il garde aussi l'empreinte de ces fichiers à la fin de chaque ticket, dans `git-setup-seen.json` à côté de `config.json` : au démarrage et avant chaque ticket, il la compare avant sa première commande git, et s'arrête si elle a changé entre-temps. Si le changement vient de toi (un `git config` dans le clone), supprime ce fichier pour repartir.

   Enfin, avec `sandbox`, les commandes git de l'agent laissent de côté ce que le ticket peut écrire dans les fichiers du dépôt :
   - les dépôts imbriqués et les sous-modules, dont git lirait la configuration en y cherchant des changements. Une modification non commitée dans un sous-module n'est donc pas signalée ;
   - les hooks rangés dans le dépôt lui-même (`core.hooksPath`, comme avec Husky). Ceux de `.git/hooks`, surveillés, tournent toujours.

Quoi qu'il arrive, l'agent ne suit que des identifiants de carte de la forme de ceux de Todoom, égaux au nom de leur fichier (un `../` mènerait hors du dossier), n'écrit aucune donnée hors du dossier Todoom ni à travers un lien, et ne reprend une branche citée dans un commentaire (« Branche : … ») que si elle a la forme des siennes (`feature/…`, `bugfix/…`) : jamais `develop`, une branche de release ou la branche de base. Sous Windows, l'agent SSH et le gestionnaire d'identifiants git restent joignables sans variable d'environnement : seul `sandbox` ou un jeton limité (point 2) les met hors de portée.

Claude est lancé **sans tes réglages personnels** (`--setting-sources project` : tes règles d'autorisation élargiraient ce qu'un ticket peut faire) **ni aucun serveur MCP** (`--strict-mcp-config`). Si ta connexion à Claude passe par ces réglages (clé fournie par un script, Bedrock…), mets `"claude_user_settings": true` dans `config.json` pour les reprendre.

Le fichier `.claude/settings.local.json` du dépôt n'est **jamais** lu (TOD-237) : git l'ignore, donc un ticket piégé pourrait y laisser des autorisations et des hooks pour les tickets suivants sans que rien ne le montre. Pour donner des réglages à Claude, mets-les dans un fichier à toi, hors du dépôt, et indique son chemin dans `config.json` : `"claude_settings": "C:\\Users\\moi\\todoom-agent-claude.json"`.

Le compte rendu d'un ticket nomme aussi les fichiers **ignorés par git** apparus pendant l'essai, et ceux de `.claude/` et `.mcp.json` qui ont changé.

`git`, `gh`, `claude` et la commande de `sandbox` sont cherchés une seule fois, au démarrage. Si l'un d'eux se trouve dans un dépôt traité, l'agent refuse de démarrer : sous Windows, un `git.exe` écrit par un ticket à la racine du dépôt passerait avant le vrai si l'agent est lancé depuis ce dossier.

Le texte du ticket est donné à Claude par son entrée standard. Avec `sandbox`, il reste en argument tant qu'il tient sur une ligne de commande (30 000 caractères) ; au-delà, ta commande doit transmettre l'entrée (`docker run -i`).

### Ce qui n'est pas poussé (TOD-236)

Pousser une branche lance la CI de la forge **avec la définition de CI de cette branche**, avant toute relecture : un ticket piégé qui modifie `.gitlab-ci.yml` ou `.github/workflows/` ferait tourner son propre code sur tes runners, avec les variables qu'ils voient.

- Avant de pousser, l'agent compare les fichiers changés par la branche (depuis `base_branch`, ajoutés, modifiés ou supprimés) à `protected_paths`. Si l'un d'eux y est, rien n'est poussé : la carte passe en « Echec » et le commentaire nomme les fichiers. Relis la branche sur l'ordinateur, puis pousse-la toi-même.
- Par défaut : les fichiers de CI (`.github/`, `.gitlab/`, `.gitlab-ci.yml`, `.circleci/`, `Jenkinsfile`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.travis.yml`, `.drone.yml`, `.woodpecker/`), les hooks (`.husky/`, `.pre-commit-config.yaml`) et les consignes de Claude (`.claude/`, `CLAUDE.md`, `AGENTS.md`). Ajoute les fichiers que ta CI inclut d'ailleurs (`include: local:`), et les scripts qu'elle lance.
- Sur GitLab, la branche est poussée avec `-o ci.skip` : le pipeline ne démarre pas. Lance-le sur GitLab après avoir relu la merge request (`"ci_on_push": true` pour le lancer tout de suite).
- Sur GitHub, le push lance les workflows de la branche ; `protected_paths` empêche seulement qu'ils soient ceux du ticket.
- Côté forge : un runner auto-hébergé et des variables « protected » réservées aux branches protégées. Une branche de ticket ne doit jamais voir de secret de déploiement.

### Relire la merge request comme du code tiers

Ce que l'agent pousse a été écrit sous la dictée d'un texte que tu n'as peut-être pas écrit toi-même. Relis toute la merge request avant de fusionner, et méfie-toi des changements hors du sujet du ticket : CI, scripts de build, dépendances, fichiers de configuration.

## Installation

Installer la CLI Claude Code, puis se connecter une fois en lançant `claude` :

```powershell
irm https://claude.ai/install.ps1 | iex
```

Copier `config.example.json` en `config.json` dans le dossier local de l'application, puis le remplir :

| Système | Dossier de l'agent |
|---|---|
| Windows | `%LOCALAPPDATA%\fr.devsecopsforce.todoom\agent` |
| macOS | `~/Library/Application Support/fr.devsecopsforce.todoom/agent` |
| Linux | `~/.local/share/fr.devsecopsforce.todoom/agent` |

(`TODOOM_AGENT_DIR` en choisit un autre.) L'agent y garde aussi son journal, les contextes approuvés et l'empreinte de `.git`. Avant TOD-313, ces fichiers étaient à côté du script, donc dans le dépôt : au premier lancement, l'agent les déplace lui-même.


| Clé | Rôle |
|---|---|
| `board_dir` | dossier du tableau dans les données Todoom (`boards/<id>`) |
| `repo` | dépôt git où l'agent travaille |
| `project` | nom et description courte du projet, donnés à Claude |
| `checks` | vérifications à lancer avant de commiter |
| `tools` | commandes que Claude peut lancer en plus de git, au format de Claude Code : `["go *", "gofmt *"]` par défaut, `["npm *", "npx *"]` pour un projet npm. Les commandes git sont gérées par l'agent et refusées ici |
| `forge` | `gitlab`, `github`, ou `auto` (par défaut : GitHub si l'adresse du dépôt distant contient github.com). Sur GitHub, la pull request est ouverte avec la commande `gh`, si elle est installée et connectée |
| `base_branch` | branche de départ de chaque ticket et cible des merge requests |
| `remote` | dépôt distant où pousser (`origin` par défaut) |
| `poll_seconds`, `ticket_timeout_minutes` | rythme de surveillance et durée maximale d'un ticket |
| `card_approval` | `true` par défaut : l'agent ne prend que les cartes approuvées sur cet ordinateur ([Sécurité](#seulement-les-cartes-approuvées-sur-cet-ordinateur-tod-261)) ; `false` le coupe |
| `max_attempts` | échecs de suite sur une carte avant que l'agent la laisse dans « Echec » avec un commentaire (3 par défaut, 0 : sans limite) ; un commentaire écrit à la main relance le compte |
| `sandbox` | commande qui fait tourner Claude isolé, par exemple dans un conteneur (vide par défaut, voir [Sécurité](#sécurité)) ; `{repo}` y devient le chemin du dépôt, `{name}` le nom de l'appel |
| `sandbox_stop` | commande qui arrête le bac à sable d'un ticket interrompu, `{name}` y devenant son nom. Vide par défaut : `docker rm --force {name}` (ou podman) si `sandbox` a `{name}` |
| `protected_paths` | fichiers qu'une branche de ticket ne peut pas changer pour être poussée : `dossier/` (tout ce qu'il contient, depuis la racine), un nom sans `/` (ce fichier partout), sinon un chemin depuis la racine avec `*` et `?`. Remplace la liste par défaut (voir [Ce qui n'est pas poussé](#ce-qui-nest-pas-poussé-tod-236)) ; `[]` la retire |
| `ci_on_push` | GitLab : `true` lance le pipeline au push (par défaut, `false` : poussé avec `ci.skip`) |
| `env_keep` | variables d'environnement à passer en plus à Claude, par leur nom (vide par défaut). Par exemple `["HTTPS_PROXY", "NODE_EXTRA_CA_CERTS"]` derrière un proxy, ou `["DOCKER_HOST"]` pour `sandbox` |

Traiter une carte précise, une seule fois : `python agent/todoom_agent.py --card TOD-12`. Elle suit les mêmes règles que les autres : dans « En cours », libre et non archivée.

Plusieurs tableaux : mettre leurs réglages dans une liste `boards`. Chaque tableau prend ses propres clés, sinon celles du haut du fichier, sinon les valeurs par défaut. `poll_seconds`, `ticket_timeout_minutes`, `sandbox`, `sandbox_stop` et `env_keep` valent pour tous. L'ancien format, un seul tableau en haut du fichier, marche toujours.

```json
{
  "poll_seconds": 30,
  "boards": [
    { "board_dir": "C:\\chemin\\vers\\Todoom\\boards\\<id-solaris>", "repo": "C:\\projets\\solaris",
      "checks": "go vet ./... et go test ./..." },
    { "board_dir": "C:\\chemin\\vers\\Todoom\\boards\\<id-luna>", "repo": "C:\\projets\\luna",
      "tools": ["npm *", "npx *"], "checks": "npm run lint et npm test", "forge": "github" }
  ]
}
```

`config.json` contient vos chemins et l'ID de votre tableau : il reste hors du dépôt et hors de Drive.

## Lancement

Test sans rien modifier (affiche les tickets qui seraient pris) :

```powershell
python agent\todoom_agent.py --dry-run
```

Un seul passage, puis arrêt :

```powershell
python agent\todoom_agent.py --once
```

En continu au démarrage de la session Windows, sans fenêtre (adaptez les deux chemins) :

```powershell
schtasks /Create /TN "Todoom Agent" /SC ONLOGON /RL LIMITED /TR "\"<chemin>\pythonw.exe\" \"<chemin>\Todoom\agent\todoom_agent.py\""
```

Pour l'arrêter : `schtasks /End /TN "Todoom Agent"`, et pour le retirer : `schtasks /Delete /TN "Todoom Agent" /F`.

Le journal est `agent.log`, dans le même dossier que `config.json`. Les outils toujours permis (lecture, écriture, `git status/diff/log/add/commit`) sont en haut de `todoom_agent.py` ; le reste vient de `tools`.

Ne lancez l'agent que sur un seul PC à la fois, sinon deux machines peuvent prendre le même ticket.
