# Notes de version

Ce qui change pour l'utilisateur, version par version. La section « Prochaine
version » se remplit au fil des tickets ; `npm run release` lui donne le numéro
de la version, et la release GitHub la publie. L'application la montre avant
d'installer la mise à jour. Une version sans section garde la phrase habituelle.

## Prochaine version

- **Fiche projet, première étape.** Chaque tableau peut avoir une fiche projet : technique, CI/CD, contrôles de sécurité et de qualité, releases, points d'attention, décisions, projets liés. Un agent la remplit avec la commande `todoom info` ou le serveur MCP ; sa page dans l'application arrive dans une prochaine version.
- **Icône épinglée sous Windows.** L'icône de Todoom épinglée dans la barre des tâches ne devient plus une feuille blanche après une mise à jour : au démarrage, l'application lui redonne l'icône du programme.

## v0.21.0

**Installe cette version sur tous tes ordinateurs (PC et Mac) avant le 20 décembre 2026.**

- **Archive à part.** Une carte archivée depuis plus de 30 jours est rangée à part, avec ses commentaires, son historique et ses pièces jointes. Le dossier lu en continu reste petit. Tu la retrouves dans la fenêtre « Archives » de son tableau, ou par la recherche, qui sait la restaurer.
- **Pourquoi tous les ordinateurs.** Une ancienne version ne connaît pas l'archive à part : elle croira supprimées les cartes rangées. Rien n'est perdu, mais elles n'y apparaîtront plus. La première carte sera rangée le 20 décembre.
- **Réglages de ce PC.** Chaque ordinateur garde ses propres réglages par-dessus une base partagée.
- **Étiquette « Audit »** dans les modèles de tableau.
- **Petit rond orange** pour ce qui est encore en cours (CI, release), dans le panneau PR/MR et « Mon travail ».
