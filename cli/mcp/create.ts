// The tools that make cards, alone or in a batch, and the templates they start from.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_BATCH, type Store } from "../store";
import { NAMES, readOnly, replaces, run, writes } from "./shared";

const PRIORITY_RULE =
  "A priority is required, unless the template gives one or the board has no level: judge it from the work, or ask the user. " +
  "Labels are optional but help the user sort the board: list_labels gives those of the board, createLabels: true creates one it lacks.";

export function creationTools(server: McpServer, store: Store) {
  server.registerTool(
    "create_card",
    {
      title: "Create a card",
      description: `Creates a card at the bottom of a column (the first column by default). ${PRIORITY_RULE} ${NAMES}`,
      inputSchema: {
        board: z.string().describe("Board name"),
        title: z.string().min(1),
        column: z.string().optional().describe("Column name; the first column if left out"),
        description: z.string().optional(),
        labels: z.array(z.string()).optional().describe("Label names; they must exist on the board, unless createLabels"),
        createLabels: z.boolean().optional().describe("Creates the labels the board doesn't have yet"),
        priority: z.string().optional().describe("Priority level name, e.g. P1 (see list_labels); required unless the template gives one"),
        due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Due date, YYYY-MM-DD"),
        template: z.string().optional().describe("Card template by name (list_card_templates); description and priority given here win over its own"),
        parent: z.string().optional().describe("A card (short id, any board) the new card is part of: linked partOf / hasPart, as link_cards does"),
        checklist: z.array(z.string()).optional().describe("Texts of the checklist, not ticked; replaces the template's"),
      },
      annotations: writes,
    },
    ({ board, title, column, description, labels, createLabels, priority, due, template, parent, checklist }) =>
      run(() => {
        const card = store.create(board, title, { column, description, labels, createLabels, priority, due, template, parent, checklist, needPriority: true });
        const suggestion = store.labelSuggestion(board, [card]);
        const similar = store.similarCards(board, [card]);
        return { ...card, ...(suggestion ? { suggestion } : {}), ...(similar ? { similar } : {}) };
      }),
  );

  server.registerTool(
    "create_cards",
    {
      title: "Create several cards",
      description: `Creates up to ${MAX_BATCH} cards on one board in a single call, each at the bottom of its column. All or nothing: if one is refused, none is created. ${PRIORITY_RULE} ${NAMES}`,
      inputSchema: {
        board: z.string().describe("Board name"),
        cards: z
          .array(
            z.strictObject({
              title: z.string().min(1),
              column: z.string().optional().describe("Column name; the first column if left out"),
              description: z.string().optional(),
              labels: z.array(z.string()).optional(),
              priority: z.string().optional().describe("Priority level name, e.g. P1 (see list_labels); required unless the template gives one"),
              due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
              template: z.string().optional().describe("Card template by name"),
              parent: z.string().optional().describe("The card this one is part of, instead of the call's"),
              checklist: z.array(z.string()).optional().describe("Texts of the checklist, not ticked; replaces the template's"),
            }),
          )
          .min(1)
          .max(MAX_BATCH),
        createLabels: z.boolean().optional().describe("Creates the labels the board doesn't have yet"),
        parent: z.string().optional().describe("A card (short id, any board) all of them are part of: linked partOf / hasPart. It exists already; not found, no card is created"),
      },
      annotations: writes,
    },
    ({ board, cards, createLabels, parent }) => {
      const beside: object[] = [];
      const result = run(() => {
        const made = store.createMany(board, cards, { createLabels, parent, needPriority: true });
        const suggestion = store.labelSuggestion(board, made);
        const similar = store.similarCards(board, made);
        if (suggestion) beside.push({ suggestion });
        if (similar) beside.push({ similar });
        return made.map((c) => ({ id: c.id, ref: c.ref, title: c.title, column: c.column }));
      });
      // Beside the list, which stays the array it was.
      for (const note of beside) result.content.push({ type: "text", text: JSON.stringify(note, null, 2) });
      return result;
    },
  );

  server.registerTool(
    "list_card_templates",
    {
      title: "List card templates",
      description:
        "The templates a new card can start from, for create_card's and create_cards' `template`: the user's (description, checklist, labels, priority; shared by every board), then the built-in bug, feature and audit. A label or priority the board doesn't have is left out of the card.",
      inputSchema: {},
      annotations: readOnly,
    },
    () => run(() => store.cardTemplates()),
  );

  server.registerTool(
    "save_card_template",
    {
      title: "Create or change a card template",
      description:
        "Creates one of the user's card templates, or changes the one of that name: the fields given, the others kept. Only when the user asks: templates hold for every board and computer. The built-in ones can't be changed.",
      inputSchema: {
        name: z.string().min(1).describe("Template name (case and accents ignored)"),
        rename: z.string().min(1).optional().describe("Its new name"),
        from: z.string().optional().describe("Card to take the description, checklist, labels and priority of (short id or id)"),
        description: z.string().optional().describe("Markdown"),
        checklist: z.array(z.string()).optional().describe("Replaces the whole checklist"),
        labels: z.array(z.string()).optional().describe("Label names; those a board doesn't have are left out there"),
        priority: z.string().nullable().optional().describe("Priority level name, or null for none"),
      },
      annotations: replaces,
    },
    ({ name, ...changes }) => run(() => store.saveCardTemplate(name, changes)),
  );

  server.registerTool(
    "delete_card_template",
    {
      title: "Delete a card template",
      description: "Deletes one of the user's card templates, for every board and computer; only when the user asks. The cards made from it don't change.",
      inputSchema: { name: z.string().min(1) },
      annotations: replaces,
    },
    ({ name }) => run(() => store.deleteCardTemplate(name)),
  );
}
