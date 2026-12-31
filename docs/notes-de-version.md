# Notes de version

Ce qui change pour l'utilisateur, version par version. La section « Prochaine
version » se remplit au fil des tickets ; `npm run release` lui donne le numéro
de la version, et la release GitHub la publie. L'application la montre avant
d'installer la mise à jour. Une version sans section garde la phrase habituelle.

## Prochaine version

- **Une mise à jour installe toujours la toute dernière version.** Au moment où tu cliques, Todoom regarde s'il en est sorti une plus récente que celle annoncée, et installe directement celle-là, même s'il y en a plusieurs d'écart. Il revérifie aussi quand tu reviens sur l'application après une demi-heure, pour annoncer la bonne version. Sans réponse de GitHub, il installe la version qu'il connaît déjà.
- **Les nouveautés de toutes les versions sautées.** Si tu as plusieurs versions de retard, Todoom montre avant d'installer ce qui change dans chacune, la plus récente d'abord, et plus seulement dans la dernière (10 versions au plus). Cela marche à partir de la mise à jour qui suivra celle-ci.
- **Page CI/CD : GitLab ne refuse plus de répondre (« HTTP 429 »).** GitLab limite le nombre de demandes par minute de ton compte, et la page en envoyait trop quand plusieurs CI tournaient. Elle les regroupe maintenant, ralentit d'elle-même quand la limite approche, et, si GitLab refuse quand même, elle le dit en clair, garde à l'écran ce qu'elle avait lu et réessaie dès que GitLab le permet, au lieu d'attendre 10 minutes.
- **Page CI/CD : les 5 dernières CI terminées au lieu de 15**, avec « Voir plus » pour les autres. Les échecs à corriger restent tous affichés. Le détail d'une CI réussie, et la machine qui l'a fait tourner, n'est lu que quand tu la déplies ou que tu filtres par machine.

## v0.41.0

- **Un voyant dit si Google Drive tourne, sous le nom Todoom.** Vert : Google Drive est ouvert et transporte tes cartes. Orange : il vient de s'arrêter, ou l'ordinateur n'a pas d'Internet. Rouge : il est arrêté depuis plusieurs minutes, tes changements ne partent plus et ceux des autres ordinateurs n'arrivent plus. Un clic explique la situation, permet de relancer Google Drive, et montre quand chacun de tes autres ordinateurs a été vu pour la dernière fois. Au rouge, une notification te prévient, une seule fois par coupure. Le voyant remplace « Synchronisé », en bas à gauche, qui restait vert même quand Google Drive était arrêté. Il ne sait pas si Google Drive est en pause ou déconnecté de ton compte : son icône, près de l'horloge, le dit. Un dossier de données hors de Google Drive affiche « Dossier local », sans alerte.
- **Un filtre actif sur un tableau se voit tout de suite.** L'en-tête du tableau passe au jaune, et un bandeau dit combien de cartes sont cachées, par quel filtre, avec « Tout afficher » pour les retrouver toutes d'un clic. Chaque colonne concernée affiche « 7 / 10 », et une colonne vidée par le filtre le dit au lieu de paraître vide. Un filtre qui portait sur une étiquette supprimée depuis, et cachait tout sans rien montrer, est signalé lui aussi.

## v0.40.0

- **Un seul interrupteur pour toutes les notifications**, en haut de Paramètres › Notifications. Coupé, plus rien ne s'affiche sur cet ordinateur : ni les cartes, ni les rappels, ni les PR/MR, ni les CI, ni les releases ; celles déjà affichées se ferment. Dessous, les cartes d'un côté, les PR/MR, CI et releases de l'autre, gardent leurs propres choix. Ce qui s'est passé pendant la coupure n'arrive pas d'un coup au rallumage : un rappel dont l'heure est passée entre-temps ne sonne plus. Si tu avais coupé « Afficher les notifications » pour ne garder que celles des PR/MR, rallume l'interrupteur et décoche seulement les cartes.
- **Couper les notifications sur un seul ordinateur marche vraiment.** Celles des cartes, des échéances et des rappels ne suivaient que les réglages partagés, et continuaient d'arriver.
- **Sous Linux, une faille d'un composant est corrigée** (`zbus`, RUSTSEC-2026-0724) : un autre programme de la session pouvait couper Todoom de D-Bus, et relancer l'application ne ramenait alors plus sa fenêtre. Tes cartes n'étaient pas concernées.

## v0.39.0

- **Page CI/CD : le filtre « En échec » ne montre plus que ce qui demande une intervention.** Les échecs déjà réglés ont leur propre choix dans le filtre, « Échecs déjà réglés », et la ligne qui les compte y mène. Un échec dont la CI est relancée sur la même branche est mis de côté dès le nouvel essai ; il revient si cet essai échoue ou est annulé. `todoom ci` et `ci_runs` suivent la même règle.
- **Un agent peut voir les PR/MR ouvertes de tous tes projets**, avec l'outil MCP `open_reviews` : celles des personnes et celles des robots à part, avec l'état de leur CI et la carte liée. Seulement pour les dépôts que tu as autorisés dans l'application ; rien n'y est fusionné ni approuvé.
- **Sur Mac, les notifications partent de nouveau toutes seules.** Elles pouvaient rester affichées et s'empiler, sans doute après un verrouillage de l'écran. Leur durée ne dépend plus de leur fenêtre, que macOS peut mettre en veille, et une souris oubliée dessus ne les retient plus au-delà d'une minute.
- **Les notifications ne remplissent plus l'écran.** Les 5 dernières sont affichées, les plus anciennes tiennent sur une ligne (« +25 autres notifications, dont 2 rappels ») qui les déplie d'un clic. « Tout fermer » les ferme toutes, rappels compris.
- **Page CI/CD : un mode compact, une ligne par CI.** Le bouton « ☰ Compact » réduit chaque CI à une ligne : projet, nom, barre, pourcentage, jobs faits, temps passé et restant ; pour un échec, ce qui est en cause. Un clic sur une ligne montre ses jobs. Le choix vaut pour cet ordinateur seulement : compact sur le petit écran, détaillé sur le grand.
- **Page CI/CD : savoir quelle machine fait tourner quoi.** Chaque CI et chaque job dit sa machine : un de tes ordinateurs, ou une machine prêtée par GitHub ou GitLab. Un filtre en haut de la page ne garde que les CI d'une machine, en cours et terminées. Les machines sont trouvées toutes seules ; plusieurs runners GitLab d'un même ordinateur n'en font qu'une. « Renommer » lui donne un nom à toi, partagé entre tes ordinateurs. Un job qui attend dit ce qu'il demande (« attend : mac »). `ci_runs` donne la même chose aux agents.

## v0.38.0

