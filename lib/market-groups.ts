// The ten shopping groups on the redesigned Marketplace. Each group maps onto
// the catalogue categories that already exist; groups with no matching
// categories yet (Ready to Cook, Snacks, Beverages, Premium & Artisan) simply
// show an empty state until vendors can list in them.
export const MARKET_GROUPS = [
  { key: "Ready to Cook", emoji: "🍳", tint: "#EAEAEA", match: ["Ready to cook"] },
  { key: "Home Meals", emoji: "🍛", tint: "#EAEAEA", match: ["Home food"] },
  { key: "Cloud Kitchens", emoji: "🍽️", tint: "#EAEAEA", match: ["Caterer", "Cloud kitchen"] },
  { key: "Meat & Seafood", emoji: "🍗", tint: "#EAEAEA", match: ["Meat & fish", "Eggs"] },
  { key: "Vegetables & Fruits", emoji: "🥦", tint: "#EAEAEA", match: ["Vegetables"] },
  { key: "Grocery & Staples", emoji: "🛍️", tint: "#EAEAEA", match: ["Groceries", "Rice & staples"] },
  { key: "Home Bakery", emoji: "🥐", tint: "#EAEAEA", match: ["Bakery"] },
  { key: "Beverages & Dairy", emoji: "🥛", tint: "#EAEAEA", match: ["Milk & dairy", "Beverages"] },
  { key: "Snacks", emoji: "🍿", tint: "#EAEAEA", match: ["Snacks"] },
  { key: "Premium & Artisan", emoji: "✨", tint: "#EAEAEA", match: ["Premium & artisan"] },
] as const;

/** True when a product category belongs to the selected group, or equals a plain category name. */
export function groupMatches(selected: string, productCategory: string) {
  if (selected === "All") return true;
  const group = MARKET_GROUPS.find((g) => g.key === selected);
  return group ? (group.match as readonly string[]).includes(productCategory) : selected === productCategory;
}
