// `todoom`: the board from a terminal, for scripts and agents. Prints JSON.
// `todoom mcp` serves the same operations to Claude as an MCP server.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { findDataDir, identity, listed, normalize, Store, TodoomError, type BoardChanges, type CardChanges, type CardView, type DeletionGuard, type NewCard } from "./store";
import { AGENT_DELETE_DELAY_MS, runByAgent } from "./agentRun";
import { attachable, attachRoots } from "./attachSource";
import { visibleText } from "./visibleText";
import { setLang } from "../src/lib/i18n";
import { OPTIONS, refuseUnknown, refuseUnused } from "./options";
import { fileURLToPath } from "node:url";
import { SHEET_GUIDE } from "./sheetGuide";
import { prioritiesOf } from "../src/lib/priority";
import { claimLabel } from "../src/lib/claim";

import { VERSION } from "./version";
export { VERSION };

const HELP = `todoom ${VERSION} — les tableaux Todoom en ligne de commande (sortie JSON)

  todoom boards [--all]                       tableaux et colonnes (--all : corbeille comprise)
  todoom board <tableau> [--description <texte>] [--color-by-priority on|off]
               [--name <nom>] [--key <clé>] [--repo <adresse> | --no-repo]
               [--branch-format <format> | --no-branch-format]
               [--on-merge none|propose|move] [--merge-column <colonne>]
               [--dependency-done-at done|review] [--before <tableau> | --after <tableau>]
                                              un tableau et sa page de contexte (à lire avant
                                              de prendre un ticket) ; les options changent ses
                                              réglages (--description remplace la page ;
                                              --color-by-priority : une carte prend la couleur
                                              de sa priorité ; --before/--after : sa place
                                              dans la liste)
  todoom info <tableau>                       sa fiche projet : contexte, dépôt, puis chaque section
                                              (identity, tech, ci, security, quality, releases,
                                              watch, decisions, related)
  todoom info <tableau> --section <section> --set <JSON> [--replace]
                                              écrit une section, signée et datée : les champs
                                              donnés remplacent les autres, null en retire un ;
                                              --replace repart d'une section vide ; --set - lit
                                              le JSON sur l'entrée standard
  todoom info --guide                         comment un agent remplit la fiche depuis le dépôt
                                              (ce qu'il lit, comment il écrit)
  todoom board <tableau> --category <catégorie> | --no-category
  todoom board <tableau> --working <texte> | --no-working
                                              qui travaille dessus (ordinateurs, agents), à droite du titre
                                              range le tableau dans une catégorie de la liste, ou dans aucune
  todoom categories                           catégories de tableaux, dans l'ordre de la liste, avec leurs
                                              tableaux et ce qui reste à faire dessus
  todoom category create <nom> [--add <tableau>]...
                                              nouvelle catégorie, en dernier, commune à tous les ordinateurs
  todoom category <nom> [--name <nouveau nom>] [--before <catégorie> | --after <catégorie>]
                                              la renomme ou la déplace
  todoom category delete <nom>                ses tableaux restent, sans catégorie
  todoom board trash|restore <tableau>        corbeille (30 jours, puis supprimé par l'app)
  todoom board purge <tableau>                supprime pour de bon un tableau de la corbeille
  todoom columns <tableau>                    colonnes : tri, limite, archivage automatique, rôle, cartes
  todoom column add <tableau> <nom> [--before <colonne> | --after <colonne>]
                [--sort manual|priority|due|created|updated] [--limit <n>] [--archive-after <jours>] [--collapse]
  todoom column rename <tableau> <colonne> <nouveau nom>
  todoom column move <tableau> <colonne> --before <colonne> | --after <colonne>
  todoom column set <tableau> <colonne> [--sort …] [--limit <n> | --no-limit]
                [--archive-after <jours> | --no-archive] [--collapse | --expand]
                [--role todo|doing|review|done|abandoned|auto]
                                              rôle : « done » et « abandoned » sortent du travail restant,
                                              seul « done » compte comme fait ; auto : d'après le nom
  todoom column remove <tableau> <colonne>    ses cartes sont archivées, pas effacées
  todoom labels <tableau>                     étiquettes et niveaux de priorité, avec leurs couleurs
  todoom label add <tableau> <nom> [--color #rrggbb]
  todoom label rename <tableau> <nom> <nouveau nom>
  todoom label color <tableau> <nom> <#rrggbb>
  todoom label remove <tableau> <nom>         la retire aussi des cartes qui la portent
  todoom priority add|rename|color|remove <tableau> <nom> [...]
                                              pareil pour les niveaux de priorité (ajouté en
                                              dernier ; retiré : ses cartes n'ont plus de priorité)
  todoom priority move <tableau> <nom> <position>
                                              1 = la plus haute
  todoom serve [--port 8080] [--host 127.0.0.1] [--static <dossier>]
                                              Todoom dans un navigateur, sur le même dossier
                                              (TODOOM_TOKEN obligatoire hors de ce PC,
                                              TODOOM_HOSTS pour un proxy, TODOOM_HOSTNAME)
  todoom new-board <nom> [--template dev|simple|<tableau>] [--description <texte>] [--repo <adresse>]
                                              nouveau tableau (sans --template : le modèle choisi
                                              dans les réglages, « dev » si aucun)
  todoom cards <tableau> [--column <nom>] [--search <texte>] [--archived | --waiting]
                                              --waiting : les prochaines cartes des routines, pas encore arrivées
  todoom show <carte>
  todoom create <tableau> <titre> [--column <nom>] [--description <texte>]
                [--label <nom>]... [--create-labels] [--priority <nom>] [--due AAAA-MM-JJ]
                [--template <nom>] [--parent <carte>] [--item <texte>]...
                                              --create-labels : crée les étiquettes qui manquent
                                              --template : part d'un modèle de carte
                                              --parent : fait partie de cette carte (lien part-of)
                                              --item : un élément de sa checklist (répétable)
                                              --priority : obligatoire pour un agent (voir plus bas)
  todoom templates                            modèles de carte : les tiens, puis bug, feature et audit
  todoom templates save <nom> [--from <carte>] [--rename <nom>] [--description <texte>]
                [--item <texte>]... [--label <nom>]... [--priority <nom> | --no-priority]
                                              crée ou modifie un modèle, commun à tous les tableaux
                                              --item : remplace la checklist
  todoom templates delete <nom>               supprime un de ses modèles
  todoom update <carte> [--title <texte>] [--description <texte>] [--append <texte>]
                [--label <nom>]... [--create-labels] [--unlabel <nom>]... [--priority <nom> | --no-priority]
                [--due AAAA-MM-JJ | --no-due] [--branch <nom> | --no-branch]
                [--start AAAA-MM-JJ | --no-start] [--estimate <heures> | --no-estimate]
                [--remind "AAAA-MM-JJ HH:MM" | --no-remind]
                [--mr <adresse>] [--mr-state open|merged|closed] [--no-mr]
                [--repeat day|week|month | --no-repeat] [--color <couleur> | --no-color]
                                              --color : une couleur de carte de l'app (#3a86ff…)
  todoom duplicate <carte> [--board <tableau>] [--column <nom>]
                                              copie : checklist décochée, sans liens, prise ni PR
  todoom delete <carte>                       supprime pour de bon une carte archivée, avec ses
                                              commentaires, son historique et ses pièces jointes
  todoom move <carte> <colonne> [--top] [--board <tableau>]
                                              --board : vers un autre tableau (étiquettes par nom)
  todoom move <carte> --before <carte> | --after <carte>
                                              juste avant ou après une autre carte du tableau
  todoom checklist <carte> [--add <texte>]... [--check <élément>]... [--uncheck <élément>]... [--remove <élément>]...
                                              élément : position (1 = le premier), identifiant
                                              ou début unique du texte
  todoom search [<texte>] [--board <tableau>] cartes de tous les tableaux, ou d'un seul : texte dans
        [--archived | --with-archived]        le titre, la description, la checklist ou les
        [--label <nom>] [--priority <nom>]    commentaires, et/ou filtres ; --archived : les cartes
        [--column <nom>] [--claimed <nom>]    archivées seulement, --with-archived : avec les autres
        [--since AAAA-MM-JJ]
  todoom doctor [--fix]                       ce qui cloche dans le dossier ; --fix fusionne les
                                              copies de conflit et enlève les temporaires
  todoom unstick <carte>                      rend une carte restée prise ou dans « Agent »
  todoom agent approve <carte>                l'agent Python de ce PC peut prendre la carte telle qu'elle est
                                              (question au clavier, dans un terminal ; refusé à un agent)
  todoom agent revoke|status <carte>          retire l'approbation, ou dit si elle tient encore
  todoom watch <tableau> [--timeout <s>]      attend qu'une carte du tableau bouge (300 s au plus
        [--since <date>]                      sans --timeout)
  todoom create-many <tableau> <f.json | ->   plusieurs cartes d'un coup (liste d'objets title,
        [--create-labels] [--parent <carte>]  column, description, labels, priority, due, template,
                                              parent, checklist) ; --parent : pour toutes
  todoom link-many <f.json | ->               plusieurs liens (liste d'objets card, type, other)
  todoom mine [--conversation <nom>]          cartes prises par cet ordinateur (ou cette conversation)
  todoom settings                             réglages de ce PC, et d'où ils viennent (ce PC, partagés, par défaut)
  todoom settings set <clé> <valeur>          change un réglage pour ce PC (on/off, nombre, liste « a, b », nom de tableau)
                                              --shared : dans les réglages partagés par tous les ordinateurs
  todoom settings reset <clé>...              ce PC suit de nouveau les réglages partagés pour ce réglage
                                              --shared : remet le réglage partagé à sa valeur par défaut
  todoom activity [--period today|yesterday|week] [--board <tableau>] [--who <texte>]
                [--kind created|moved|claim|comment|archive|other] [--limit <n>]
                                              qui a fait quoi (page « Activité »), et les prises oubliées
  todoom graph <tableau>                      dépendances : cartes prêtes, ce qu'elles débloquent,
                                              plus longue chaîne, cycles
  todoom due [--days <n>] [--board <tableau>] échéances : en retard, aujourd'hui, les n jours à venir (7)
  todoom metrics [<tableau>]                  métriques : terminées par semaine, durées, cartes les plus anciennes
  todoom ci [<tableau>] [--limit <n>]         CI/CD : les CI en cours (jobs, étapes, temps passé et
                                              restant), les échecs à corriger, les dernières terminées ;
                                              par gh et glab, pour les dépôts autorisés dans l'application
  todoom ci [<tableau>] --run <id>            une exécution et tous ses jobs
  todoom next <tableau> [--column <nom>]      la carte à prendre : première de « À faire »,
                                              libre et non bloquée (null s'il n'y en a pas)
  todoom link <carte> <type> <autre carte>    type : depends-on, blocks, duplicate-of,
                                              duplicated-by, relates-to, part-of, has-part
                                              (écrit sur les deux cartes)
  todoom unlink <carte> <autre carte>
  todoom time <carte> start|stop|add <minutes>|remove <id>
                                              temps passé : chrono (un seul à la fois ; celui d'un agent
                                              est signé de TODOOM_AGENT, à part), minutes à la main
  todoom time-report <du> <au> [<tableau>]... le temps passé de la période (AAAA-MM-JJ, inclus) en CSV,
                                              sur ces tableaux ou tous
  todoom claim <carte> [--move <colonne>] [--conversation <nom>] [--force]
                                              prendre le ticket (refusé s'il est pris par un autre)
  todoom release <carte> [--force]            le libérer
  todoom hand-back <carte> --done <texte> --tested <texte> --to-check <texte>
        [--mr <adresse>] [--failed]           rendre le ticket en une fois : compte rendu, PR, colonne de
        [--column <nom>]                      relecture (« Echec » avec --failed), chrono arrêté, libéré
  todoom branch <carte> [--save]              nom de la branche du ticket (texte seul), celui
                                              de la carte ou celui proposé par le format du
                                              tableau ; --save l'enregistre sur la carte.
                                              Ex. : git switch -c "$(todoom branch SOL-42 --save)"
  todoom comment <carte> <texte>              commentaire daté et signé (PC, TODOOM_AGENT)
  todoom comment edit <carte> <id> <texte>    corrige un de ses commentaires
  todoom comment delete <carte> <id> [--force]
                                              supprime un de ses commentaires (--force : celui
                                              d'un autre)
  todoom attachments <carte>                  pièces jointes, avec leur chemin sur ce PC
  todoom attach <carte> <fichier> [--name <nom>] [--attach-from <dossier>]...
                                              joint un fichier (10 Mo au plus)
  todoom detach <carte> <nom>                 retire une pièce jointe
  todoom archive <carte>
  todoom restore <carte>
  todoom export <tableau> [--csv] [--details]
                                              le tableau en rapport, comme l'export de l'app :
                                              Markdown (--details : descriptions et checklists)
                                              ou CSV ; texte sur la sortie standard
  todoom import <fichier> [--name <nom>] [--attach-from <dossier>]...
                                              nouveau tableau depuis un export Trello (JSON), GitLab
                                              (CSV ou JSON) ou des issues GitHub (JSON de l'API ou de
                                              gh issue list --json), comme « Importer » de l'app
  todoom snapshots                            instantanés gardés par l'app sur cet ordinateur
  todoom snapshot                             en fait un maintenant (« à la main »)
  todoom snapshot restore <nom>               remet tout le dossier comme dans cet instantané,
                                              après en avoir fait un de l'état actuel
  todoom local-trash                          corbeille locale : ce qui a été supprimé pour de bon
                                              (tableau purgé, carte, commentaire, pièce jointe),
                                              gardé 30 jours sur cet ordinateur, hors de Drive
  todoom local-trash restore <nom>            le remet dans le dossier (refusé si un fichier y est)
  todoom local-trash empty [<nom>]            le supprime définitivement (tout, sans nom)
  todoom mcp [--read-only] [--no-destructive]  serveur MCP : lecture seule, ou sans suppression,
                                              restauration, import, force ni réglages partagés
  todoom mcp [--board <tableau>] [--attach-from <dossier>]...
                                              serveur MCP (stdio) pour Claude ; --board limite
                                              ses outils à ce seul tableau ; il ne joint et
                                              n'importe que des fichiers des dossiers --attach-from (répétable),
                                              sinon de celui où il est lancé ; il ne supprime pour
                                              de bon que 24 h après la corbeille ou l'archivage,
                                              sauf avec --allow-immediate-delete

Tableaux, colonnes et étiquettes se désignent par leur nom : casse et accents
ignorés, un début de nom suffit s'il est unique. Une carte se désigne par son
identifiant court (SOL-42), son identifiant, ou un début unique d'au moins
4 caractères de celui-ci.
Un texte égal à « - » est lu sur l'entrée standard.

Options communes : --dir <dossier> (sinon TODOOM_DIR, sinon le dossier choisi
dans l'application), --as <agent> (signe commentaires et historique ; sinon
TODOOM_AGENT), --help, --version.

Lancée par un agent (sans terminal, ou avec TODOOM_AGENT ou --as), la commande a
les garde-fous du serveur MCP : « delete » et « board purge » attendent 24 h
après l'archivage ou la corbeille (la purge prend d'abord un instantané), et
« attach » et « import » ne prennent qu'un fichier des dossiers --attach-from
(sinon le dossier courant). « create » et « create-many » y demandent une priorité par carte, et
suggèrent les étiquettes du tableau. --by-hand les lève : à taper soi-même, jamais par un agent.`;

