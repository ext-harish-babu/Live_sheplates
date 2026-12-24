import { normalizeFoodType, type FoodType } from "./food-type.ts";
import { parsePlanName } from "./weekly-menu.ts";

export type StoreMenuItemLike = {
  id: string;
  name: string;
  category: string;
  description?: string;
  skuGroupName?: string;
  dietaryTags?: string[];
  foodType?: FoodType;
};

export const MENU_FILTER_CHIP = (on: boolean) =>
  `h-10 shrink-0 rounded-full px-4 text-sm font-bold transition cursor-pointer ${
    on
      ? "bg-[var(--s-202923,#174C3C)] text-white shadow-none"
      : "bg-white text-[var(--s-1e1f1a,#202827)] ring-1 ring-stone-200 hover:bg-stone-50 hover:ring-[var(--s-ebd596,#C9DDD4)]"
  }`;

export const STORE_FOOD_PREF_OPTIONS: ReadonlyArray<{ value: FoodType; label: string }> = [
  { value: "veg", label: "Veg" },
  { value: "non_veg", label: "Non-Veg" },
  { value: "egg", label: "Egg" },
];

const PRIMARY_MEAL_CATEGORIES = [
  "Breakfast",
  "Lunch",
  "Dinner",
  "Snacks",
  "Beverages",
  "Sweets & Bakery",
] as const;

const MEAL_CATEGORY_ORDER = [
  ...PRIMARY_MEAL_CATEGORIES,
  "Meals & Dishes",
  "Dairy & Curd",
  "Eggs",
  "Meat & Seafood",
  "Fresh Produce",
  "Staples & Groceries",
  "Other",
] as const;

const PRIMARY_MEAL_SET = new Set<string>(PRIMARY_MEAL_CATEGORIES);

const BREAKFAST_GROUP_SET = new Set(["breakfast package", "idli", "dosa", "pongal", "poori", "upma", "poha / aval"]);
const LUNCH_GROUP_SET = new Set(["lunch package", "meals", "biryani", "biryani bulk", "variety rice", "combo meal", "sambar", "curry / gravy"]);
const DINNER_GROUP_SET = new Set(["dinner package", "chapati", "parotta", "noodles / pasta"]);
const SNACK_GROUP_SET = new Set([
  "bajji / pakoda", "snack combo", "snacks platter", "samosa", "vadai", "cutlet",
  "murukku", "mixture", "chips", "puffs", "popcorn", "biscuits", "cookies", "rusk",
]);
const BEVERAGE_GROUP_SET = new Set(["milk", "flavoured milk", "lassi", "buttermilk", "beverage dispenser", "coffee powder", "tea powder"]);
const BAKERY_SWEET_GROUP_SET = new Set(["cakes", "pastries", "brownies", "muffins", "donuts", "cupcakes", "bread loaf", "buns", "traditional sweets", "sweets bulk"]);

