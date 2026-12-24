/** How much the page is shrunk (0.8 on computers, 1 on phones). Screen measurements must be divided by it. */
export function uiScale(): number {
  return typeof document === "undefined" ? 1 : Number(getComputedStyle(document.documentElement).zoom) || 1;
}