- **La page CI/CD ne montre plus les échecs déjà réglés.** Seul compte le dernier résultat d'une CI sur sa branche : un échec suivi d'une autre exécution, ou d'une PR/MR fusionnée ou fermée, disparaît de la liste. Une ligne dit combien sont masqués et les montre d'un clic. Une CI arrêtée parce qu'aucune machine n'était disponible n'est plus présentée comme un échec du code : elle est « à relancer ». `todoom ci` et `ci_runs` suivent la même règle (`settledFailures` compte ceux qui sont laissés de côté).
- **Une frise des jobs, comme dans Jenkins.** Sous chaque CI en cours ou en échec, une case par job : son nom, son état, sa durée, groupés par phase sur GitLab, avec ceux encore à venir. Un clic sur une case montre ses étapes. Les étapes que GitHub ajoute de lui-même (« Set up job », « Post Run… ») sont repliées, sauf en cas d'échec.
- **Une CI qui attend une approbation le dit.** Elle n'est plus montrée comme en cours avec un temps restant : elle est à part, avec le job et l'environnement concernés et un bouton vers GitHub, et la page dit si c'est à toi de la donner. Todoom n'approuve rien lui-même. `todoom ci` et `ci_runs` la donnent dans `toApprove`.

## v0.37.0

- **Une page CI/CD**, dans le menu de gauche : ce qui tourne en ce moment dans les dépôts GitHub et GitLab de tous tes tableaux. Chaque CI montre où elle en est, ses jobs terminés sur le total et le temps passé, qui avance à l'écran. Dépliée, elle liste ses jobs, avec leurs étapes sur GitHub et par phase sur GitLab (qui ne donne pas les étapes). La page se lit par gh et glab, seulement pour les dépôts autorisés sur l'ordinateur et tant qu'elle est affichée : toutes les 15 secondes là où une CI tourne, chaque minute ailleurs. Rien ne s'y relance ni ne s'y annule.
- **Le temps qu'il reste à une CI.** La page CI/CD donne la durée habituelle de chaque CI, job et étape (la médiane des cinq dernières exécutions réussies) et estime le temps restant, en comptant une seule fois les jobs qui tournent en même temps. L'attente d'une machine est montrée à part du travail. Les jobs que GitHub n'annonce pas encore sont listés comme estimés. Ce qui dépasse nettement l'habitude est signalé. Sans exécution passée, la page le dit au lieu d'inventer.
- **Les dernières CI terminées**, sous celles en cours : résultat, branche ou tag, durée, date. Les échecs de la semaine que personne n'a corrigés viennent en premier, avec le job et l'étape en cause ; une réussite de la même CI sur la même branche les fait descendre. Filtre par projet et par résultat.
- La commande `todoom ci` et l'outil MCP `ci_runs` donnent la même chose à un script ou à un agent : CI en cours, temps restant, échecs à corriger, dernières terminées. Seulement pour les dépôts que tu as autorisés dans l'application ; rien n'y est relancé.

## v0.36.0

- La page Métriques donne le nombre total de cartes de chaque tableau (colonne « Total » du tableau par tableau) : terminées et abandonnées comprises, sans les archivées.
- La commande `todoom` refuse une option que la commande lancée n'utilise pas, au lieu de l'ignorer : `todoom claim TOD-12 --column "En cours"` prenait la carte sans la déplacer. Le message nomme l'option, propose la bonne (`--move`) et liste celles qui existent ; rien n'est écrit.
- Un agent qui crée une carte (serveur MCP ou commande `todoom`) doit lui donner une priorité : sans elle, la carte est refusée avec les niveaux du tableau. Sans étiquette, la réponse lui propose celles du tableau. Dans l'application, et quand tu tapes la commande toi-même, rien ne change.

## v0.35.1

- **Les catégories se glissent dans la liste de gauche.** Prends une catégorie par son nom et dépose-la plus haut ou plus bas, avec ses tableaux ; l'ordre vaut pour tous tes ordinateurs. Au clavier : Espace, les flèches, puis Espace. Les tableaux sans catégorie restent en tête de liste.
- **Le dossier Todoom a une seule limite de taille : 200 Mo de données.** Au-delà, il n'est plus chargé (avant : 500 Mo) et son instantané est refusé avec un message qui dit combien il pèse. Tout dossier qui se charge peut donc être sauvegardé et restauré. Ton dossier pèse quelques Mo.
- Carte parente : une carte peut en regrouper d'autres sous un même but (lien « Contient » / « Fait partie de », même sur deux tableaux). Elle montre combien sont terminées, sur la carte du tableau (▣ 3/5) et dans sa fenêtre, d'où un bouton ne montre qu'elles sur le tableau. La commande et le serveur MCP savent aussi les créer, les lier et les filtrer.
- Temps passé par carte : un chrono à lancer et arrêter dans la fenêtre d'une carte (un seul à la fois), ou des minutes ajoutées à la main. La carte montre le temps passé à côté de l'estimation (en rouge au-delà). La page Métriques donne l'écart moyen à l'estimation, par tableau et par étiquette, et exporte le temps d'une période en CSV. Les agents notent le leur par la commande (todoom time) ou le serveur MCP, à part du tien.
- Journal des conflits : quand deux écritures se croisent, Todoom garde ta version et note désormais ce qu'il a écarté (champ par champ, élément de checklist compris), comme les annulations refusées. Un compteur dans la barre de gauche l'ouvre ; la valeur écartée s'y reprend en un clic, et les copies de conflit Drive d'une carte s'y comparent champ par champ. Le journal reste sur l'ordinateur.
- Santé du dossier montre le dernier chargement : fichiers et taille envoyés à la page, temps de lecture et d'affichage (avec les repères de 20 Mo et 100 ms), temps de listage et de lecture sur le disque, la taille par tableau et son évolution sur 7 et 30 jours, et les tableaux qui gardent le plus de cartes terminées. todoom doctor et check_folder donnent les mêmes chiffres.
- Import depuis GitHub Issues : le JSON de l'API ou de gh issue list --json donne un tableau, avec les étiquettes (et leurs couleurs), les commentaires, l'état vers la colonne (fermée comme « not planned » : Abandonné) et, sur chaque carte, l'adresse de l'issue. Le dépôt devient celui du tableau. Par la commande aussi (todoom import).
- L'agent Python ne prend plus que les cartes approuvées sur son ordinateur, telles qu'elles sont : bouton « 🤖 Approuver pour l'agent » de la carte, ou todoom agent approve TOD-12 au clavier. Si le titre, la description ou le contexte du tableau changent, il faut approuver de nouveau ; une carte non approuvée reste dans « En cours » et l'agent dit pourquoi sur la carte. "card_approval": false dans la configuration de l'agent coupe ce contrôle.
- La commande todoom et son serveur MCP s'installent sans le dépôt : chaque release joint todoom.mjs (un seul fichier, à lancer avec node), avec son attestation de provenance. La commande prévient quand l'application de l'ordinateur est plus récente qu'elle.
- L'image Docker est publiée aussi pour arm64 (Raspberry Pi, NAS, Mac Apple Silicon).
- todoom serve envoie les rappels et les cartes dues du jour au téléphone par ntfy (TODOOM_NTFY), même quand aucun ordinateur n'est ouvert.
- Sur un téléphone, l'interface servie par todoom serve prend une mise en page étroite (liste des tableaux par ☰, une colonne par écran, fiche en plein écran) et s'installe comme application ; sur écran tactile, une carte se glisse après l'avoir tenue un instant.