export function deriveProductFoodPreference(product: StoreMenuItemLike): FoodType | null {
  const explicit = normalizeFoodType(product.foodType);
  if (explicit) return explicit;

  const plan = parsePlanName(product.name);
  if (plan) return plan.diet;

  const tags = (product.dietaryTags || []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  for (const tag of tags) {
    if (tag === "non-veg" || tag === "non veg" || tag === "non-vegetarian" || tag === "non vegetarian") return "non_veg";
    if (tag === "egg" || tag === "contains egg" || tag === "eggetarian") return "egg";
    if (tag === "veg" || tag === "vegetarian" || tag === "pure veg" || tag === "vegan") return "veg";
  }

  return null;
}

export function deriveProductMealCategory(product: StoreMenuItemLike): string | null {
  const plan = parsePlanName(product.name);
  if (plan) {
    return plan.meal === "breakfast" ? "Breakfast" : plan.meal === "lunch" ? "Lunch" : "Dinner";
  }

  const group = (product.skuGroupName || "").trim().toLowerCase();
  const searchable = [product.name, product.skuGroupName, product.description, ...(product.dietaryTags || [])]
    .filter(Boolean)
    .join(" ");

  if (group && BREAKFAST_GROUP_SET.has(group)) return "Breakfast";
  if (group && LUNCH_GROUP_SET.has(group)) return "Lunch";
  if (group && DINNER_GROUP_SET.has(group)) return "Dinner";
  if (group && SNACK_GROUP_SET.has(group)) return "Snacks";
  if (group && BEVERAGE_GROUP_SET.has(group)) return "Beverages";
  if (group && BAKERY_SWEET_GROUP_SET.has(group)) return "Sweets & Bakery";

  if (/\b(breakfast|idli|dosa|pongal|poori|upma|poha|aval|appam|uttapam|puttu|idiyappam|pancake|oats|cereal)\b/i.test(searchable)) {
    return "Breakfast";
  }
  if (/\b(lunch|meals?|thali|biryani|variety\s+rice|combo\s+meal|sambar\s+rice|curd\s+rice|lemon\s+rice|tamarind\s+rice|pulao|fried\s+rice)\b/i.test(searchable)) {
    return "Lunch";
  }
  if (/\b(dinner|chapati|roti|phulka|naan|parotta|noodles|pasta|night\s+tiffin)\b/i.test(searchable)) {
    return "Dinner";
  }
  if (product.category === "Snacks" || /\b(snacks?|bajji|pakoda|samosa|vada|vadai|cutlet|murukku|mixture|chips|puffs?|popcorn|rusk|biscuits?|cookies)\b/i.test(searchable)) {
    return "Snacks";
  }
  if (/\b(beverages?|coffee|tea|chai|lassi|buttermilk|juice|milkshake|smoothie|rose\s+milk)\b/i.test(searchable)) {
    return "Beverages";
  }
  if (product.category === "Bakery" || /\b(sweets?|halwa|laddu|payasam|mysore\s+pak|cake|pastry|pastries|brownie|muffin|donut|cupcake|dessert|bread\s+loaf|bun)\b/i.test(searchable)) {
    return "Sweets & Bakery";
  }

  switch (product.category) {
    case "Home food":
    case "Caterer":
      return "Meals & Dishes";
    case "Milk & dairy":
      return /\bmilk\b/i.test(product.name) ? "Beverages" : "Dairy & Curd";
    case "Eggs":
      return "Eggs";
    case "Meat & fish":
      return "Meat & Seafood";
    case "Vegetables":
      return "Fresh Produce";
    case "Groceries":
    case "Rice & staples":
      return "Staples & Groceries";
    default:
      return product.category ? product.category : "Other";
  }
}

export function getAvailableStoreMenuFilters(products: StoreMenuItemLike[]): {
  mealCategories: string[];
  foodPreferences: Array<{ value: FoodType; label: string }>;
} {
  const categorySet = new Set<string>();
  const prefSet = new Set<FoodType>();

  for (const product of products) {
    const cat = deriveProductMealCategory(product);
    if (cat) categorySet.add(cat);
    const pref = deriveProductFoodPreference(product);
    if (pref) prefSet.add(pref);
  }

  const orderedCategories = [
    ...MEAL_CATEGORY_ORDER.filter((c) => categorySet.has(c)),
    ...[...categorySet].filter((c) => !(MEAL_CATEGORY_ORDER as readonly string[]).includes(c)).sort(),
  ];

  // Keep filter chips meaningful: if a non-food store only has one generic non-meal bucket (e.g. only "Fresh Produce"), omit that single redundant category pill.
  const hasPrimaryMeal = orderedCategories.some((c) => PRIMARY_MEAL_SET.has(c));
  const mealCategories = hasPrimaryMeal || orderedCategories.length >= 2 ? orderedCategories : [];

  const foodPreferences = STORE_FOOD_PREF_OPTIONS.filter((opt) => prefSet.has(opt.value));

  return { mealCategories, foodPreferences };
}

export function filterStoreProducts<T extends StoreMenuItemLike>(
  products: T[],
  filters: { mealCategory: string; foodPreference: string },
): T[] {
  return products.filter((product) => {
    if (filters.mealCategory !== "all" && deriveProductMealCategory(product) !== filters.mealCategory) {
      return false;
    }
    if (filters.foodPreference !== "all" && deriveProductFoodPreference(product) !== filters.foodPreference) {
      return false;
    }
    return true;
  });
}
