import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (file) => fs.readFileSync(file, "utf8");
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
const staff = read("app/theme-staff.css");

test("every staff colour variable used by shared styles is defined, and only for staff screens", () => {
  const used = new Set([...files("app"), ...files("components")].filter((file) => /\.(tsx?|css)$/.test(file) && !file.endsWith("theme-staff.css")).flatMap((file) => [...read(file).matchAll(/var\((--s-[a-z0-9-]+),/g)].map((match) => match[1])));
  assert.ok(used.size > 50, "shared styles read the staff variables");
  for (const name of used) assert.match(staff, new RegExp(`\\n  ${name}: [^;]+;`), name);
  assert.match(staff, /:root:where\(\.theme-staff, :has\(\.lp-team\)\) \{/);
});

test("vendor, operations and super admin keep their own design, and customers keep theirs", () => {
  assert.match(read("components/sheplates-v3.tsx"), /classList\.toggle\("theme-staff", Boolean\(session\) && session\?\.role !== "customer"\)/);
  assert.match(read("app/layout.tsx"), /theme-brand\.css";\s*import "\.\/theme-staff\.css";/);
  assert.match(staff, /--head-font: "Archivo Black"/);
  assert.match(read("app/theme-brand.css"), /:root:where\(:not\(\.theme-staff, :has\(\.lp-team\)\)\)/);
});