## v0.34.0

- **Un nom de branche douteux n'est plus jamais rendu tel quel.** Une carte dont la branche contient un espace, commence par un tiret ou porte un caractère que le terminal interprète est lue comme une carte sans branche : `todoom branch`, l'application et les agents proposent alors le nom au format du tableau. Un tel nom est refusé à l'enregistrement.
- **La réparation du dossier n'efface plus tes propres fichiers `.tmp`.** `todoom doctor --fix` et l'outil `repair_folder` ne retirent que les restes d'écriture de Todoom, dans ses dossiers de données. Une pièce jointe nommée `export.tmp`, ou un fichier posé dans `lecture/` ou la boîte de réception, reste en place.
- **Todoom dans Docker s'arrête tout de suite et reste dans ses limites.** `docker compose down` ne prend plus dix secondes et ne coupe plus une écriture. Le conteneur a une limite de mémoire (1 Go) et de processus, et un mauvais mot de passe attend une seconde sa réponse. L'image publiée est analysée chaque semaine.
- **Un fichier lâché à côté d'une carte ne remplace plus Todoom dans la fenêtre**, et une image qui annonce plus de 8 000 pixels de côté (fond d'écran partagé, pièce jointe) n'est plus affichée : elle aurait pris plus d'un gigaoctet de mémoire.
- **Agent Python : un ticket piégé ne peut plus préparer le terrain pour les suivants.** Les réglages `.claude/settings.local.json` du dépôt ne sont plus lus ; tes propres réglages se donnent par `claude_settings` dans `config.json`. Le compte rendu nomme aussi les fichiers ignorés par git apparus pendant l'essai. L'agent refuse de démarrer si `git`, `gh` ou `claude` se trouve dans le dépôt qu'il traite.
- **Tu peux vérifier d'où vient un installeur.** Chaque version est publiée avec une attestation de provenance par fichier et un `SHA256SUMS` : `gh attestation verify <fichier> --repo mehdiAberkane/Todoom` confirme qu'il a été construit par ce dépôt.
- **L'agent Python marche sous Linux et sur Mac.** Il s'arrêtait à la première carte lue, faute de deux valeurs que Python n'a que sous Windows.
- **Un dépôt nommé par un tableau n'est lu qu'une fois autorisé sur l'ordinateur.** Todoom lit ses PR/MR avec ton compte GitHub ou GitLab : il te le demande maintenant la première fois, dans le panneau « ⑂ PR/MR ». Les dépôts déjà surveillés restent autorisés, et la liste se règle dans les paramètres. 40 dépôts au plus sont surveillés.
- **Relire le dossier Todoom prend cinq fois moins de temps** : ses sous-dossiers, un par carte, sont parcourus en parallèle (420 ms avant, 74 ms après, pour 6 400 fichiers). Le journal donne la durée de ce parcours, même quand rien n'a changé si elle dépasse 300 ms.
- **Un grand tableau s'ouvre plus de deux fois plus vite.** Une colonne terminée ou abandonnée montre ses 50 premières cartes, avec un bouton pour les suivantes ; son compteur reste le total. Les cartes hors de l'écran ne sont plus dessinées.
- **L'instantané quotidien ne passe plus par la fenêtre** : il est fait en arrière-plan, sans la bloquer ni garder quatre copies du dossier en mémoire. Son contenu ne change pas.
- **Le glisser au clavier est annoncé dans ta langue**, avec le titre de la carte et le nom de la colonne, au lieu d'un texte anglais avec des identifiants. En anglais, les refus de `todoom serve` s'affichent en anglais.
- **Image Docker : Node 22.24.0 et busybox à jour**, qui corrigent des failles connues de la 0.33.0. À récupérer avec `docker compose pull` une fois cette version sortie.
- **L'image de fond partagée a son propre fichier** dans le dossier Todoom : `settings.json` ne garde que son nom, et n'est plus relu ni réécrit avec l'image à chaque réglage partagé. L'application la déplace toute seule. Un ordinateur resté sur une version plus ancienne ne montre plus l'image partagée tant qu'il n'est pas mis à jour.
- **Plus de choses au clavier, et tout a un nom pour un lecteur d'écran.** Renommer un tableau, sa clé, une colonne ou une catégorie (Entrée ou F2), ouvrir une carte depuis « Activité » et « Métriques », déplier une colonne : sans souris. Chaque champ de la fiche, chaque couleur et le choix en cours sont annoncés, comme la ligne choisie dans la palette (Ctrl + K) et la recherche.
- **PR/MR lues plus vite, et moins souvent pour rien.** Quatre dépôts sont lus en même temps au lieu d'un seul, un dépôt calme ne suit plus le rythme de celui qui a une CI en cours, et ouvrir le panneau montre tout de suite la dernière réponse. Il dit « Vérifié il y a 2 min », avec « tout rafraîchir » pour relire tous les dépôts.
- **Tableau plus fluide, petites fenêtres plus légères.** Déplacer une carte ne redessine plus que les deux colonnes concernées. La fenêtre de capture charge 350 Ko au lieu de 795, la popup PR/MR à peine plus : chaque fenêtre et chaque page ne lit que sa partie, et une seule langue.

## v0.33.0

