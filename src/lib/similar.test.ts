import { describe, expect, it } from "vitest";
import { similarTo } from "./similar";

const cards = ["Instantanés : compresser les fichiers", "[Bug] La recherche globale oublie les archives", "Page CI/CD : filtrer par machine", "Recherche", "Exporter un tableau en CSV"].map((title) => ({ title }));
const near = (title: string) => similarTo(title, cards).map((c) => c.title);

describe("cards with a near title (TOD-327)", () => {
  it("finds the same subject said a little otherwise, accents, plurals and prefix ignored", () => {
    expect(near("[Idée] Compresser l'instantané du jour, fichier par fichier")).toEqual(["Instantanés : compresser les fichiers"]);
    expect(near("recherche globale dans les archives")).toEqual(["[Bug] La recherche globale oublie les archives"]);
    expect(near("Recherche")).toEqual(["Recherche"]);
  });

  it("leaves alone cards that share one word or only empty ones", () => {
    expect(near("Filtrer les cartes d'une colonne")).toEqual([]);
    expect(near("Importer un tableau depuis Trello")).toEqual([]);
    expect(near("La page de la")).toEqual([]);
    expect(near("")).toEqual([]);
  });
});