/** "-" means: read the text from stdin, for long descriptions and reports. */
const text = (v: string | undefined) => (v === "-" ? readFileSync(0, "utf8") : v);

/** The list of a batch command, read from a JSON file or, with « - », from the input. */
function jsonList(from: string): object[] {
  let list: unknown;
  try {
    list = JSON.parse(readFileSync(from === "-" ? 0 : from, "utf8"));
  } catch (e) {
    throw new TodoomError(`Liste JSON illisible (${from}) : ${e instanceof Error ? e.message : e}`);
  }
  if (!Array.isArray(list) || !list.every((i) => i && typeof i === "object")) throw new TodoomError("Une liste JSON d'objets est attendue");
  return list as object[];
}

/** An option that takes a whole number, or undefined when it is not given. */
function whole(v: string | undefined, what: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new TodoomError(`${what} : un nombre entier, pas ${v}`);
  return n;
}

function out(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

export async function main(argv: string[]): Promise<number> {
  refuseUnknown(argv);
  const { values: o, positionals: args } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: OPTIONS,
  });
  const [command, ...rest] = args;
  if (o.version) return (console.log(VERSION), 0);
  if (o.help || !command || command === "help") return (console.log(HELP), 0);
  // Before anything is read or written: an option of another command was dropped without a word (TOD-282).
  refuseUnused(command, rest, Object.keys(o));

  const need = (n: number, usage: string) => {
    if (rest.length < n) throw new TodoomError(`Usage : todoom ${usage}`);
  };
  // One for the whole command: warm() leaves in it what the operation then uses.
  let opened: Store | undefined;
  const store = () => (opened ??= new Store(findDataDir(o.dir), identity("cli", o.as)));
  // Run by an agent (no terminal, TODOOM_AGENT, --as): the MCP server's guards (TOD-231).
  const byAgent = runByAgent({ tty: !!process.stdin.isTTY, agent: process.env.TODOOM_AGENT, as: o.as, byHand: o["by-hand"] });
  const deletion: DeletionGuard = byAgent ? { minAgeMs: AGENT_DELETE_DELAY_MS, snapshotFirst: true } : {};

  /** Shows new cards; an agent is told the board's labels if it gave none (TOD-283), and the cards with a near title (TOD-327), on the error output. */
  const created = (board: string, made: CardView | CardView[]) => {
    out(made);
    const suggestion = byAgent ? store().labelSuggestion(board, [made].flat()) : null;
    if (suggestion) console.error(JSON.stringify({ suggestion }));
    const similar = byAgent ? store().similarCards(board, [made].flat()) : null;
    if (similar) console.error(JSON.stringify({ similar }));
  };

  // Older than the app of this computer (TOD-263): said once, on the error output, JSON untouched.
  if (!["serve", "mcp"].includes(command)) {
    try {
      const app = store().appAhead(VERSION);
      if (app) console.error(`⚠ La commande todoom (${VERSION}) est plus ancienne que l'application Todoom de cet ordinateur (${app}) : mets-la à jour avec todoom.mjs de la dernière release.`);
    } catch {
      /* no data folder: the command says it below */
    }
  }

  switch (command) {
    case "serve": {
      // Loaded by the commands that need them only: the others start without (TOD-320).
      const [{ ntfyStarted, ntfyTarget, publicUrl, startNtfy }, { createTodoomServer, defaultStateDir, isLoopback, stopServer }] = await Promise.all([import("./ntfy"), import("../server/serve")]);
      const host = o.host ?? process.env.TODOOM_HOST ?? "127.0.0.1";
      const port = Number(o.port ?? process.env.TODOOM_PORT ?? 8080);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TodoomError("--port : un numéro de port");
      const dataDir = findDataDir(o.dir);
      const stateDir = process.env.TODOOM_STATE_DIR ?? defaultStateDir();
      // Reminders to the phone by ntfy (TOD-264): checked before listening, a wrong address stops here.
      let ntfy;
      try {
        ntfy = ntfyTarget(process.env.TODOOM_NTFY, process.env.TODOOM_NTFY_TOKEN);
        const open = publicUrl(process.env.TODOOM_URL);
        if (ntfy && open) ntfy.open = open;
      } catch (e) {
        throw new TodoomError((e as Error).message);
      }
      let server;
      try {
        server = createTodoomServer({
          dataDir,
          staticDir: o.static ?? process.env.TODOOM_STATIC ?? fileURLToPath(new URL("../dist", import.meta.url)),
          stateDir,
          host,
          port,
          token: process.env.TODOOM_TOKEN || undefined,
          allowedHosts: process.env.TODOOM_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean),
          name: process.env.TODOOM_HOSTNAME || undefined,
        });
      } catch (e) {
        throw new TodoomError((e as Error).message);
      }
      await new Promise<void>((ready, fail) => server.once("error", fail).listen(port, host, ready));
      console.error(`Todoom : http://${host.includes(":") ? `[${host}]` : host}:${port} (dossier ${dataDir})`);
      if (!isLoopback(host)) console.error("Ouvert au réseau : sans proxy HTTPS devant, le jeton passe en clair.");
      const stopNtfy = ntfy ? startNtfy(dataDir, stateDir, ntfy) : () => {};
      if (ntfy) console.error(ntfyStarted(ntfy));
      server.once("close", stopNtfy);
      // docker stop, systemd or Ctrl+C: stopped here rather than killed after ten seconds (TOD-242).
      const closed = new Promise((done) => server.once("close", done));
      for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void stopServer(server));
      await closed;
      return 0;
    }

    case "mcp": {
      const { serveMcp } = await import("./mcp");
      await serveMcp(findDataDir(o.dir), { board: o.board, attachFrom: o["attach-from"], immediateDelete: !!o["allow-immediate-delete"], readOnly: o["read-only"], noDestructive: o["no-destructive"] });
      return 0;
    }

    case "boards": {
      const s = store();
      out(
        s
          .boards(!!o.all)
          .map((b) => ({
            id: b.id,
            name: b.name,
            key: b.key ?? null,
            trashed: !!b.archivedAt,
            category: s.categoryName(b),
            workingOn: b.workingOn ?? null,
            columns: b.columns.map((c) => c.name),
            labels: b.labels.map((l) => l.name),
            priorities: prioritiesOf(b).map((p) => p.name),
          })),
      );
      return 0;
    }

    case "categories":
      out(store().categories());
      return 0;

    case "category": {
      const [action, ...words] = rest;
      const name = words.join(" ");
      const s = store();
      if (action === "create" && name) out(s.createCategory(name, { boards: o.add }));
      else if (action === "delete" && name) out(s.deleteCategory(name));
      else if (action && action !== "create" && action !== "delete") out(s.updateCategory(rest.join(" "), { name: o.name, before: o.before, after: o.after }));
      else throw new TodoomError("Usage : todoom category create <nom> [--add <tableau>]... | category <nom> [--name <nouveau nom>] [--before|--after <catégorie>] | category delete <nom>");
      return 0;
    }

    case "info": {
      if (o.guide) {
        process.stdout.write(SHEET_GUIDE);
        return 0;
      }
      need(1, "info <tableau> [--section <section> --set <JSON> [--replace]]");
      const s = store();
      const name = rest.join(" ");
      if (o.set === undefined && !o.section) {
        out(s.boardInfo(name));
        return 0;
      }
      if (!o.section || o.set === undefined) throw new TodoomError("--section et --set vont ensemble");
      let fields: unknown;
      try {
        fields = JSON.parse(text(o.set)!);
      } catch {
        throw new TodoomError("--set : un objet JSON, par exemple '{\"languages\": [\"TypeScript\"]}'");
      }
      out(s.updateBoardInfo(name, o.section, fields as Record<string, unknown>, !!o.replace));
      return 0;
    }

    case "board": {
      need(1, "board <tableau> [--description <texte>] [--name <nom>] [--key <clé>]…");
      const s = store();
      const life: Record<string, (name: string) => unknown> = {
        trash: (n) => s.trashBoard(n),
        restore: (n) => s.restoreBoard(n),
        purge: (n) => s.purgeBoard(n, deletion),
      };
      if (rest.length >= 2 && Object.hasOwn(life, rest[0])) {
        out(life[rest[0]](rest.slice(1).join(" ")));
        return 0;
      }
      // By its id from here on: a new name must not lose it.
      const id = s.board(rest.join(" ")).id;
      const flag = o["color-by-priority"];
      if (flag !== undefined && flag !== "on" && flag !== "off") throw new TodoomError("--color-by-priority : on ou off");
      if (o.before && o.after) throw new TodoomError("--before ou --after, pas les deux");
      const changes: BoardChanges = {
        name: o.name,
        key: o.key,
        repo: o["no-repo"] ? null : o.repo,
        branchFormat: o["no-branch-format"] ? null : o["branch-format"],
        onMerge: o["on-merge"],
        mergeColumn: o["merge-column"],
        dependencyDoneAt: o["dependency-done-at"],
        category: o["no-category"] ? null : o.category,
        workingOn: o["no-working"] ? null : o.working,
      };
      if (Object.values(changes).some((v) => v !== undefined)) s.updateBoard(id, changes);
      if (flag !== undefined) s.setColorByPriority(id, flag === "on");
      if (o.description !== undefined) s.setBoardDescription(id, text(o.description) ?? "");
      if (o.before || o.after) s.placeBoard(id, o.before ? "before" : "after", (o.before ?? o.after)!);
      out(s.boardDetail(id));
      return 0;
    }

    case "columns":
      need(1, "columns <tableau>");
      out(store().columns(rest.join(" ")));
      return 0;

    case "column": {
      const [action, boardName, name, value] = rest;
      const usage = "column add|rename|move|set|remove <tableau> <colonne> [...]";
      if (!boardName || !name) throw new TodoomError(`Usage : todoom ${usage}`);
      const s = store();
      const count = (v: string | undefined, what: string) => {
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isInteger(n)) throw new TodoomError(`${what} : un nombre entier, pas ${v}`);
        return n;
      };
      if (o.collapse && o.expand) throw new TodoomError("--collapse ou --expand, pas les deux");
      const settings = {
        sort: o.sort,
        limit: o["no-limit"] ? null : count(o.limit, "--limit"),
        archiveAfter: o["no-archive"] ? null : count(o["archive-after"], "--archive-after"),
        collapsed: o.collapse ? true : o.expand ? false : undefined,
        role: o.role === "auto" ? null : o.role,
        before: o.before,
        after: o.after,
      };
      switch (action) {
        case "add":
          out(s.addColumn(boardName, name, settings));
          return 0;
        case "rename":
          if (value === undefined) throw new TodoomError("Usage : todoom column rename <tableau> <colonne> <nouveau nom>");
          out(s.editColumn(boardName, name, { name: value }));
          return 0;
        case "move":
          if (!o.before && !o.after) throw new TodoomError("Usage : todoom column move <tableau> <colonne> --before <colonne> | --after <colonne>");
          out(s.editColumn(boardName, name, { before: o.before, after: o.after }));
          return 0;
        case "set":
          out(s.editColumn(boardName, name, settings));
          return 0;
        case "remove":
          out(s.removeColumn(boardName, name));
          return 0;
      }
      throw new TodoomError(`Usage : todoom ${usage}`);
    }

    case "labels":
      need(1, "labels <tableau>");
      out(store().labels(rest[0]));
      return 0;

    case "label":
    case "priority": {
      const kind = command;
      const [action, boardName, name, value] = rest;
      const usage = `${kind} add|rename|color|remove${kind === "priority" ? "|move" : ""} <tableau> <nom> [...]`;
      if (!boardName || !name) throw new TodoomError(`Usage : todoom ${usage}`);
      const s = store();
      const needValue = (what: string) => {
        if (value === undefined) throw new TodoomError(`Usage : todoom ${kind} ${action} <tableau> <nom> <${what}>`);
        return value;
      };
      switch (action) {
        case "add":
          out(s.addLabel(boardName, kind, name, o.color));
          return 0;
        case "rename":
          out(s.editLabel(boardName, kind, name, { name: needValue("nouveau nom") }));
          return 0;
        case "color":
          out(s.editLabel(boardName, kind, name, { color: needValue("#rrggbb") }));
          return 0;
        case "move":
          if (kind !== "priority") break;
          out(s.editLabel(boardName, kind, name, { position: Number(needValue("position")) }));
          return 0;
        case "remove":
          out(s.removeLabel(boardName, kind, name));
          return 0;
      }
      throw new TodoomError(`Usage : todoom ${usage}`);
    }

    case "new-board":
      need(1, "new-board <nom> [--template dev|simple|<tableau>] [--description <texte>] [--repo <adresse>]");
      out(store().createBoard(rest[0], { template: o.template, description: text(o.description), repo: o.repo }));
      return 0;

    case "cards": {
      need(1, "cards <tableau> [--column <nom>]");
      const s = store();
      const board = s.board(rest[0]);
      const columnId = o.column ? s.column(board, o.column).id : undefined;
      const q = o.search ? normalize(o.search) : "";
      const group = o.parent ? s.inGroupOf(o.parent) : () => true;
      const cards = (o.archived ? s.archivedCards(board) : s.cards(board))
        .filter((c) => listed(c, { archived: o.archived, waiting: o.waiting }))
        .filter((c) => !columnId || c.columnId === columnId)
        .filter(group)
        .filter((c) => !q || normalize(`${c.title}\n${c.description}`).includes(q));
      // Already in the board's order: column by column, each as the app shows it.
      out(cards.map((c) => {
        const v = s.view(c, board);
        return {
          id: v.id,
          ref: v.ref,
          column: v.column,
          title: v.title,
          priority: v.priority,
          labels: v.labels,
          due: v.due,
          claimedBy: v.claimedBy ? claimLabel(v.claimedBy) : null,
          updatedAt: v.updatedAt,
        };
      }));
      return 0;
    }

    case "checklist":
      need(1, "checklist <carte> [--add <texte>]... [--check <élément>]... [--uncheck <élément>]... [--remove <élément>]...");
      out(store().checklist(rest[0], { add: o.add, check: o.check, uncheck: o.uncheck, remove: o.remove }));
      return 0;

    case "search":
      await store().warm({ comments: true, board: o.board });
      out(store().search(rest.join(" "), { board: o.board, archived: o.archived, withArchived: o["with-archived"], label: o.label?.[0], priority: o.priority, column: o.column, claimedBy: o.claimed, since: o.since }));
      return 0;

    case "doctor":
      await store().warmFolder();
      out(o.fix ? store().repairFolder() : store().checkFolder());
      return 0;

    case "unstick":
      need(1, "unstick <carte>");
      out(store().unstick(rest[0]));
      return 0;

    case "watch":
      need(1, "watch <tableau> [--timeout <secondes>] [--since <date>]");
      out(await store().waitForChange(rest.join(" "), { timeoutSeconds: whole(o.timeout, "--timeout") ?? 300, since: o.since }));
      return 0;

    case "create-many":
      need(2, "create-many <tableau> <fichier.json | -> [--create-labels] [--parent <carte>]");
      created(rest[0], store().createMany(rest[0], jsonList(rest[1]) as NewCard[], { createLabels: o["create-labels"], parent: o.parent, needPriority: byAgent }));
      return 0;

    case "link-many":
      need(1, "link-many <fichier.json | ->");
      out(store().linkMany(jsonList(rest[0]) as { card: string; type: string; other: string }[]));
      return 0;

    case "mine":
      out(store().mine({ conversation: o.conversation }));
      return 0;

    case "agent": {
      // Cards the Python agent may take on this computer (TOD-261).
      const [action, ref] = rest;
      if (!ref || !["approve", "revoke", "status"].includes(action)) throw new TodoomError("Usage : todoom agent approve|revoke|status <carte>");
      if (action === "status") {
        const { card, title, state, fingerprint, approvals } = await store().approvalOf(ref);
        out({ card, title, state, fingerprint, approvals });
        return 0;
      }
      if (action === "revoke") {
        out(await store().setApproval(ref, false));
        return 0;
      }
      // Only from the user's own terminal, answered at the keyboard: an agent (no terminal) can't approve a ticket.
      if (!process.stdin.isTTY || !process.stdout.isTTY)
        throw new TodoomError("Refusé : une carte s'approuve au clavier, dans un terminal (ou par le bouton de la carte dans l'application). Un agent ne peut pas approuver un ticket.");
      const seen = await store().approvalOf(ref);
      console.log(visibleText(`${seen.card} « ${seen.title} »\n\nDescription :\n<<<\n${seen.description}\n>>>\n\nChecklist :\n<<<\n${seen.checklist}\n>>>\n\nCommentaires (sans ceux de l'agent) :\n<<<\n${seen.comments.join("\n\n")}\n>>>\n\nContexte du tableau :\n<<<\n${seen.context}\n>>>\n`));
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question("L'agent Python de cet ordinateur peut-il prendre cette carte telle qu'elle est ? (o/N) ");
      rl.close();
      if (!["o", "oui", "y", "yes"].includes(answer.trim().toLowerCase())) {
        console.log("Non approuvée.");
        return 1;
      }
      out(await store().setApproval(ref, true, seen.fingerprint));
      return 0;
    }

    case "settings": {
      const [action, key, ...value] = rest;
      if (!action) {
        out(store().settings());
        return 0;
      }
      const shared = o.shared === true;
      if (action === "set" && key && value.length) {
        out(store().setSettings({ [key]: value.join(" ") }, { shared }));
        return 0;
      }
      if (action === "reset" && key) {
        const keys = rest.slice(1);
        out(shared ? store().setSettings(Object.fromEntries(keys.map((k) => [k, null])), { shared }) : store().setSettings({}, { reset: keys }));
        return 0;
      }
      throw new TodoomError("Usage : todoom settings [set <clé> <valeur> | reset <clé>...] [--shared]");
    }

    case "activity":
      await store().warmActivity(o.period);
      out(store().activity({ period: o.period, board: o.board, who: o.who, kind: o.kind, limit: whole(o.limit, "--limit") }));
      return 0;

    case "graph":
      need(1, "graph <tableau>");
      out(store().graph(rest.join(" ")));
      return 0;

    case "due":
      out(store().due({ days: whole(o.days, "--days"), board: o.board }));
      return 0;

    case "metrics":
      await store().warm({ history: true, board: rest.join(" ") });
      out(rest.length ? store().metrics(rest.join(" ")) : store().allMetrics());
      return 0;

    case "ci": {
      const s = store();
      setLang(s.language());
      const board = rest.length ? s.board(rest.join(" ")) : undefined;
      const { ciPage, newCiWatch } = await import("./ci");
      out(await ciPage(s.boards(), { board, run: o.run, limit: whole(o.limit, "--limit") }, newCiWatch(), undefined, s.machineNames()));
      return 0;
    }

    case "next":
      need(1, "next <tableau> [--column <nom>]");
      out(store().next(rest[0], { column: o.column }));
      return 0;

    case "show": {
      need(1, "show <carte>");
      const s = store();
      const { card, board, cold } = s.anyCard(rest[0]);
      out(s.detail(card, board, cold));
      return 0;
    }

    case "create":
      need(2, "create <tableau> <titre> [--column <nom>]");
      created(
        rest[0],
        store().create(rest[0], rest.slice(1).join(" "), {
          column: o.column,
          description: text(o.description),
          labels: o.label,
          createLabels: o["create-labels"],
          priority: o.priority ?? null,
          due: o.due ?? null,
          template: o.template,
          parent: o.parent,
          checklist: o.item,
          needPriority: byAgent,
        }),
      );
      return 0;

    case "templates": {
      const [action, ...words] = rest;
      const name = words.join(" ");
      if (!action) out(store().cardTemplates());
      else if (action === "save" && name)
        out(store().saveCardTemplate(name, { rename: o.rename, from: o.from, description: text(o.description), checklist: o.item, labels: o.label, priority: o["no-priority"] ? null : o.priority }));
      else if (action === "delete" && name) out(store().deleteCardTemplate(name));
      else throw new TodoomError("Usage : todoom templates [save <nom> … | delete <nom>]");
      return 0;
    }

    case "update": {
      need(1, "update <carte> [--title …] [--description …] [--append …] [--label …] [--due …]");
      const changes: CardChanges = {
        title: o.title,
        description: text(o.description),
        append: text(o.append),
        addLabels: o.label,
        removeLabels: o.unlabel,
        priority: o["no-priority"] ? null : o.priority,
        branch: o["no-branch"] ? null : o.branch,
        mrUrl: o["no-mr"] ? null : o.mr,
        mrState: o["mr-state"],
        due: o["no-due"] ? null : o.due,
        start: o["no-start"] ? null : o.start,
        estimate: o["no-estimate"] ? null : o.estimate === undefined ? undefined : Number(o.estimate.replace(",", ".")),
        remindAt: o["no-remind"] ? null : o.remind?.replace(" ", "T"),
        repeat: o["no-repeat"] ? null : o.repeat,
        color: o["no-color"] ? null : o.color,
      };
      if (o["create-labels"]) changes.createLabels = true;
      if (Object.values(changes).every((v) => v === undefined)) throw new TodoomError("Rien à modifier : voir todoom --help");
      out(store().update(rest[0], changes));
      return 0;
    }

    case "move":
      if (o.before || o.after) {
        need(1, "move <carte> --before <carte> | --after <carte>");
        out(store().place(rest[0], o.before ? "before" : "after", (o.before ?? o.after)!));
        return 0;
      }
      need(2, "move <carte> <colonne> [--top] [--board <tableau>]");
      out(
        o.board
          ? store().moveToBoard(rest[0], o.board, rest.slice(1).join(" "))
          : store().move(rest[0], rest.slice(1).join(" "), o.top ? "top" : "bottom"),
      );
      return 0;

    case "link":
      need(3, "link <carte> <type> <autre carte>");
      out(store().link(rest[0], rest[1], rest[2]));
      return 0;

    case "time": {
      const usage = "time <carte> start|stop|add <minutes>|remove <id>";
      need(2, usage);
      const [cardName, action, value] = rest;
      if (action === "start" || action === "stop") out(store().timer(cardName, action));
      else if (action === "add" && value) out(store().addTime(cardName, Number(value)));
      else if (action === "remove" && value) out(store().removeTime(cardName, value));
      else throw new TodoomError(`Usage : todoom ${usage}`);
      return 0;
    }

    case "time-report":
      need(2, "time-report <du> <au> [<tableau>]...");
      process.stdout.write(store().timeReport(rest[0], rest[1], rest.slice(2)));
      return 0;

    case "unlink":
      need(2, "unlink <carte> <autre carte>");
      out(store().unlink(rest[0], rest[1]));
      return 0;

    case "claim":
      need(1, "claim <carte> [--move <colonne>] [--force]");
      out(store().claim(rest[0], { column: o.move, force: o.force, conversation: o.conversation ?? process.env.TODOOM_CONVERSATION }));
      return 0;

    case "release":
      need(1, "release <carte> [--force]");
      out(store().release(rest[0], { force: o.force, conversation: o.conversation ?? process.env.TODOOM_CONVERSATION }));
      return 0;

    case "hand-back":
      need(1, "hand-back <carte> --done <texte> --tested <texte> --to-check <texte> [--mr <adresse>] [--failed] [--column <nom>]");
      out(
        store().handBack(rest[0], {
          done: text(o.done) ?? "",
          tested: o.tested ?? "",
          toCheck: o["to-check"] ?? "",
          mergeRequestUrl: o.mr,
          failed: o.failed,
          column: o.column,
          conversation: o.conversation ?? process.env.TODOOM_CONVERSATION,
        }),
      );
      return 0;

    case "branch":
      need(1, "branch <carte> [--save]");
      // Plain text, not JSON: made to be used in a git command.
      process.stdout.write(store().branch(rest[0], { save: o.save }) + "\n");
      return 0;

    case "comment":
      if (rest[0] === "delete") {
        if (rest.length !== 3) throw new TodoomError("Usage : todoom comment delete <carte> <id> [--force]");
        out(store().deleteComment(rest[1], rest[2], { force: o.force }));
        return 0;
      }
      if (rest[0] === "edit") {
        if (rest.length < 4) throw new TodoomError("Usage : todoom comment edit <carte> <id> <texte>");
        out(store().editComment(rest[1], rest[2], text(rest.slice(3).join(" ")) ?? ""));
        return 0;
      }
      need(2, "comment <carte> <texte>");
      out(store().comment(rest[0], text(rest.slice(1).join(" ")) ?? ""));
      return 0;

    case "duplicate":
      need(1, "duplicate <carte> [--board <tableau>] [--column <nom>]");
      out(store().duplicate(rest[0], { board: o.board, column: o.column }));
      return 0;

    case "delete":
      need(1, "delete <carte>");
      out(store().deleteCard(rest[0], deletion));
      return 0;

    case "attachments":
      need(1, "attachments <carte>");
      out(store().attachments(rest[0]));
      return 0;

    case "attach":
      need(2, "attach <carte> <fichier> [--name <nom>] [--attach-from <dossier>]");
      {
        // An agent attaches only from the allowed folders, as through the MCP server (TOD-149).
        const file = rest.slice(1).join(" ");
        out(store().attach(rest[0], byAgent ? attachable(file, attachRoots(o["attach-from"])) : file, { name: o.name ?? basename(file) }));
      }
      return 0;

    case "detach":
      need(2, "detach <carte> <nom>");
      out(store().detach(rest[0], rest.slice(1).join(" ")));
      return 0;

    case "archive":
      need(1, "archive <carte>");
      out(store().archive(rest[0]));
      return 0;

    case "restore":
      need(1, "restore <carte>");
      out(store().restore(rest[0]));
      return 0;

    case "export": {
      need(1, "export <tableau> [--csv] [--details]");
      if (o.csv && o.details) throw new TodoomError("--details ne vaut que pour le Markdown, pas avec --csv");
      process.stdout.write(store().exportBoard(rest[0], { format: o.csv ? "csv" : "md", details: o.details }));
      return 0;
    }

    case "import":
      need(1, "import <fichier> [--name <nom>] [--attach-from <dossier>]");
      {
        // An agent imports only from the allowed folders, as through the MCP server (TOD-312).
        const file = rest.join(" ");
        out(store().importBoard(byAgent ? attachable(file, attachRoots(o["attach-from"]), "import") : file, { name: o.name }));
      }
      return 0;

    case "snapshots":
      out(store().snapshots());
      return 0;

    case "snapshot":
      if (!rest.length) {
        out(store().takeSnapshot());
        return 0;
      }
      if (rest[0] !== "restore" || rest.length !== 2) throw new TodoomError("Usage : todoom snapshot [restore <nom>]");
      out(store().restoreSnapshot(rest[1]));
      return 0;

    case "local-trash":
      if (!rest.length) {
        out(store().localTrashList());
        return 0;
      }
      if (rest[0] === "restore" && rest.length === 2) {
        out(store().localTrashRestore(rest[1]));
        return 0;
      }
      if (rest[0] === "empty" && rest.length <= 2) {
        if (byAgent) throw new TodoomError("Vider la corbeille locale est réservé à l'utilisateur.");
        out(store().localTrashEmpty(rest[1]));
        return 0;
      }
      throw new TodoomError("Usage : todoom local-trash [restore <nom> | empty [<nom>]]");

    default:
      throw new TodoomError(`Commande inconnue : ${command}. Voir todoom --help`);
  }
}

// A reader that stops early (todoom export … | head) closes the pipe: not an error of ours.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code !== "EPIPE") throw e;
  process.exit(0);
});

// Files are read many at once (Store.warm): more threads than the 4 by default.
process.env.UV_THREADPOOL_SIZE ??= "16";
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    // Known problems are one line for the caller; anything else keeps its stack.
    const message = e instanceof TodoomError || (e as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS") ? (e as Error).message : String((e as Error)?.stack ?? e);
    process.stderr.write(JSON.stringify({ error: message }) + "\n");
    process.exitCode = 1;
  },
);
