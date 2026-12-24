// The ten shopping groups on the redesigned Marketplace. Each group maps onto
// the catalogue categories that already exist; groups with no matching
// categories yet (Ready to Cook, Snacks, Beverages, Premium & Artisan) simply
// show an empty state until vendors can list in them.
export const MARKET_GROUPS = [
  { key: "Ready to Cook", emoji: "🍳", tint: "var(--s-f9f4ea,#EAEAEA)", match: ["Ready to cook"] },
  { key: "Home Meals", emoji: "🍛", tint: "var(--s-fcf1c8,#EAEAEA)", match: ["Home food"] },
  { key: "Cloud Kitchens", emoji: "🍽️", tint: "var(--s-fff3d9,#EAEAEA)", match: ["Caterer", "Cloud kitchen"] },
  { key: "Meat & Seafood", emoji: "🍗", tint: "var(--s-ffe5e5,#EAEAEA)", match: ["Meat & fish", "Eggs"] },
  { key: "Vegetables & Fruits", emoji: "🥦", tint: "var(--s-e8f6e8,#EAEAEA)", match: ["Vegetables"] },
  { key: "Grocery & Staples", emoji: "🛍️", tint: "var(--s-f1eaff,#EAEAEA)", match: ["Groceries", "Rice & staples"] },
  { key: "Home Bakery", emoji: "🥐", tint: "var(--s-fcf1c8,#EAEAEA)", match: ["Bakery"] },
  { key: "Beverages & Dairy", emoji: "🥛", tint: "var(--s-e8f3ff,#EAEAEA)", match: ["Milk & dairy", "Beverages"] },
  { key: "Snacks", emoji: "🍿", tint: "var(--s-fff6d6,#EAEAEA)", match: ["Snacks"] },
  { key: "Premium & Artisan", emoji: "✨", tint: "var(--s-f4ecff,#EAEAEA)", match: ["Premium & artisan"] },
  { key: "Food Brands", emoji: "🏙️", tint: "var(--s-fcf1c8,#EAEAEA)", match: ["Food Brands", "Food Brand", "City-wide Brands"] },
] as const;

/** True when a product category belongs to the selected group, or equals a plain category name. */
export function groupMatches(selected: string, productCategory: string) {
  if (selected === "All") return true;
  const group = MARKET_GROUPS.find((g) => g.key === selected);
  return group ? (group.match as readonly string[]).includes(productCategory) : selected === productCategory;
}