- **Après un changement de clé, les anciens identifiants mènent encore aux cartes.** Si un tableau passe de AS à TS, « AS-30 » écrit dans une description, un commentaire ou le contexte ouvre toujours TS-30 : dans la recherche, les mentions d'une carte, le filtre du tableau, la commande `todoom` et le serveur MCP. L'ancienne clé reste réservée à ce tableau : aucun autre ne peut la prendre, mais lui peut la reprendre.
- **Une corbeille locale garde 30 jours ce qui est supprimé pour de bon.** Un tableau effacé de la corbeille, une carte, un commentaire ou une pièce jointe supprimés par l'application, la commande `todoom` ou un agent sont d'abord copiés sur cet ordinateur, hors du dossier Drive, fichiers joints compris : les instantanés, eux, ne contiennent pas les pièces jointes. Paramètres › Corbeille locale les montre, les restaure ou vide la corbeille ; `todoom local-trash` et le serveur MCP les listent et les restaurent. Au-delà de 1 Go, les plus anciens partent d'abord.
- **Tu sais si tes instantanés sont bons.** Après chaque instantané, Todoom vérifie qu'une restauration l'accepterait, sans rien écrire. La date du dernier instantané valide est affichée en bas de la barre de gauche et dans Paramètres › Santé du dossier. Une alerte apparaît, avec la raison, si le dernier a échoué ou serait refusé, ou si rien de valide n'existe depuis 48 heures. `todoom doctor` et `check_folder` donnent la même information, et le nombre de pièces jointes, qui ne sont dans aucun instantané.
- **Le rôle choisi pour une colonne compte partout.** Sur un tableau dont les colonnes s'appellent « Prêt » et « Recette », la commande `todoom next` et l'outil `next_card` prennent les cartes de la colonne de rôle « à faire », et le résumé par projet de « Mon travail » compte celles en cours et à vérifier. Une colonne nommée « A verifier » mais de rôle « terminé » n'y compte plus comme à relire.
- **Un numéro de carte n'est plus réutilisé après un déplacement.** Quand la dernière carte d'un tableau (TOD-41) part vers un autre, la suivante prend TOD-42 : la branche, la PR et les textes qui citent TOD-41 ne désignent plus une autre carte.
- **La commande `todoom` et le serveur MCP répondent deux à quatre fois plus vite.** Sur un dossier de 1 700 cartes, la recherche passe de 1,6 à 0,8 seconde et l'activité de 2,7 à 0,7. `todoom watch` et `wait_for_change` répondent dès qu'une carte bouge, au lieu de regarder toutes les 5 secondes. Les pages suivantes d'une recherche viennent de la même recherche. Une recherche dans les archives trouve aussi les commentaires des cartes rangées à part.
- **Toutes les notifications passent par la petite fenêtre de Todoom.** Rappels, échéances du jour, tickets arrivés dans une colonne et idées de la boîte de réception s'affichent comme les PR/MR, en bas à droite de l'écran, même Todoom réduit. Un clic ouvre la carte. Un rappel reste affiché jusqu'à ce que tu le fermes. Elles n'apparaissent plus dans le centre de notifications de Windows, et ignorent « Ne pas déranger ».
- **L'application reste plus fluide quand des cartes changent.** Après le changement d'une carte, seul ce qui la concerne est relu et recalculé, au lieu de tous les tableaux.

## v0.32.2

- **Petit écran : l'en-tête du tableau ne prend plus la moitié de la hauteur.** Sur un écran de 13 pouces, les étiquettes du filtre s'empilaient en une colonne étroite au milieu de la barre d'outils et repoussaient les colonnes vers le bas. Elles passent maintenant à la ligne sur toute la largeur.
- **Les cartes terminées ne s'accumulent plus.** Un nouveau tableau archive seul les cartes restées 30 jours dans « Terminé » (réglage dans le menu de la colonne) : elles restent dans Archives et se restaurent. Pour les tableaux qui en gardent plus de 100, Paramètres › Santé du dossier propose de le faire, jamais d'office. Une carte archivée est aussi rangée à part après 14 jours au lieu de 30 : le dossier lu en continu reste plus petit.
- **Une écriture abandonnée n'est plus faite quand même.** Quand le déplacement d'une carte vers un autre tableau était refusé (changée ailleurs entre-temps), l'historique du déplacement pouvait s'écrire sur le tableau qu'elle n'a pas atteint. De même, un fichier d'un tableau supprimé pendant un enregistrement pouvait s'écrire.
- **La commande `todoom` lancée par un agent a les garde-fous du serveur MCP.** Sans terminal, ou signée par un agent (`TODOOM_AGENT`, `--as`), `todoom delete` et `todoom board purge` attendent 24 h après l'archivage ou la corbeille, et `todoom attach` ne joint qu'un fichier des dossiers autorisés. Tapée à la main, elle ne change pas ; `--by-hand` lève ces garde-fous pour tes scripts.
- **Agent Python : une branche qui change la CI n'est plus poussée.** Si un ticket modifie un fichier de CI (`.github/`, `.gitlab-ci.yml`…), des hooks ou les consignes de Claude (`CLAUDE.md`, `.claude/`), l'agent ne pousse rien, passe la carte en « Echec » et nomme les fichiers : le push aurait lancé cette CI avant ta relecture. La liste se règle avec `protected_paths` dans `agent/config.json`. Sur GitLab, la branche est poussée sans lancer le pipeline (`ci.skip`) : lance-le après avoir relu la merge request.
- **Le contexte d'un tableau n'est plus un ordre pour les agents.** Le serveur MCP dit qu'il donne les conventions du tableau (colonnes, branches, vérifications), écrites par les mêmes personnes que les cartes, et jamais une action hors du ticket ; en mode `--no-destructive`, il ne laisse plus changer le contexte, le dépôt ni le format de branche. L'agent Python ne donne le contexte à Claude qu'une fois ce texte-là approuvé sur l'ordinateur (`--approve-context`) : s'il change, il faut l'approuver de nouveau.
- **Agent Python : un conteneur interrompu est arrêté.** Quand un ticket dépasse son délai, l'agent arrête le conteneur de son bac à sable (avec `{name}` dans `sandbox`, ou la nouvelle clé `sandbox_stop`) avant de vérifier `.git`, et s'arrête s'il n'y arrive pas. Il vérifie aussi que la configuration git du dépôt n'a pas changé entre deux tickets, avant toute commande git.
- **Une clé de tableau n'est jamais à deux tableaux.** Si deux ordinateurs donnent la même clé à deux tableaux en même temps (ou si un fichier a été changé à la main), le plus ancien la garde et l'autre reçoit une nouvelle clé, la même sur tous les ordinateurs. « Vérifier le dossier » le signale entre-temps, et « TS-12 » mène toujours au même tableau. Un tableau restauré de la corbeille dont la clé a été prise entre-temps revient avec une nouvelle clé.

## v0.32.1

