// The ten shopping groups on the redesigned Marketplace. Each group maps onto
// the catalogue categories that already exist; groups with no matching
// categories yet (Ready to Cook, Snacks, Beverages, Premium & Artisan) simply
// show an empty state until vendors can list in them.
export const MARKET_GROUPS = [
  { key: "Ready to Cook", emoji: "🍳", tint: "#F9F4EA", match: ["Ready to cook"] },
  { key: "Home Meals", emoji: "🍛", tint: "#FCF1C8", match: ["Home food"] },
  { key: "Cloud Kitchens", emoji: "🍽️", tint: "#FFF3D9", match: ["Caterer", "Cloud kitchen"] },
  { key: "Meat & Seafood", emoji: "🍗", tint: "#FFE5E5", match: ["Meat & fish", "Eggs"] },
  { key: "Vegetables & Fruits", emoji: "🥦", tint: "#E8F6E8", match: ["Vegetables"] },
  { key: "Grocery & Staples", emoji: "🛍️", tint: "#F1EAFF", match: ["Groceries", "Rice & staples"] },
  { key: "Home Bakery", emoji: "🥐", tint: "#FCF1C8", match: ["Bakery"] },
  { key: "Beverages & Dairy", emoji: "🥛", tint: "#E8F3FF", match: ["Milk & dairy", "Beverages"] },
  { key: "Snacks", emoji: "🍿", tint: "#FFF6D6", match: ["Snacks"] },
  { key: "Premium & Artisan", emoji: "✨", tint: "#F4ECFF", match: ["Premium & artisan"] },
  { key: "Food Brands", emoji: "🏙️", tint: "#FCF1C8", match: ["Food Brands", "Food Brand", "City-wide Brands"] },
] as const;

/** True when a product category belongs to the selected group, or equals a plain category name. */
export function groupMatches(selected: string, productCategory: string) {
  if (selected === "All") return true;
  const group = MARKET_GROUPS.find((g) => g.key === selected);
  return group ? (group.match as readonly string[]).includes(productCategory) : selected === productCategory;
}
