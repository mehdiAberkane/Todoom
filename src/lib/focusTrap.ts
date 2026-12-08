// Keeping the keyboard inside a window (TOD-160).

/** What Tab can reach inside a window. */
export const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab (Shift + Tab: `back`) must be sent to stay in the window, or null
 * when the browser's own next element is inside. `items` are the window's
 * reachable elements in order; `inside` whether the focus is in the window.
 */
export function trapTarget<T>(items: T[], active: T | null, inside: boolean, back: boolean): T | null {
  if (!items.length) return null;
  const first = items[0];
  const last = items[items.length - 1];
  const at = active === null ? -1 : items.indexOf(active);
  if (!inside) return back ? last : first;
  // The window itself has the focus: forward goes on by itself, backwards would leave.
  if (at < 0) return back ? last : null;
  if (back) return active === first ? last : null;
  return active === last ? first : null;
}
