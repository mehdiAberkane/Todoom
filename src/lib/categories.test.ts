import { describe, expect, it } from "vitest";
import type { Board, BoardCategory } from "../types";
import { addCategory, dropBoard, dropCategory, groupBoards, headerItem, moveCategory, nameProblem, removeCategory, renameCategory, sidebarItems, workLeftOf } from "./categories";
import { boardProblem, settingsProblem } from "./validate";

const board = (id: string, category?: string, order = 0): Board => ({
  id,
  name: id,
  columns: [],
  labels: [],
  order,
  ...(category ? { category } : {}),
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
});
const app: BoardCategory = { id: "app", name: "Même application" };
const paused: BoardCategory = { id: "paused", name: "En pause" };
// Sidebar order: todoom, solaris, luna, dojo, kanade.
const boards = [board("todoom"), board("solaris", "app", 1), board("luna", "app", 2), board("dojo", "app", 3), board("kanade", "paused", 4)];
const groups = groupBoards(boards, [app, paused]);
const none = new Set<string>();

describe("board categories (TOD-203)", () => {
  it("groups the boards: those of no category first, then each category in its order", () => {
    expect(groups.loose.map((b) => b.id)).toEqual(["todoom"]);
    expect(groups.groups.map((g) => [g.category.id, g.boards.map((b) => b.id)])).toEqual([
      ["app", ["solaris", "luna", "dojo"]],
      ["paused", ["kanade"]],
    ]);
  });

  it("shows a board whose category is gone with those of none", () => {
    expect(groupBoards(boards, [app]).loose.map((b) => b.id)).toEqual(["todoom", "kanade"]);
  });

  it("adds up the work left of a category's boards", () => {
    expect(workLeftOf(groups.groups[0], { solaris: 2, luna: 0, dojo: 5, todoom: 9 })).toBe(7);
    expect(workLeftOf(groups.groups[1], {})).toBe(0);
  });

  it("lists a folded category without its boards", () => {
    expect(sidebarItems(groups, none)).toEqual(["todoom", headerItem("app"), "solaris", "luna", "dojo", headerItem("paused"), "kanade"]);
    expect(sidebarItems(groups, new Set(["app"]))).toEqual(["todoom", headerItem("app"), headerItem("paused"), "kanade"]);
  });

  it("moves a board within its category", () => {
    expect(dropBoard(groups, none, "dojo", "solaris")).toEqual({ category: "app", ids: ["dojo", "solaris", "luna"] });
  });

  it("puts a board dragged among another category's boards in that category", () => {
    expect(dropBoard(groups, none, "todoom", "luna")).toEqual({ category: "app", ids: ["solaris", "luna", "todoom", "dojo"] });
    expect(dropBoard(groups, none, "solaris", "kanade")).toEqual({ category: "paused", ids: ["kanade", "solaris"] });
  });

  it("takes a board out of every category when dropped above the first one", () => {
    expect(dropBoard(groups, none, "luna", headerItem("app"))).toEqual({ category: null, ids: ["todoom", "luna"] });
  });

  it("puts a board dropped down onto a category's header first in it", () => {
    expect(dropBoard(groups, none, "todoom", headerItem("app"))).toEqual({ category: "app", ids: ["todoom", "solaris", "luna", "dojo"] });
  });

  it("puts a board dropped onto a folded category last in it", () => {
    expect(dropBoard(groups, new Set(["app"]), "todoom", headerItem("app"))).toEqual({ category: "app", ids: ["solaris", "luna", "dojo", "todoom"] });
  });

  it("moves nothing when dropped on itself, or when a header is dragged", () => {
    expect(dropBoard(groups, none, "luna", "luna")).toBeNull();
    expect(dropBoard(groups, none, headerItem("app"), "todoom")).toBeNull();
    expect(dropBoard(groups, none, "gone", "todoom")).toBeNull();
  });

  it("refuses an empty name or one taken, case and accents ignored", () => {
    const list = [app, paused];
    expect(nameProblem(list, "  ")).toBe("empty");
    expect(nameProblem(list, "en PAUSE")).toBe("taken");
    expect(nameProblem(list, "En pause", "paused")).toBeNull();
    expect(addCategory(list, "en pausé", "x")).toBe(list);
    expect(addCategory(list, " Idées ", "ideas")).toEqual([app, paused, { id: "ideas", name: "Idées" }]);
    expect(addCategory(list, "Idées", "../x")).toBe(list);
  });

  it("renames, moves and removes a category", () => {
    const list = [app, paused];
    expect(renameCategory(list, "app", "Solaris")[0]).toEqual({ id: "app", name: "Solaris" });
    expect(renameCategory(list, "app", "En pause")).toBe(list);
    expect(moveCategory(list, "paused", -1)).toEqual([paused, app]);
    expect(moveCategory(list, "paused", 1)).toBe(list);
    expect(removeCategory(list, "app")).toEqual([paused]);
  });

  it("checks the category of a board and the list of the settings", () => {
    expect(boardProblem({ ...board("a"), category: "app" })).toBeNull();
    expect(boardProblem({ ...board("a"), category: "../x" })).toEqual({ code: "bad_field", field: "category" });
    expect(settingsProblem({ boardCategories: [app] })).toBeNull();
    expect(settingsProblem({ boardCategories: [app, { ...paused, id: "app" }] })).toEqual({ code: "bad_field", field: "boardCategories" });
    expect(settingsProblem({ boardCategories: [{ id: "a", name: "" }] })).toEqual({ code: "bad_field", field: "boardCategories" });
  });

  describe("dragging a category in the sidebar (TOD-269)", () => {
    const later: BoardCategory = { id: "later", name: "Plus tard" };
    const three = [app, paused, later];
    const all = groupBoards([...boards, board("idea", "later", 5)], three);
    const order = (list: BoardCategory[] | null) => list?.map((c) => c.id);

    it("goes after the category it is dropped on when going down, before it when going up", () => {
      expect(order(dropCategory(all, three, headerItem("app"), headerItem("later")))).toEqual(["paused", "later", "app"]);
      expect(order(dropCategory(all, three, headerItem("later"), headerItem("app")))).toEqual(["later", "app", "paused"]);
    });

    it("takes the place of the category of the board it is dropped on", () => {
      expect(order(dropCategory(all, three, headerItem("app"), "kanade"))).toEqual(["paused", "app", "later"]);
      expect(order(dropCategory(all, three, headerItem("later"), "luna"))).toEqual(["later", "app", "paused"]);
    });

    it("stays under the boards of no category: dropped on one, it goes first", () => {
      expect(order(dropCategory(all, three, headerItem("later"), "todoom"))).toEqual(["later", "app", "paused"]);
    });

    it("changes nothing dropped on itself, on its own board, or when it is unknown", () => {
      expect(dropCategory(all, three, headerItem("app"), headerItem("app"))).toBeNull();
      expect(dropCategory(all, three, headerItem("app"), "solaris")).toBeNull();
      expect(dropCategory(all, three, headerItem("gone"), headerItem("app"))).toBeNull();
      expect(dropCategory(all, three, "todoom", headerItem("app"))).toBeNull();
    });

    it("keeps every category once, so the shared settings stay valid", () => {
      const next = dropCategory(all, three, headerItem("paused"), headerItem("app"))!;
      expect(settingsProblem({ boardCategories: next })).toBeNull();
      expect(new Set(order(next))).toEqual(new Set(["app", "paused", "later"]));
    });
  });
});
