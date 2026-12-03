# Notes de version

Ce qui change pour l'utilisateur, version par version. La section « Prochaine
version » se remplit au fil des tickets ; `npm run release` lui donne le numéro
de la version, et la release GitHub la publie. L'application la montre avant
d'installer la mise à jour. Une version sans section garde la phrase habituelle.

## Prochaine version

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