- **Instantanés toujours restaurables.** Un seul fichier au nom inattendu dans le dossier (une copie Drive « board (1).json »…) n'entre plus dans les instantanés, et ne rend plus tout un instantané impossible à restaurer : un instantané ancien qui en contient se restaure, et Todoom dit quels fichiers il a laissés de côté.
- **Réglages partagés jamais écrasés.** Une catégorie ou un modèle de carte créé sur un ordinateur n'est plus effacé par un réglage changé sur l'autre avant que Drive ait apporté le premier : les deux sont gardés. Et si `settings.json` est ignoré (⚠) ou pas encore téléchargé, Todoom refuse de l'écrire et le dit, au lieu de le remplacer par les réglages par défaut.
- **Ctrl+Z n'efface plus le travail d'un agent.** Après un glisser, si un agent ou un autre ordinateur a changé la carte, puis que Todoom y a écrit de lui-même (PR fusionnée, numéro…), annuler remettait la carte comme avant le glisser et effaçait la colonne, la branche et la PR de l'agent. L'annulation est maintenant refusée (« changée depuis »).
- **Une description bizarre ne fige plus l'application.** Une ligne « ```` » ou « ``` texte » faisait tourner l'affichage d'une carte sans fin, et de longs crochets « [[[[ » le ralentissaient beaucoup (même chose pour la copie de lecture du téléphone). Les titres « # C# » gardent aussi leur « # » final.
- **Une archive démesurée ne fige plus l'application.** Les cartes archivées rangées à part et les copies de conflit sont lues avec les mêmes limites que le reste du dossier (nombre de fichiers, taille) : au-delà, la lecture s'arrête avec un message clair. Quand l'instantané du jour échoue, la barre de gauche le signale (« ⚠ Instantané du jour impossible »), un clic ouvre les paramètres.
- **Un fichier qui n'est pas en UTF-8 est signalé, jamais écrasé.** Il était pris pour un fichier pas encore téléchargé : l'application attendait sans fin et relisait le dossier toutes les quelques secondes. Il apparaît maintenant dans « ⚠ fichiers ignorés », et l'attente d'un vrai téléchargement espace ses relectures (de 3 s à 60 s).
- **La corbeille des tableaux ne se vide plus sur une date du dossier partagé.** Un tableau n'est supprimé pour de bon que si cet ordinateur l'a lui-même vu 30 jours dans la corbeille : une date antidatée par un script ou un PC à l'heure fausse ne la vide plus en avance (après la mise à jour, les tableaux déjà dans la corbeille attendent donc 30 jours de plus). Avant la suppression, l'application prend un instantané « avant suppression définitive » et garde une copie du dossier du tableau sur l'ordinateur, pièces jointes comprises.
- **L'image Docker déclare les bibliothèques qu'elle embarque.** Son SBOM cite maintenant le SDK MCP, zod, ajv et les bibliothèques de l'interface, avec leurs versions : un analyseur de failles lancé sur l'image les voit. La CI échoue si une bibliothèque nouvelle entre dans la commande `todoom`.
- **La commande `todoom` et son serveur MCP n'écrivent plus jamais hors du verrou.** La fiche projet, les modèles de carte et les catégories s'écrivaient sans attendre une autre conversation : deux sections de fiche remplies en même temps pouvaient en perdre une. Le verrou porte aussi le même nom quelle que soit l'écriture du chemin du dossier (barre finale, `\` ou `/`, chemin relatif).
- **Les copies de conflit de Google Drive des tableaux, des fiches projet et des réglages sont rangées.** Comme pour les cartes, la version la plus récente est écrite dans `board.json`, `info.json` ou `settings.json`, et la copie est rangée dans `conflicts/` (gardée, plus lue). L'application et la commande `todoom` montrent les mêmes colonnes, et `todoom repair` les range aussi.
- **Une écriture de l'application ne remplace plus une liste entière.** Quand un agent ou un autre ordinateur a écrit entre-temps, les étiquettes, colonnes, priorités, lignes de checklist, liens et étiquettes d'une carte sont fusionnés élément par élément, et la fiche projet section par section : une étiquette ajoutée par un agent n'est plus effacée quand tu en renommes une autre. Quand un même champ a été changé des deux côtés, ta version est gardée et un message le dit. Une fiche projet que l'application n'a pas pu lire n'est plus écrasée.
- **L'historique d'une carte n'est plus effacé par un glisser.** Si le fichier d'historique de cet ordinateur n'était pas encore téléchargé (ou était ignoré), un déplacement le remplaçait par un seul événement. L'application relit maintenant le fichier sur le disque et y ajoute ses événements ; un fichier abîmé n'est jamais écrasé.
- **Une carte déplacée ou archivée ailleurs ne renaît plus dans son ancien tableau.** Si un agent ou un autre ordinateur l'avait déplacée pendant que tu la modifiais, Ctrl+Z ou une écriture en retard la recréait à son ancienne place, et elle masquait la vraie. La modification est maintenant abandonnée, avec un message.
- **Déplacer une carte vers un autre tableau ne perd plus rien.** L'application déplaçait ce qu'elle avait en mémoire, puis supprimait les dossiers de l'ancien tableau : un commentaire ou une pièce jointe ajoutés entre-temps par un agent étaient perdus. Les fichiers sont maintenant déplacés tels qu'ils sont sur le disque, et rien ne bouge si la carte a changé ailleurs pendant ce temps. Une carte restée sur deux tableaux après une coupure est signalée, et l'application termine son déplacement.

## v0.32.0

