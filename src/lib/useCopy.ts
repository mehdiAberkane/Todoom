import { useState } from "react";

/** Copies text; false when neither the clipboard API nor the older copy command works. */
async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    // Some webviews refuse the clipboard API; the older copy command still works there.
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/** "Copied" for a moment after a successful copy. */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (value: string) => {
    if (!(await copyText(value))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return { copied, copy };
}
