// The names of the colours a card or a label can take, for a screen reader and the
// tooltips: a swatch has no text of its own (TOD-255).
import { t } from "./i18n";
import { LABEL_COLORS } from "./utils";

const NAMES = ["red", "orange", "yellow", "green", "teal", "blue", "violet", "pink", "grey", "brown"] as const;

/** A colour's name, or its code when it isn't one of Todoom's. */
export function colorName(color: string): string {
  const i = LABEL_COLORS.indexOf(color.toLowerCase());
  return i >= 0 && i < NAMES.length ? t(`color.${NAMES[i]}`) : color;
}
