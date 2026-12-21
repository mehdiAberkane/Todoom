/**
 * A file dropped beside a drop area would open in the window, in place of Todoom
 * (TOD-245): refused, wherever no component took it. Text and cards still drop.
 */
export function refuseStrayDrops(target: EventTarget) {
  const refuse = (event: Event) => {
    const e = event as DragEvent;
    if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  };
  target.addEventListener("dragover", refuse);
  target.addEventListener("drop", refuse);
}
