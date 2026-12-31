import { useState } from "react";
import type { MachineName } from "../types";
import { renameMachine, UNKNOWN_MACHINE, type NamedMachine } from "../lib/ciMachines";
import { t } from "../lib/i18n";

/** The machine whose CI the page shows (TOD-294), and its name, the user's to choose. */
export function CiMachineFilter({ onLook, machines, chosen, onChoose, names, onRename }: { /** The list is about to open. */ onLook: () => void; machines: NamedMachine[]; chosen: NamedMachine | undefined; onChoose: (id: string | null) => void; names: readonly MachineName[]; onRename: (names: MachineName[]) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const rename = () => {
    if (chosen && draft !== null && draft.trim() !== chosen.name) onRename(renameMachine(names, chosen.ids, draft));
    setDraft(null);
  };
  return (
    <span className="ci-machines">
      <select
        aria-label={t("ci.filterMachine")}
        className="settings-select"
        value={chosen?.ids[0] ?? ""}
        onPointerEnter={onLook}
        onFocus={onLook}
        onChange={(e) => {
          setDraft(null);
          onChoose(e.target.value || null);
        }}
      >
        <option value="">{t("ci.allMachines")}</option>
        {machines.map((m) => (
          <option key={m.ids[0]} value={m.ids[0]}>
            {m.name}
          </option>
        ))}
      </select>
      {chosen && !chosen.ids.includes(UNKNOWN_MACHINE) && draft === null && (
        <button className="btn-ghost small" onClick={() => setDraft(chosen.name)} title={t("ci.renameTitle")}>
          ✎ {t("ci.rename")}
        </button>
      )}
      {chosen && draft !== null && (
        <input
          autoFocus
          aria-label={t("ci.machineName")}
          title={t("ci.renameTitle")}
          value={draft}
          maxLength={100}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename();
            if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(null);
            }
          }}
        />
      )}
    </span>
  );
}
