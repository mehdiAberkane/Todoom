// The interface's texts, in the language in use: texts.fr.ts and texts.en.ts have them.
import type { fr } from "./texts.fr";

export type Key = keyof typeof fr;

export type Lang = "fr" | "en";

/** The system's language when it is French, English otherwise. */
export function systemLang(): Lang {
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("fr") ? "fr" : "en";
}

const STORAGE_KEY = "todoom-lang";

// The last language used on this machine, so the start screen (shown before the
// settings are read) is already in the right one.
function remembered(): Lang | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "fr" || v === "en" ? v : null;
  } catch {
    return null;
  }
}

// The page, when there is one: the todoom command (Node) shares this file.
const page = (globalThis as { document?: { documentElement: { lang: string } } }).document;

/**
 * The texts read so far. The interface only loads its own language (TOD-252): loadTexts,
 * before anything is drawn. Outside of it (command, server, tests), allTexts.ts has both.
 */
const tables: Partial<Record<Lang, Record<Key, string>>> = {};

export const addTexts = (lang: Lang, texts: Record<Key, string>) => void (tables[lang] = texts);
export const hasTexts = (lang: Lang) => lang in tables;

export async function loadTexts(lang: Lang): Promise<void> {
  if (hasTexts(lang)) return;
  addTexts(lang, lang === "fr" ? (await import("./texts.fr")).fr : (await import("./texts.en")).en);
}

let current: Lang = remembered() ?? systemLang();
if (page) page.documentElement.lang = current;

export function setLang(lang: Lang) {
  if (lang === current) return;
  current = lang;
  if (page) page.documentElement.lang = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* per-machine convenience only */
  }
}

export const getLang = () => current;

/** Locale for dates and numbers. */
export const locale = () => (current === "fr" ? "fr-FR" : "en-US");

type Params = Record<string, string | number>;

export function t(key: Key, params?: Params): string {
  // The other language rather than nothing, should this one not be there yet.
  const text = (tables[current] ?? tables.fr ?? tables.en)?.[key] ?? key;
  return params ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m)) : text;
}

type PluralBase = { [K in Key]: K extends `${infer B}_one` ? B : never }[Key];

/** Singular or plural form; French treats 0 and 1 as singular, English only 1. {n} is filled in. */
export function tn(base: PluralBase, n: number, params?: Params): string {
  const one = current === "fr" ? n <= 1 : n === 1;
  return t(`${base}_${one ? "one" : "other"}` as Key, { n, ...params });
}
