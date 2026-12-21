import { useEffect, useState } from "react";
import { getLang, hasTexts, loadTexts, setLang, type Lang } from "./i18n";

/** Shows the interface in this language; the one in use stays until its texts are read. Returns the one shown. */
export function useLanguage(wanted: Lang): Lang {
  const [, drawAgain] = useState(0);
  const shown = hasTexts(wanted) ? wanted : getLang();
  setLang(shown);
  useEffect(() => {
    if (shown === wanted) return;
    let gone = false;
    loadTexts(wanted).then(
      () => !gone && drawAgain((n) => n + 1),
      () => {}, // the language in use stays
    );
    return () => {
      gone = true;
    };
  }, [shown, wanted]);
  return shown;
}
