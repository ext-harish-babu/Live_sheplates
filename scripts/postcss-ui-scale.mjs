// Computers open the site at 80% size (app/ui-scale.css). CSS zoom also shrinks vw and vh, so a full-height
// panel or a full-width band would stop at 80% of the window. This puts the factor back on every viewport unit.
const UNIT = /(-?(?:\d*\.)?\d+)(dvh|svh|lvh|dvw|svw|lvw|vh|vw|vmin|vmax)\b/g;

export default function uiScaleUnits() {
  return {
    postcssPlugin: "ui-scale-units",
    OnceExit(root) {
      root.walkDecls((decl) => {
        if (!UNIT.test(decl.value) || decl.value.includes("--ui-k") || decl.value.includes("url(")) { UNIT.lastIndex = 0; return; }
        UNIT.lastIndex = 0;
        decl.value = decl.value.replace(UNIT, "calc($1$2 * var(--ui-k, 1))");
      });
    },
  };
}
uiScaleUnits.postcss = true;
