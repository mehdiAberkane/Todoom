import { useState } from "react";
import { t } from "../lib/i18n";

/** Names the filter now on (TOD-166), for this board or for every board; a search has its boards already (`scoped`). */
export function SaveView({ onSave, scoped = false }: { onSave: (name: string, everyBoard: boolean) => void; scoped?: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [everyBoard, setEveryBoard] = useState(false);
  if (!open)
    return (
      <button className="btn-ghost small" onClick={() => setOpen(true)}>
        {t("views.save")}
      </button>
    );
  return (
    <form
      className="save-view"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        onSave(name.trim(), everyBoard);
        setOpen(false);
        setName("");
      }}
    >
      <input aria-label={t("views.name")} type="text" autoFocus maxLength={80} placeholder={t("views.name")} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setOpen(false))} />
      {!scoped && (
        <label>
          <input type="checkbox" checked={everyBoard} onChange={(e) => setEveryBoard(e.target.checked)} /> {t("views.everyBoard")}
        </label>
      )}
      <button type="submit" className="btn-primary small" disabled={!name.trim()}>
        {t("views.confirm")}
      </button>
    </form>
  );
}