- **Catégories de tableaux.** Regroupe tes tableaux dans la liste de gauche : « + Nouvelle catégorie », puis glisse un tableau sous elle. Une catégorie se replie, montre le total des cartes restantes de ses tableaux, ou ✓ quand tout est terminé. Un clic sur son nom ouvre sa page : où en est chaque tableau, les cartes à regarder, ses métriques. La supprimer garde ses tableaux. La commande `todoom` et le serveur MCP les gèrent aussi.
- **Nouveau tableau créé par un agent.** Sans modèle précisé, la commande `todoom` et le serveur MCP suivent maintenant le modèle choisi dans les réglages (par exemple la copie d'un de tes tableaux), comme l'application, au lieu de prendre toujours « dev ».
- **Thème Verre : menus lisibles.** Le menu de tri d'une colonne, Exporter, la limite de cartes, les cartes en attente et la recherche d'une carte à lier ont maintenant un fond plein : le texte de la colonne ne se voit plus à travers.
- **Colonnes « Abandonné ».** Les cartes rangées dans « Abandonné » ou « Give Up » ne comptent plus dans le travail restant : un tableau dont tout est terminé ou abandonné affiche enfin ✓. Elles ne bloquent plus les cartes qui dépendent d'elles, et ne comptent pas comme faites dans les métriques. Une colonne au nom inhabituel reçoit son rôle (à faire, en cours, à vérifier, terminé, abandonné) dans son menu ⋯ › Rôle ; la commande `todoom` et le serveur MCP le lisent et le changent aussi.
- **Panneau PR/MR en sections.** De haut en bas : « Ouvertes », tes PR/MR et celles des agents, celles en échec d'abord, puis en cours, puis prêtes, les brouillons en dernier ; « Robots » (Dependabot, Renovate…), qui se replie ; « État du dépôt », la dernière release et la CI de la branche principale ; « Fusionnées (24 h) ». Pareil pour GitHub et GitLab.
- **Qui travaille sur un tableau.** À droite du titre du tableau, une ligne à toi : « PC-Main + Claude », deux ordinateurs… Elle se voit sur tous tes ordinateurs. Vide, « + Qui travaille dessus ? » n'apparaît qu'au survol de l'en-tête ; l'effacer la retire. La commande `todoom` (`--working`) et le serveur MCP la lisent et la changent aussi.

## v0.31.3

- **Nom de colonne trop long.** Quand un nom de colonne est coupé, la souris dessus le montre en entier, par-dessus. Un clic le renomme toujours. Pareil pour le nom du tableau.
- **Infobulles des graphiques.** Elles étaient vides dans les thèmes Manga, Papier, Sakura clair et Océan clair : leur texte avait la couleur du fond.

## v0.31.2

- **Mise à jour sous Windows.** L'installation ne crée plus de point de restauration, une étape de Windows qui pouvait la bloquer une demi-heure avant de la faire échouer.
- **Mise à jour qui n'aboutit pas.** Si Todoom se rouvre dans l'ancienne version, il le dit en bas de la barre de gauche, avec un lien pour télécharger l'installateur.
- **Chargement.** Un fichier modifié pendant que Todoom le lisait s'affiche tout de suite dans sa nouvelle version, au lieu de passer quelques secondes pour « en attente ».

## v0.31.1

- **PR fusionnée, avec deux ordinateurs.** Un ordinateur en retard sur Google Drive ne remet plus « En cours » une carte que l'autre vient de ranger. Todoom attend quelques minutes avant de noter la fusion sur la carte, et ne touche pas à une carte prise sur un autre ordinateur.
- **Archivage automatique, routines et corbeille, avec deux ordinateurs.** Un ordinateur qu'on rallume ou qui sort de veille attend quelques minutes, le temps que Google Drive se mette à jour, avant d'archiver une carte, de faire venir la suivante d'une routine ou de vider un tableau de la corbeille. Une routine terminée sur cet ordinateur a toujours sa carte suivante tout de suite.

## v0.31.0

- **Déplacer une carte vers un autre tableau.** Les modifications faites dans la carte ouverte la suivent, au lieu d'être perdues. Annuler le déplacement les garde aussi.
- **Textes trop longs.** Un titre de plus de 500 caractères s'enregistrait, puis la carte disparaissait au démarrage suivant. La carte reste maintenant ouverte, avec la longueur à ne pas dépasser, et rien n'est perdu.
- **Changer de dossier de données.** Les modifications qui attendent d'être enregistrées ne sont plus perdues : Todoom réessaie de les écrire, demande avant d'y renoncer, et « Annuler » les garde.
- **Commande et serveur MCP.** Restaurer une carte archivée refuse un sous-dossier remplacé par un lien, au lieu de déplacer dans Todoom les fichiers vers lesquels il mène.
- **Import Trello et GitLab.** Une date de commentaire illisible n'arrête plus l'import au milieu : le commentaire prend la date de l'import. Les cartes et commentaires que Todoom ne peut pas relire sont annoncés, au lieu d'être sautés en silence.
- **Instantanés.** Les 7 derniers quotidiens sont toujours gardés, même si le réglage partagé est plus bas. Les Paramètres n'acceptent plus moins de 7.
- **Dossier de données.** Todoom ne parcourt plus que ses propres dossiers : des fichiers JSON étrangers déposés là ne sont plus ni lus ni gardés en mémoire. Au-delà de 100 000 fichiers ou de 500 Mo, le chargement s'arrête avec un message. La raison d'une erreur de lecture s'affiche maintenant en bas à gauche.
- **Rechargement.** Le dossier n'est plus lu deux fois en même temps : un état plus ancien ne peut plus s'afficher un instant par-dessus un plus récent.
- **Recherche dans tous les tableaux.** Plus rapide quand les cartes ont beaucoup de commentaires.
- **Modèles de carte.** Tu peux créer les tiens : « Enregistrer comme modèle » dans une carte, ou Paramètres › Modèles de carte. Ils remplissent la description, la checklist, les étiquettes et la priorité, sur tous les tableaux. Aussi dans la commande (`todoom templates`) et le serveur MCP.
- **Agent Python.** Une carte piégée du dossier Drive ne peut plus lui faire écrire un fichier hors du dossier Todoom. Avec `sandbox`, il vérifie la configuration git juste après chaque appel à Claude, et n'exécute plus les hooks ni les dépôts imbriqués qu'un ticket aurait ajoutés. Une commande git ou gh qui ne répond pas est arrêtée, la carte passe en « Echec » avec la raison, et l'agent continue. Son compte rendu distingue les commits de cet essai de ceux des essais précédents, et nomme les nouveaux fichiers oubliés hors de git.

## v0.30.2

- **Menu Exporter.** Sur un tableau avec une image de fond, ses choix passaient sous les colonnes et ne se cliquaient pas. Ils s'affichent maintenant par-dessus.

## v0.30.1

- **Revenir au tableau.** Métriques, Mon travail, Calendrier, Activité et les vues enregistrées ont un bouton « ← » au nom du tableau, et Échap y ramène aussi.
- **Tableaux finis mieux visibles.** Un tableau où tout est terminé est maintenant estompé et marqué d'un ✓, quel que soit le thème.

## v0.30.0

- **Tableaux finis grisés.** Dans la liste des tableaux, le nombre compte les cartes pas encore terminées, et un tableau où tout est terminé apparaît en gris, sans nombre. Le mode balayage ne s'y arrête plus.

## v0.29.0

- **Une seule fenêtre Todoom.** Relancer l'application ramène celle qui est déjà ouverte, au lieu d'en ouvrir une seconde sur le même dossier.
- **Réglages mieux protégés.** Une coupure pendant l'écriture ne fait plus oublier le dossier de données.
- **Liens non chiffrés.** L'application demande confirmation avant d'ouvrir une adresse en `http://`.
- **Au clavier.** Une fenêtre ouverte garde le focus et le rend à la carte en se fermant. Dans le calendrier, Maj + flèches change une échéance, et les notices de PR répondent à Entrée et Espace.
- **Commande `todoom`.** Un tableau sans nom dans le dossier ne la fait plus planter, et la première carte d'un tableau neuf se crée.
- **En anglais.** Les tailles de fichiers, les noms des touches et les heures de l'activité ne restent plus en français.
- **Vues enregistrées.** Donne un nom à un filtre (« ☆ Enregistrer la vue »), pour un tableau ou pour tous, et retrouve-le d'un clic dans la barre de gauche. Les vues restent sur cet ordinateur.
- **Début, estimation et rappel.** Une carte peut avoir une date de début (le calendrier la montre jusqu'à son échéance), une durée estimée en heures (additionnée par colonne) et un rappel à une heure donnée.
- **Rétablir.** Ctrl + Y (ou Ctrl + Maj + Z) refait ce qui vient d'être annulé, sauf pour une carte changée entre-temps.
- **Corriger un commentaire.** ✎ sur un de tes commentaires ; il garde sa date et affiche quand il a été modifié.
- **Pour les agents.** Création de cartes et de liens en lot, attente d'un changement (`wait_for_change`, `todoom watch`), recherche dans les commentaires et les checklists avec filtres. L'agent Python sait traiter une carte précise (`--card TOD-12`) et abandonne une carte après 3 échecs de suite.
- **Santé du dossier.** Dans les paramètres (ou `todoom doctor`) : fichiers ignorés, numéros en double, liens et restes orphelins, cartes restées prises. Les copies de conflit rangées se comparent à la carte, et leur version se reprend d'un clic.
- **Serveur MCP bridé au choix.** `todoom mcp --read-only` ne donne que la lecture ; `--no-destructive` retire les suppressions définitives, la restauration, l'import et `force`. Sans option, rien ne change.
- **Une carte dépendante reste en dessous.** Dans une colonne, une carte n'est plus jamais au-dessus d'une carte dont elle dépend, quel que soit le tri. La glisser au-dessus la pose juste en dessous, avec un mot d'explication.

## v0.28.2

- **Agents plus rapides et moins bavards.** Le serveur MCP ne relit plus les fichiers qui n'ont pas changé, et `list_cards`, `search_cards` et `activity` répondent par pages au lieu de tout envoyer d'un coup.
- **Gros tableaux plus fluides.** La frappe dans la recherche, la sélection et la relecture après le changement d'un agent ne redessinent plus toutes les cartes. Maj + clic sélectionne toujours toute la plage.
- **Corrections d'interface.** Déplacer une carte pendant qu'un filtre en cache d'autres ne brouille plus leur ordre ; une carte tirée d'une checklist ne reprend plus un numéro archivé ; un très long texte ne fige plus l'ouverture d'une carte ; Ctrl + Entrée n'agit plus sur la carte restée dessous ; une routine ne se dédouble plus vers minuit ; un lien qui affiche l'adresse d'un autre site montre sa vraie destination.

## v0.28.1

- **Plus de fenêtre blanche.** Un fichier du dossier partagé avec une date extrême ou un identifiant piégé est maintenant listé dans « fichiers ignorés » au lieu de bloquer l'application ; en cas d'erreur, un écran l'explique avec un bouton « Recharger ». Un import Trello ou GitLab aux textes trop longs les coupe au lieu d'écrire des cartes illisibles.
- **Déplacer une carte n'efface plus le travail d'un agent.** Si une carte ou un tableau a changé sur le disque avant que l'application l'ait relu, ton changement (glisser, action groupée…) s'ajoute à cette version au lieu de la remplacer, et un rechargement demandé pendant une écriture a lieu juste après.
- **Écritures simultanées plus sûres.** La commande `todoom` et le serveur MCP ne prennent plus son verrou à une écriture encore en cours, même lente, ni ne retirent celui d'une autre ; si le dossier du verrou n'est pas inscriptible, ils le disent tout de suite au lieu de tourner sans fin.
- **Agent Python : plus de carte bloquée.** Une erreur imprévue (ou l'arrêt de l'agent en plein ticket) rend la carte dans « Echec » avec l'explication, au lieu de la laisser prise dans « Agent ». Il lit les cartes sans description, ne s'arrête plus sur un fichier mal encodé, reste affiché « au travail » pendant un long ticket, et lance Claude sans tes réglages personnels ni tes serveurs MCP.
- **Écritures interrompues et cas limites.** Un déplacement vers un autre tableau coupé en route ne perd plus la carte : relancé, il se termine. La commande `todoom` et le serveur MCP n'écrivent plus un commentaire trop long (il devenait invisible) ni une carte dont l'historique est illisible, un tableau à la corbeille ne gêne plus celui du même nom, et « la prochaine carte » tient compte des dépendances des autres tableaux.

## v0.28.0

- **Copies de conflit de Google Drive.** La commande `todoom`, le serveur MCP et l'agent lisent maintenant la même version d'une carte que l'application : la plus récente. L'application et l'agent fusionnent les copies et les rangent dans le dossier `conflicts/` du tableau, sans rien perdre. Un fichier mal nommé ou venu d'un autre tableau ne masque plus une carte : il est listé dans « fichiers ignorés ».
- **Garde-fous contre les suppressions.** Un agent ne supprime plus pour de bon un tableau ou une carte tout juste mis à la corbeille ou archivé (24 h d'attente), et un instantané est fait avant. Les instantanés de moins de 7 jours et le dernier « avant restauration » ne sont plus jamais élagués, une restauration interrompue ne perd rien, et une pièce jointe sans son fichier est marquée « fichier manquant ».
- **Sécurité du serveur MCP : pièces jointes et réglages.** Un agent ne peut plus joindre à une carte n'importe quel fichier de l'ordinateur : seulement ceux du dossier où il travaille, ou des dossiers donnés par `todoom mcp --attach-from <dossier>`, et jamais un fichier caché, une clé ou un `.env`. Limité à un tableau (`--board`), il ne peut plus changer les réglages.
- **Todoom dans Docker.** Avec un fichier `.env` (ton dossier de données et un mot de passe), `docker compose up -d` lance Todoom dans un conteneur, sans rien construire (l'image de chaque version est publiée sur `ghcr.io/mehdiaberkane/todoom` ; mise à jour avec `docker compose pull`), ouvert sur http://localhost:8080 par ton PC seulement. Le détail est dans le README.
- **Todoom dans un navigateur (première étape de la version Docker).** La commande `todoom serve` sert la même interface dans un navigateur, sur le même dossier de données que l'application : les changements se voient des deux côtés. Elle n'écoute que sur ton PC ; l'ouvrir au réseau demande un jeton et un proxy HTTPS (voir le README). Sans panneau PR/MR ni capture rapide. L'application Windows et Mac ne change pas.
- **Thème Forêt : les menus se lisent.** Le menu « Ordre des cartes » d'une colonne (et « ⋯ », Exporter) avait la couleur des cartes qu'il recouvre et s'y confondait. Il a maintenant un fond plus sombre, presque noir en mode sombre et gris pierre en mode clair, avec un texte plus contrasté.

## v0.27.0

- **Version Linux.** Todoom s'installe aussi sous Linux (Ubuntu 22.04 et plus récent) : un `.AppImage` qui se met à jour depuis le bouton de l'application, et un `.deb`. Le dossier Google Drive est cherché dans `~/GoogleDrive`, `~/Google Drive` et `~/Insync/<compte>/Google Drive` (Insync, rclone) ; sinon on le choisit au premier lancement. Le détail est dans le README.

## v0.26.0

- **Mode balayage.** Un bouton « ▶ Mode balayage » dans la barre latérale (et la palette de commandes) fait passer l'application d'un tableau à l'autre toutes les minutes, dans l'ordre de la liste, en sautant les tableaux sans carte : pratique pour un écran qui montre tous les tableaux à tour de rôle. Le balayage attend quand tu écris, qu'une fenêtre est ouverte, qu'une carte est glissée ou qu'une page (réglages, calendrier…) est affichée, puis reprend. Il est toujours coupé au lancement de l'application. Le changement de tableau ne relit rien sur Drive : pas de coût en performance.

## v0.25.0

- **Thème Contraste élevé.** Pour lire avec une vue faible ou en plein soleil : noir et blanc purs (en clair comme en sombre), accent jaune vif, texte à 7:1 de contraste au moins (WCAG AAA), bordures de 2 px, contour de focus épais et décalé au clavier. Ni transparence, ni flou, ni ombre, ni animation. Les étiquettes s'affichent en pastilles contourisées avec leur nom, et les priorités gardent leur texte. L'app suit aussi le mode « contraste élevé » de Windows (`forced-colors`) : une carte sélectionnée est entourée d'un trait, la barre de couleur d'une carte devient un filet, et les points de synchronisation sont cerclés. Se choisit dans les réglages, Apparence.
- **Thème Néon.** Un fond violet nuit, un soleil rayé qui se couche sur une grille en perspective, des colonnes bordées de rose puis de cyan avec une lueur douce. Statique, sans animation. Sombre uniquement : le choix clair ou sombre est grisé avec ce thème. Se choisit dans les réglages, Apparence.
- **Thème Manga.** Une planche en noir et blanc : papier blanc cassé et encre noire avec un seul accent rouge vif, ou la planche inversée en mode sombre. Les colonnes sont des cases à bordure épaisse et un peu irrégulière avec une ombre pleine, les en-têtes de colonne ont une trame de points, une carte survolée montre trame et lignes de vitesse, et les étiquettes sont des bulles de dialogue. Titres en police condensée du système (Impact ou équivalent). Statique, sans animation. Se choisit dans les réglages, Apparence.
- **Thème Papier.** Un bureau de papier, en clair uniquement : fond crème avec un léger grain, colonnes en pages de carnet (lignes bleues fines et marge rouge), cartes en fiches bristol qui s'inclinent à peine au survol, et un morceau de scotch sur une carte prise par quelqu'un. Encre bleu foncé ; les titres prennent la police manuscrite du système (Segoe Print ou équivalent). Statique, sans animation. Le choix clair ou sombre est grisé avec ce thème. Se choisit dans les réglages, Apparence.
- **Thème Terminal.** Un vieil écran de terminal, en sombre uniquement : fond noir, texte vert phosphore avec une légère lueur, tout en police à chasse fixe du système, coins carrés, titres de colonne précédés de « > » et fines lignes de balayage fixes. Les étiquettes gardent leurs couleurs. Rien ne clignote ni ne bouge. Le choix clair ou sombre est grisé avec ce thème. Se choisit dans les réglages, Apparence.
- **Thème Sakura.** Les cerisiers en fleur. En clair : fond blanc rosé, colonnes rose très pâle, cartes blanches à fine bordure rose et accent framboise. En sombre : une nuit de hanami, prune foncé, accents roses et lanternes ambrées. Quelques pétales dessinés dans le coin en bas à droite du tableau. Statique : pas de chute de pétales. Se choisit dans les réglages, Apparence.
- **Thème Océan.** Les grands fonds. En sombre : un dégradé bleu nuit, des colonnes bleu pétrole, des cartes bleu ardoise et un accent cyan bioluminescent, avec une lueur douce autour de la carte survolée. En clair : un lagon, turquoise pâle, blanc et un fond de sable. Quelques bulles dessinées dans le coin en bas à droite. Statique : les bulles ne montent pas. Se choisit dans les réglages, Apparence.
- **Thème Forêt, mis au point.** Les textes et les bordures atteignent maintenant le contraste WCAG AA dans les deux modes (bordures plus marquées, accent du mode clair plus foncé), les colonnes sont un peu plus arrondies, et les étiquettes ont un fin contour pour qu'une étiquette verte reste visible sur les colonnes vertes.

## v0.24.0

- **Les colonnes gardent l'ordre donné à la main.** Par défaut, une colonne n'est plus triée par priorité : les cartes restent là où tu les as rangées, et les agents prennent la carte du haut, puis celle d'en dessous. P1, P2, P3 groupent et colorent les cartes sans changer leur place. Après la mise à jour, chaque colonne reprend l'ordre où tu l'avais rangée. « Terminé » garde la carte terminée le plus récemment en haut, et le tri par priorité ou par échéance reste au choix, colonne par colonne (↕ en haut de la colonne).

## v0.23.0

- **Thèmes.** Dans les réglages, Apparence, une grille de vignettes propose les thèmes : le thème de base, celui d'avant, et **Forêt** (vert sapin, cartes couleur écorce, lumière ambrée ; un clair de printemps). Survoler une vignette montre l'app dans ce thème. Le choix vaut pour cet ordinateur, et les petites fenêtres (capture rapide, popups PR/MR) le suivent. D'autres thèmes viendront.
- **Thème Verre.** Colonnes et cartes en verre dépoli. Sous Windows 11, on voit le bureau flouté à travers la fenêtre (effet Mica du système) ; ailleurs, une aurore douce se tient derrière le verre.

## v0.22.0

- **SBOM.** Chaque release publie la liste de ce qu'elle contient (paquets npm, crates Rust, avec leurs versions) au format CycloneDX : on voit tout de suite si une faille annoncée touche une version installée.
- **Fiche projet.** Le bouton « 🗂 Fiche », en haut de chaque tableau, montre sa fiche projet à la place des colonnes : identité et liens, contexte, technique, CI/CD, grille des contrôles de sécurité et de qualité (en place, absent, inconnu), releases, vie du projet, points d'attention, décisions, projets liés. Un agent la remplit (commande `todoom info` ou serveur MCP, la phrase à lui donner est prête à copier), et chaque section se modifie à la main. L'export détaillé du tableau se termine par la fiche.
- **Remplir la fiche depuis le dépôt.** Un agent suit le même guide pour tous les projets : ce qu'il lit (CI, fichiers du projet, outils de sécurité et de qualité, releases) et comment il l'écrit. Un contrôle n'est « en place » qu'avec le fichier qui le prouve, « inconnu » s'il n'a pas pu le vérifier, et jamais de secret dans la fiche. Dans Claude Code : `/mcp__todoom__fill_project_sheet <tableau>`.
- **Icône épinglée sous Windows.** L'icône de Todoom épinglée dans la barre des tâches ne devient plus une feuille blanche après une mise à jour : au démarrage, l'application lui redonne l'icône du programme.

## v0.21.0

**Installe cette version sur tous tes ordinateurs (PC et Mac) avant le 20 décembre 2026.**

- **Archive à part.** Une carte archivée depuis plus de 30 jours est rangée à part, avec ses commentaires, son historique et ses pièces jointes. Le dossier lu en continu reste petit. Tu la retrouves dans la fenêtre « Archives » de son tableau, ou par la recherche, qui sait la restaurer.
- **Pourquoi tous les ordinateurs.** Une ancienne version ne connaît pas l'archive à part : elle croira supprimées les cartes rangées. Rien n'est perdu, mais elles n'y apparaîtront plus. La première carte sera rangée le 20 décembre.
- **Réglages de ce PC.** Chaque ordinateur garde ses propres réglages par-dessus une base partagée.
- **Étiquette « Audit »** dans les modèles de tableau.
- **Petit rond orange** pour ce qui est encore en cours (CI, release), dans le panneau PR/MR et « Mon travail ».
