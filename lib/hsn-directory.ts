import { HSN_DIRECTORY_ENTRIES, type HsnDirectoryEntry } from "./hsn-directory-data.ts";

export type { HsnDirectoryEntry };

export const HOME_CHEF_DEFAULT_HSN = "996331";
export const HOME_CHEF_DEFAULT_GST_RATE = 5;

export const HOME_CHEF_SAC_ENTRY: HsnDirectoryEntry = {
  id: "SAC:996331",
  schedule: "SAC",
  sNo: "996331",
  hsnHeading: "996331",
  primaryCode: "996331",
  codes: ["996331"],
  description:
    "Services provided by restaurants, cafes, eating joints and home-cooked meal providers including weekly meal plans & takeaway",
  cgstRate: 2.5,
  sgstRate: 2.5,
  igstRate: 5,
};

const ALL_ENTRIES_WITH_SAC: readonly HsnDirectoryEntry[] = [
  HOME_CHEF_SAC_ENTRY,
  ...HSN_DIRECTORY_ENTRIES,
];

const ENTRY_BY_ID = new Map<string, HsnDirectoryEntry>(
  ALL_ENTRIES_WITH_SAC.map((entry) => [entry.id, entry])
);

/**
 * Normalizes an HSN/SAC code strictly as text so leading zeros (e.g. "0401", "0407", "0701")
 * are always preserved and never coerced to a number.
 */
export function normalizeHsnCodePreserveZeros(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const compact = String(raw).trim().replace(/[\s-]+/g, "");
  if (!compact) return null;
  if (!/^\d{4,8}$/.test(compact)) return null;
  return compact;
}

/**
 * Formats an HSN code string safely for CSV/Excel export or UI display without dropping leading zeros.
 */
export function isValidDirectoryHsn(hsn: unknown): boolean {
  return normalizeHsnCodePreserveZeros(hsn) !== null;
}

export interface HsnLookupInput {
  vendorType?: string | null;
  category?: string | null;
  skuGroup?: string | null;
  productName?: string | null;
  description?: string | null;
  isWeeklyPlan?: boolean;
  prePackaged?: boolean;
}

export interface HsnLookupResult {
  status: "matched" | "no_reliable_match";
  source: "home_chef_default" | "curated_directory" | "directory_search" | "none";
  confidence: "high" | "medium" | "none";
  hsnCode: string | null;
  gstRate: number | null;
  entry: HsnDirectoryEntry | null;
  alternatives: HsnDirectoryEntry[];
  reason: string;
}

interface CuratedRule {
  id: string;
  entryId: string;
  altEntryIds?: string[];
  categories?: string[];
  /** Keywords/phrases matched on word boundaries in normalized product text. */
  keywords: string[];
  /** Exclude if any of these terms appear (e.g., plain bread vs pizza bread / cake). */
  exclude?: string[];
  confidence?: "high" | "medium";
  reason: string;
}

// Verified references mapping Sheplates product terms to exact rows in HSN_DIRECTORY_ENTRIES.
const CURATED_RULES: CuratedRule[] = [
  // ---- Bakery (Home Bakers & Bakery category) ----
  {
    id: "pizza-bread",
    entryId: "I:99",
    keywords: ["pizza bread", "pizza base"],
    confidence: "high",
    reason: "Schedule I (S.No. 99): Pizza bread (HSN 1905, 5% GST)",
  },
  {
    id: "rusk-toast",
    entryId: "I:100",
    keywords: ["rusk", "rusks", "toasted bread", "milk toast", "suji toast", "khari", "khara biscuit"],
    confidence: "high",
    reason: "Schedule I (S.No. 100): Rusks, toasted bread and similar toasted products (HSN 19054000, 5% GST)",
  },
  {
    id: "baking-mix-dough",
    entryId: "I:96",
    keywords: ["cake mix", "bread mix", "brownie mix", "pancake mix", "baking mix", "pizza dough", "bread dough", "cookie dough"],
    confidence: "high",
    reason: "Schedule I (S.No. 96): Mixes and doughs for bread, pastry & bakers' wares (HSN 19012000, 5% GST)",
  },
  {
    id: "khakhra-roti-chapatti",
    entryId: "I:99A",
    keywords: ["khakhra", "chapatti", "chapati", "roti", "phulka", "paratha", "thepla"],
    confidence: "high",
    reason: "Schedule I (S.No. 99A): Khakhra, plain chapatti or roti (HSN 1905, 5% GST)",
  },
  {
    id: "papad-appalam",
    entryId: "Nil rate:96",
    keywords: ["papad", "pappad", "appalam", "happala", "fryums papad"],
    confidence: "high",
    reason: "Nil Rate (S.No. 96): Pappad by whatever name known (HSN 1905, 0% GST)",
  },
  {
    id: "bakery-cake-pastry-biscuit",
    entryId: "III:16",
    altEntryIds: ["Nil rate:97", "I:100"],
    keywords: [
      "cake", "cakes", "cupcake", "cupcakes", "pastry", "pastries", "brownie", "brownies",
      "muffin", "muffins", "tart", "tarts", "pie", "cookie", "cookies", "biscuit", "biscuits",
      "wafer", "wafers", "macaron", "macarons", "croissant", "donut", "doughnut", "plum cake",
      "sponge cake", "fruit cake", "cheesecake", "blondie", "shortbread", "nankhatai", "cake pop",
      "truffle ball", "garlic bread",
    ],
    exclude: ["cake mix", "brownie mix"],
    confidence: "high",
    reason: "Schedule III (S.No. 16): Pastry, cakes, biscuits and other bakers' wares (HSN 1905, 18% GST)",
  },
  {
    id: "plain-bread-bun-pav",
    entryId: "Nil rate:97",
    altEntryIds: ["I:99", "III:16"],
    keywords: [
      "bread", "white bread", "brown bread", "whole wheat bread", "multigrain bread",
      "milk bread", "sandwich bread", "sourdough", "sourdough loaf", "bread loaf", "pav", "ladi pav",
      "bun", "buns", "dinner roll", "baguette", "focaccia", "ciabatta", "brioche loaf",
    ],
    exclude: ["pizza bread", "toasted bread", "rusk", "garlic bread", "banana bread", "bread mix", "sweet bread", "bread pakora", "bread omelette"],
    confidence: "high",
    reason: "Nil Rate (S.No. 97): Plain bread except pizza bread/served for consumption (HSN 1905, 0% GST)",
  },

  // ---- Snacks, Sweets & Batters ----
  {
    id: "batter-roasted-gram-podi",
    entryId: "I:100A",
    keywords: [
      "idli batter", "dosa batter", "idly batter", "adai batter", "pesarattu batter",
      "chutney powder", "idli podi", "idly podi", "paruppu podi", "milagai podi",
      "gunpowder", "roasted gram", "dalia", "pottukadalai",
    ],
    confidence: "high",
    reason: "Schedule I (S.No. 100A): Roasted gram, idli/dosa batter, chutney powder (HSN 2106, 5% GST)",
  },
  {
    id: "sweetmeats-mithai",
    entryId: "I:101",
    keywords: [
      "sweetmeat", "sweetmeats", "mithai", "laddu", "laddoo", "besan laddu", "boondi laddu",
      "rava laddu", "mysore pak", "halwa", "badam halwa", "carrot halwa", "tirunelveli halwa",
      "barfi", "burfi", "kaju katli", "peda", "kalakand", "gulab jamun", "rasgulla", "rasmalai",
      "jalebi", "jangiri", "badusha", "modak", "kozhukattai", "athirasam", "adhirasam", "poli",
      "puran poli", "soan papdi", "chikki", "peanut chikki", "kadalai mittai",
    ],
    confidence: "high",
    reason: "Schedule I (S.No. 101): Sweetmeats / traditional Indian sweets (HSN 210690, 5% GST)",
  },
  {
    id: "namkeen-mixture-murukku",
    entryId: "II:46",
    altEntryIds: ["I:101A"],
    keywords: [
      "namkeen", "namkeens", "bhujia", "mixture", "madras mixture", "cornflakes mixture",
      "sev", "oomapodi", "murukku", "chakli", "thattai", "seedai", "cheedai", "ribbon pakoda",
      "kara boondi", "chana dal snack", "moong dal snack", "kodbale", "nipattu", "shakarpara",
    ],
    confidence: "high",
    reason: "Schedule II (S.No. 46): Namkeens, bhujia, mixture pre-packaged (HSN 210690, 12% GST; 5% if unpackaged)",
  },
  {
    id: "puffed-flattened-rice",
    entryId: "I:98A",
    altEntryIds: ["Nil rate:95"],
    keywords: ["puffed rice", "murmura", "muri", "pori", "poha", "aval", "chira", "beaten rice", "flattened rice"],
    confidence: "high",
    reason: "Schedule I (S.No. 98A): Puffed rice / beaten rice pre-packaged (HSN 1904, 5% GST; 0% if unpackaged)",
  },
  {
    id: "chocolate-sugar-confectionery",
    entryId: "III:12",
    altEntryIds: ["II:32AA"],
    keywords: ["candy", "toffee", "lollipop", "fudge", "marshmallow", "sugar confectionery", "gummies"],
    confidence: "medium",
    reason: "Schedule III (S.No. 12): Sugar confectionery (HSN 1704, 18% GST)",
  },

  // ---- Dairy & Eggs (preserves leading zero '04xx') ----
  {
    id: "uht-milk",
    entryId: "I:7",
    altEntryIds: ["Nil rate:25"],
    keywords: ["uht milk", "tetra pack milk", "long life milk"],
    confidence: "high",
    reason: "Schedule I (S.No. 7): Ultra High Temperature (UHT) milk (HSN 0401, 5% GST)",
  },
  {
    id: "condensed-milk",
    entryId: "II:11",
    keywords: ["condensed milk", "milkmaid", "evaporated milk"],
    confidence: "high",
    reason: "Schedule II (S.No. 11): Condensed milk (HSN 04029110, 12% GST)",
  },
  {
    id: "milk-powder-cream",
    entryId: "I:8",
    keywords: ["milk powder", "skimmed milk powder", "dairy cream", "fresh cream", "whipping cream", "malai"],
    exclude: ["ice cream"],
    confidence: "high",
    reason: "Schedule I (S.No. 8): Milk & cream concentrated / sweetened (HSN 0402, 5% GST)",
  },
  {
    id: "fresh-milk",
    entryId: "Nil rate:25",
    altEntryIds: ["I:7"],
    keywords: [
      "milk", "cow milk", "buffalo milk", "fresh milk", "farm milk", "a2 milk",
      "pasteurised milk", "pasteurized milk", "toned milk", "full cream milk", "raw milk",
    ],
    exclude: ["uht", "condensed", "powder", "chocolate", "badam milk", "rose milk", "soya milk", "almond milk", "milk bread", "milk cake", "coconut milk"],
    confidence: "high",
    reason: "Nil Rate (S.No. 25): Fresh & pasteurised milk (HSN 0401, 0% GST)",
  },
  {
    id: "yoghurt",
    entryId: "I:9",
    altEntryIds: ["I:9A", "Nil rate:26"],
    keywords: ["yoghurt", "yogurt", "greek yogurt", "greek yoghurt", "flavoured yoghurt", "kefir", "shrikhand"],
    confidence: "high",
    reason: "Schedule I (S.No. 9): Yoghurt & fermented milk (HSN 0403, 5% GST)",
  },
  {
    id: "curd-lassi-buttermilk",
    entryId: "I:9A",
    altEntryIds: ["Nil rate:26"],
    keywords: ["curd", "dahi", "thayir", "lassi", "buttermilk", "chaas", "mor", "neer mor", "spiced buttermilk"],
    confidence: "high",
    reason: "Schedule I (S.No. 9A): Curd, Lassi, Buttermilk pre-packaged (HSN 0403, 5% GST; 0% if unpackaged)",
  },
  {
    id: "butter-ghee",
    entryId: "II:12",
    keywords: ["ghee", "cow ghee", "a2 ghee", "buffalo ghee", "butter", "white butter", "unsalted butter", "salted butter", "makkhan"],
    exclude: ["peanut butter", "almond butter", "cocoa butter", "buttermilk", "butter chicken", "butter naan", "butter biscuit"],
    confidence: "high",
    reason: "Schedule II (S.No. 12): Butter and ghee derived from milk (HSN 0405, 12% GST)",
  },
  {
    id: "cheese",
    entryId: "II:13",
    altEntryIds: ["I:11"],
    keywords: ["cheese", "cheddar", "mozzarella", "parmesan", "cheese slice", "cheese block", "cream cheese", "processed cheese"],
    exclude: ["cheesecake", "cottage cheese"],
    confidence: "high",
    reason: "Schedule II (S.No. 13): Cheese (HSN 0406, 12% GST)",
  },
  {
    id: "paneer-chena",
    entryId: "I:11",
    altEntryIds: ["Nil rate:27"],
    keywords: ["paneer", "malai paneer", "fresh paneer", "chena", "chhena", "cottage cheese"],
    exclude: ["paneer butter masala", "paneer tikka", "paneer biryani", "palak paneer"],
    confidence: "high",
    reason: "Schedule I (S.No. 11): Chena or paneer pre-packaged (HSN 0406, 5% GST; 0% if unpackaged)",
  },
  {
    id: "eggs-in-shell",
    entryId: "Nil rate:28",
    altEntryIds: ["I:12"],
    keywords: [
      "egg", "eggs", "country egg", "country eggs", "nattu kozhi egg", "brown egg", "brown eggs",
      "white egg", "white eggs", "hen egg", "duck egg", "quail egg", "farm egg", "tray of eggs",
      "boiled egg", "organic egg",
    ],
    exclude: ["eggless", "egg curry", "egg biryani", "egg rice", "egg roast", "egg puff", "noodle"],
    confidence: "high",
    reason: "Nil Rate (S.No. 28): Birds' eggs in shell, fresh, preserved or cooked (HSN 0407, 0% GST)",
  },
  {
    id: "natural-honey",
    entryId: "I:13",
    altEntryIds: ["Nil rate:29"],
    keywords: ["honey", "wild honey", "forest honey", "natural honey", "raw honey", "organic honey"],
    exclude: ["honey cake", "honey chilli"],
    confidence: "high",
    reason: "Schedule I (S.No. 13): Natural honey pre-packaged (HSN 0409, 5% GST; 0% if unpackaged)",
  },

  // ---- Meat & Fish (preserves leading zero '02xx' / '03xx') ----
  {
    id: "fresh-fish-seafood",
    entryId: "Nil rate:20",
    altEntryIds: ["Nil rate:21", "I:2"],
    keywords: [
      "fish", "rohu", "katla", "catla", "seer fish", "vanjaram", "neymeen", "pomfret", "sardine",
      "mathi", "mackerel", "ayila", "anchovy", "nethili", "tuna", "tilapia", "salmon", "basa",
      "prawn", "prawns", "shrimp", "crab", "lobster", "squid", "cuttlefish", "fish fillet", "fish curry cut",
    ],
    exclude: ["fish curry", "fish fry", "fish biryani", "fish pickle", "dry fish masala"],
    confidence: "high",
    reason: "Nil Rate (S.No. 20/21): Fresh or chilled fish & seafood (HSN 0302, 0% GST; 5% if pre-packaged frozen)",
  },
  {
    id: "fresh-meat-poultry",
    entryId: "Nil rate:8",
    altEntryIds: ["I:1"],
    keywords: [
      "chicken", "broiler chicken", "country chicken", "nattu kozhi", "chicken breast", "chicken drumstick",
      "chicken curry cut", "boneless chicken", "mutton", "goat meat", "lamb", "mutton curry cut",
      "keema", "minced meat", "pork", "duck meat", "turkey", "quail meat",
    ],
    exclude: ["chicken biryani", "butter chicken", "chicken curry", "chicken 65", "chicken fry", "chicken roast", "mutton biryani", "mutton curry", "chicken pickle", "chicken puff"],
    confidence: "high",
    reason: "Nil Rate (S.No. 8): Fresh or chilled meat & poultry (HSN 0203–0207, 0% GST; 5% if pre-packaged frozen)",
  },

  // ---- Fresh Vegetables (preserves leading zero '07xx') ----
  {
    id: "veg-potato",
    entryId: "Nil rate:35",
    keywords: ["potato", "potatoes", "baby potato", "aloo", "urulaikizhangu"],
    exclude: ["potato chips", "potato masala", "aloo gobi", "aloo paratha", "french fries"],
    confidence: "high",
    reason: "Nil Rate (S.No. 35): Potatoes fresh or chilled (HSN 0701, 0% GST)",
  },
  {
    id: "veg-tomato",
    entryId: "Nil rate:36",
    keywords: ["tomato", "tomatoes", "cherry tomato", "nattu thakkali", "thakkali"],
    exclude: ["tomato puree", "tomato ketchup", "tomato sauce", "tomato pickle", "tomato rice", "tomato soup"],
    confidence: "high",
    reason: "Nil Rate (S.No. 36): Tomatoes fresh or chilled (HSN 0702, 0% GST)",
  },
  {
    id: "veg-onion-garlic",
    entryId: "Nil rate:37",
    keywords: ["onion", "onions", "shallot", "shallots", "small onion", "sambar onion", "garlic", "poondu", "leek"],
    exclude: ["onion pakoda", "garlic bread", "garlic pickle", "garlic powder", "fried onion"],
    confidence: "high",
    reason: "Nil Rate (S.No. 37): Onions, shallots, garlic, leeks fresh or chilled (HSN 0703, 0% GST)",
  },
  {
    id: "veg-brassica",
    entryId: "Nil rate:38",
    keywords: ["cabbage", "cauliflower", "gobi", "broccoli", "kale", "kohlrabi", "knol khol", "brussels sprout"],
    exclude: ["gobi 65", "gobi manchurian"],
    confidence: "high",
    reason: "Nil Rate (S.No. 38): Cabbages, cauliflowers, broccoli fresh or chilled (HSN 0704, 0% GST)",
  },
  {
    id: "veg-lettuce",
    entryId: "Nil rate:39",
    keywords: ["lettuce", "iceberg lettuce", "romaine", "chicory"],
    confidence: "high",
    reason: "Nil Rate (S.No. 39): Lettuce & chicory fresh or chilled (HSN 0705, 0% GST)",
  },
  {
    id: "veg-roots",
    entryId: "Nil rate:40",
    keywords: ["carrot", "carrots", "beetroot", "radish", "mooli", "mullangi", "turnip", "celeriac"],
    exclude: ["carrot halwa", "carrot cake"],
    confidence: "high",
    reason: "Nil Rate (S.No. 40): Carrots, beetroot, radish fresh or chilled (HSN 0706, 0% GST)",
  },
  {
    id: "veg-cucumber",
    entryId: "Nil rate:41",
    keywords: ["cucumber", "cucumbers", "gherkin", "vellarikkai", "kheera"],
    confidence: "high",
    reason: "Nil Rate (S.No. 41): Cucumbers & gherkins fresh or chilled (HSN 0707, 0% GST)",
  },
  {
    id: "veg-peas-beans-fresh",
    entryId: "Nil rate:42",
    keywords: ["green peas", "peas", "french beans", "cluster beans", "broad beans", "avarakkai", "kothavarangai", "green beans"],
    confidence: "high",
    reason: "Nil Rate (S.No. 42): Fresh leguminous vegetables (HSN 0708, 0% GST)",
  },
  {
    id: "veg-other-fresh",
    entryId: "Nil rate:43",
    keywords: [
      "brinjal", "eggplant", "kathirikai", "okra", "bhindi", "ladies finger", "lady finger", "vendakkai",
      "capsicum", "bell pepper", "spinach", "palak", "keerai", "amaranth", "coriander leaves", "mint",
      "pudina", "curry leaves", "drumstick", "murungakkai", "pumpkin", "bottle gourd", "sorakkai",
      "bitter gourd", "pavakkai", "ridge gourd", "peerkangai", "snake gourd", "ash gourd", "ivygourd",
      "kovakkai", "chow chow", "mushroom", "sweet corn", "baby corn", "green chilli",
    ],
    exclude: ["mushroom biryani", "palak paneer", "pickle", "curry"],
    confidence: "high",
    reason: "Nil Rate (S.No. 43): Other vegetables fresh or chilled (HSN 0709, 0% GST)",
  },
  {
    id: "veg-sweet-potato-tapioca",
    entryId: "Nil rate:46",
    altEntryIds: ["I:26"],
    keywords: ["sweet potato", "tapioca", "kappa", "cassava", "yam", "senai kizhangu", "elephant foot yam", "colocasia", "arbi"],
    confidence: "high",
    reason: "Nil Rate (S.No. 46): Sweet potatoes, tapioca & tubers fresh (HSN 0714, 0% GST)",
  },

  // ---- Fresh Fruits & Dry Fruits (preserves leading zero '08xx') ----
  {
    id: "fruit-coconut",
    entryId: "Nil rate:47",
    altEntryIds: ["I:27"],
    keywords: ["coconut", "fresh coconut", "grated coconut", "copra"],
    exclude: ["coconut oil", "coconut milk", "coconut burfi", "coconut laddu", "tender coconut water", "chutney"],
    confidence: "high",
    reason: "Nil Rate (S.No. 47): Coconuts fresh or dried (HSN 0801, 0% GST)",
  },
  {
    id: "nuts-cashew",
    entryId: "I:27",
    keywords: ["cashew", "cashews", "cashew nut", "kaju", "desiccated coconut"],
    exclude: ["kaju katli", "cashew burfi"],
    confidence: "high",
    reason: "Schedule I (S.No. 27): Cashew nuts & desiccated coconut (HSN 0801, 5% GST)",
  },
  {
    id: "nuts-almonds-walnuts",
    entryId: "II:15",
    altEntryIds: ["I:29A", "Nil rate:49"],
    keywords: ["almond", "almonds", "badam", "pistachio", "pista", "hazelnut", "walnut", "walnuts", "mixed dry fruits", "dry fruits"],
    exclude: ["badam milk", "badam halwa"],
    confidence: "high",
    reason: "Schedule II (S.No. 15): Almonds, pistachios & other dried nuts (HSN 0802, 12% GST)",
  },
  {
    id: "fruit-banana",
    entryId: "Nil rate:50",
    keywords: ["banana", "bananas", "plantain", "vazhaipazham", "raw banana", "nendran", "elaichi banana", "robusta banana"],
    exclude: ["banana chips", "banana cake", "banana bread"],
    confidence: "high",
    reason: "Nil Rate (S.No. 50): Bananas & plantains fresh or dried (HSN 0803, 0% GST)",
  },
  {
    id: "fruit-mango-dates-guava",
    entryId: "Nil rate:51",
    altEntryIds: ["II:16"],
    keywords: ["mango", "mangoes", "alphonso", "banganapalli", "guava", "pineapple", "avocado", "dates", "fig", "mangosteen"],
    exclude: ["mango pickle", "mango juice", "amchur", "dried dates"],
    confidence: "high",
    reason: "Nil Rate (S.No. 51): Mango, guava, pineapple, avocado, fresh dates (HSN 0804, 0% GST)",
  },
  {
    id: "fruit-citrus",
    entryId: "Nil rate:52",
    keywords: ["orange", "oranges", "mosambi", "sweet lime", "lemon", "lemons", "lime", "mandarin", "kinnow", "tangerine"],
    exclude: ["lemon pickle", "lemon rice", "orange juice"],
    confidence: "high",
    reason: "Nil Rate (S.No. 52): Citrus fruits fresh (HSN 0805, 0% GST)",
  },
  {
    id: "raisins",
    entryId: "I:31",
    keywords: ["raisin", "raisins", "kishmish", "dried grapes", "dry grapes"],
    confidence: "high",
    reason: "Schedule I (S.No. 31): Dried grapes / raisins (HSN 0806, 5% GST)",
  },
  {
    id: "fruit-grapes",
    entryId: "Nil rate:53",
    altEntryIds: ["I:31"],
    keywords: ["grape", "grapes", "black grapes", "green grapes", "paneer grapes"],
    confidence: "high",
    reason: "Nil Rate (S.No. 53): Grapes fresh (HSN 0806, 0% GST)",
  },
  {
    id: "fruit-melon-papaya",
    entryId: "Nil rate:54",
    keywords: ["watermelon", "muskmelon", "cantaloupe", "papaya", "papaws"],
    confidence: "high",
    reason: "Nil Rate (S.No. 54): Melons & papayas fresh (HSN 0807, 0% GST)",
  },
  {
    id: "fruit-apple-pear",
    entryId: "Nil rate:55",
    keywords: ["apple", "apples", "pear", "pears", "shimla apple", "washington apple", "fuji apple"],
    exclude: ["apple pie", "apple juice", "pineapple"],
    confidence: "high",
    reason: "Nil Rate (S.No. 55): Apples & pears fresh (HSN 0808, 0% GST)",
  },
  {
    id: "fruit-stone",
    entryId: "Nil rate:56",
    keywords: ["cherry", "cherries", "peach", "peaches", "plum", "plums", "apricot", "apricots", "nectarine"],
    exclude: ["plum cake"],
    confidence: "high",
    reason: "Nil Rate (S.No. 56): Apricots, cherries, peaches, plums fresh (HSN 0809, 0% GST)",
  },
  {
    id: "fruit-other-fresh",
    entryId: "Nil rate:57",
    keywords: ["pomegranate", "anar", "strawberry", "strawberries", "kiwi", "jackfruit", "sapota", "chikoo", "custard apple", "dragon fruit", "blueberry", "lychee", "litchi", "jamun fruit"],
    confidence: "high",
    reason: "Nil Rate (S.No. 57): Fresh fruits n.e.s. (HSN 0810, 0% GST)",
  },
  {
    id: "dried-tamarind",
    entryId: "Nil rate:57A",
    keywords: ["tamarind", "imli", "puli", "seedless tamarind"],
    exclude: ["tamarind rice", "tamarind paste", "puliyodharai"],
    confidence: "high",
    reason: "Nil Rate (S.No. 57A): Tamarind dried (HSN 0813, 0% GST)",
  },

  // ---- Coffee, Tea & Spices (preserves leading zero '09xx') ----
  {
    id: "roasted-coffee",
    entryId: "I:35",
    altEntryIds: ["Nil rate:60"],
    keywords: ["coffee powder", "filter coffee", "roasted coffee", "ground coffee", "coffee beans", "instant coffee"],
    exclude: ["coffee cake", "cold coffee"],
    confidence: "high",
    reason: "Schedule I (S.No. 35): Roasted coffee (HSN 0901, 5% GST)",
  },
  {
    id: "tea",
    entryId: "I:36",
    keywords: ["tea powder", "tea leaves", "dust tea", "green tea", "black tea", "masala chai powder", "assam tea", "darjeeling tea", "tea"],
    exclude: ["chai", "ice tea", "iced tea", "tea cake"],
    confidence: "high",
    reason: "Schedule I (S.No. 36): Tea (HSN 0902, 5% GST)",
  },
  {
    id: "spice-pepper-chilli",
    entryId: "I:38",
    keywords: ["black pepper", "peppercorn", "pepper powder", "red chilli", "chilli powder", "kashmiri chilli", "cayenne", "paprika", "dried chilli", "mirchi powder"],
    confidence: "high",
    reason: "Schedule I (S.No. 38): Pepper and dried/ground chillies (HSN 0904, 5% GST)",
  },
  {
    id: "spice-cinnamon",
    entryId: "I:40",
    keywords: ["cinnamon", "pattai", "dalchini"],
    exclude: ["cinnamon roll"],
    confidence: "high",
    reason: "Schedule I (S.No. 40): Cinnamon (HSN 0906, 5% GST)",
  },
  {
    id: "spice-cloves",
    entryId: "I:41",
    keywords: ["clove", "cloves", "krambu", "laung"],
    confidence: "high",
    reason: "Schedule I (S.No. 41): Cloves (HSN 0907, 5% GST)",
  },
  {
    id: "spice-cardamom-nutmeg",
    entryId: "I:42",
    keywords: ["cardamom", "elaichi", "elakkai", "nutmeg", "jaiphal", "mace", "javitri"],
    confidence: "high",
    reason: "Schedule I (S.No. 42): Nutmeg, mace & cardamoms (HSN 0908, 5% GST)",
  },
  {
    id: "spice-coriander-cumin-fennel",
    entryId: "I:43",
    keywords: ["coriander powder", "dhania", "coriander seed", "cumin", "jeera", "seeragam", "fennel", "saunf", "sombu", "caraway"],
    confidence: "high",
    reason: "Schedule I (S.No. 43): Coriander, cumin & fennel seeds (HSN 0909, 5% GST)",
  },
  {
    id: "spice-turmeric-ginger-masala",
    entryId: "I:44",
    keywords: [
      "turmeric powder", "haldi", "manjal", "dry ginger", "ginger powder", "saffron", "kesar",
      "garam masala", "sambar powder", "rasam powder", "biryani masala", "curry powder", "masala powder",
      "bay leaf", "tej patta", "fenugreek", "methi seeds",
    ],
    confidence: "high",
    reason: "Schedule I (S.No. 44): Spices, turmeric/ginger powder & curry mixtures (HSN 0910, 5% GST)",
  },

  // ---- Pulses, Rice, Millets, Flours, Jaggery, Sugar & Oils ----
  {
    id: "pulses-dal",
    entryId: "I:25",
    altEntryIds: ["Nil rate:45"],
    keywords: [
      "toor dal", "tuvar dal", "arhar dal", "moong dal", "urad dal", "chana dal", "masoor dal",
      "rajma", "kabuli chana", "chickpea", "chickpeas", "kollu", "horse gram", "black gram",
      "green gram", "lentils", "dal", "dhal", "pulses",
    ],
    exclude: ["dal fry", "dal tadka", "dal makhani", "dal rice"],
    confidence: "high",
    reason: "Schedule I (S.No. 25): Dried pulses/dal pre-packaged (HSN 0713, 5% GST; 0% if unpackaged)",
  },
  {
    id: "rice",
    entryId: "I:51",
    altEntryIds: ["Nil rate:70"],
    keywords: [
      "rice", "basmati", "basmati rice", "sona masoori", "ponni", "ponni rice", "boiled rice",
      "raw rice", "idli rice", "idly rice", "seeraga samba", "matta rice", "red rice", "brown rice",
      "black rice", "kolam rice",
    ],
    exclude: ["fried rice", "lemon rice", "curd rice", "tomato rice", "biryani", "rice flour", "puffed rice", "beaten rice", "flattened rice", "rice paper", "rice bran"],
    confidence: "high",
    reason: "Schedule I (S.No. 51): Rice pre-packaged & labelled (HSN 1006, 5% GST; 0% if unpackaged)",
  },
  {
    id: "wheat-grain",
    entryId: "I:46",
    keywords: ["wheat", "whole wheat", "samba wheat", "khapli wheat"],
    exclude: ["wheat flour", "wheat bread", "bulgar wheat"],
    confidence: "high",
    reason: "Schedule I (S.No. 46): Wheat pre-packaged (HSN 1001, 5% GST)",
  },
  {
    id: "millets",
    entryId: "I:53",
    keywords: [
      "millet", "millets", "ragi", "finger millet", "bajra", "pearl millet", "kambu", "jowar",
      "sorghum", "foxtail millet", "thinai", "little millet", "samai", "kodo millet", "varagu",
      "barnyard millet", "kuthiraivali", "quinoa", "buckwheat",
    ],
    exclude: ["ragi flour", "ragi malt", "millet laddu", "millet cookie"],
    confidence: "high",
    reason: "Schedule I (S.No. 53): Millets & buckwheat pre-packaged (HSN 1008, 5% GST)",
  },
  {
    id: "wheat-flour-atta-maida",
    entryId: "I:54",
    keywords: ["wheat flour", "atta", "whole wheat atta", "chakki atta", "maida", "all purpose flour"],
    confidence: "high",
    reason: "Schedule I (S.No. 54): Wheat or meslin flour pre-packaged (HSN 1101, 5% GST)",
  },
  {
    id: "cereal-flours",
    entryId: "I:55",
    altEntryIds: ["Nil rate:78"],
    keywords: ["rice flour", "idiyappam flour", "ragi flour", "millet flour", "corn flour", "maize flour", "jowar flour", "bajra flour", "besan", "gram flour"],
    confidence: "high",
    reason: "Schedule I (S.No. 55): Cereal flours pre-packaged (HSN 1102, 5% GST)",
  },
  {
    id: "rava-suji-dalia",
    entryId: "I:56",
    altEntryIds: ["Nil rate:75"],
    keywords: ["rava", "suji", "sooji", "semolina", "bombay rava", "bansi rava", "samba rava", "dalia", "broken wheat", "oats"],
    confidence: "high",
    reason: "Schedule I (S.No. 56): Suji, rava, dalia pre-packaged (HSN 1103, 5% GST)",
  },
  {
    id: "jaggery",
    entryId: "I:91A",
    altEntryIds: ["Nil rate:94"],
    keywords: ["jaggery", "gur", "vellam", "palm jaggery", "karupatti", "nattu sakkarai", "cane jaggery", "jaggery powder"],
    confidence: "high",
    reason: "Schedule I (S.No. 91A): Jaggery pre-packaged (HSN 1701, 5% GST; 0% if unpackaged)",
  },
  {
    id: "sugar",
    entryId: "I:91",
    keywords: ["sugar", "cane sugar", "white sugar", "brown sugar", "icing sugar", "castor sugar", "organic sugar"],
    exclude: ["sugar free", "sugar confectionery"],
    confidence: "high",
    reason: "Schedule I (S.No. 91): Beet or cane sugar (HSN 1701, 5% GST)",
  },
  {
    id: "oil-groundnut",
    entryId: "I:80",
    keywords: ["groundnut oil", "peanut oil", "kadalai ennai"],
    confidence: "high",
    reason: "Schedule I (S.No. 80): Ground-nut oil (HSN 1508, 5% GST)",
  },
  {
    id: "oil-olive",
    entryId: "I:81",
    keywords: ["olive oil", "extra virgin olive oil"],
    confidence: "high",
    reason: "Schedule I (S.No. 81): Olive oil (HSN 1509, 5% GST)",
  },
  {
    id: "oil-sunflower",
    entryId: "I:84",
    keywords: ["sunflower oil", "safflower oil", "cottonseed oil"],
    confidence: "high",
    reason: "Schedule I (S.No. 84): Sunflower-seed / safflower oil (HSN 1512, 5% GST)",
  },
  {
    id: "oil-coconut",
    entryId: "I:85",
    keywords: ["coconut oil", "virgin coconut oil", "cold pressed coconut oil"],
    confidence: "high",
    reason: "Schedule I (S.No. 85): Coconut oil (HSN 1513, 5% GST)",
  },
  {
    id: "oil-mustard",
    entryId: "I:86",
    keywords: ["mustard oil", "kachi ghani", "sarson oil"],
    confidence: "high",
    reason: "Schedule I (S.No. 86): Mustard / colza oil (HSN 1514, 5% GST)",
  },
  {
    id: "oil-sesame-gingelly",
    entryId: "I:87",
    keywords: ["sesame oil", "gingelly oil", "nallennai", "til oil", "rice bran oil"],
    confidence: "high",
    reason: "Schedule I (S.No. 87): Sesame / other fixed vegetable oils (HSN 1515, 5% GST)",
  },

  // ---- Pickles, Jams, Juices & Salt ----
  {
    id: "pickles",
    entryId: "II:33",
    keywords: ["pickle", "pickles", "achaar", "oorugai", "mango pickle", "lemon pickle", "garlic pickle", "avakkai", "thokku"],
    confidence: "high",
    reason: "Schedule II (S.No. 33): Vegetables/fruit preserved by vinegar/acetic acid (HSN 2001, 12% GST)",
  },
  {
    id: "jam-marmalade-jelly",
    entryId: "II:39",
    keywords: ["jam", "fruit jam", "marmalade", "fruit jelly", "fruit puree", "guava jelly", "strawberry jam", "mango jam"],
    exclude: ["gulab jamun"],
    confidence: "high",
    reason: "Schedule II (S.No. 39): Jams, fruit jellies & marmalades (HSN 2007, 12% GST)",
  },
  {
    id: "fruit-juice",
    entryId: "II:41",
    altEntryIds: ["II:48"],
    keywords: ["fruit juice", "orange juice", "apple juice", "mango juice", "pomegranate juice", "fresh juice", "vegetable juice"],
    confidence: "high",
    reason: "Schedule II (S.No. 41): Unfermented fruit or vegetable juices (HSN 2009, 12% GST)",
  },
  {
    id: "tender-coconut-water",
    entryId: "Nil rate:97A",
    altEntryIds: ["II:41A"],
    keywords: ["tender coconut", "coconut water", "ilaneer"],
    confidence: "high",
    reason: "Nil Rate (S.No. 97A) / Schedule II (S.No. 41A): Tender coconut water (HSN 20098990)",
  },
  {
    id: "salt",
    entryId: "Nil rate:103",
    keywords: ["salt", "table salt", "rock salt", "sendha namak", "pink salt", "sea salt", "iodised salt"],
    exclude: ["salted butter", "salted peanut", "salted cashew"],
    confidence: "high",
    reason: "Nil Rate (S.No. 103): Salt (HSN 2501, 0% GST)",
  },
];

function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function containsWholePhrase(haystack: string, phrase: string): boolean {
  const normPhrase = normalizeSearchText(phrase);
  if (!normPhrase) return false;
  const padded = ` ${haystack} `;
  return padded.includes(` ${normPhrase} `);
}

const FOOD_CHAPTER_PREFIXES = /^(0[2-9]|1[0-9]|2[0-5]|99)/;

const HOME_CHEF_MEAL_TERMS = [
  "meal", "meals", "thali", "tiffin", "biryani", "pulav", "pulao", "khichdi", "sambar", "rasam",
  "kootu", "poriyal", "avial", "kurma", "korma", "curry", "gravy", "masala dosa", "dosa", "idli",
  "idly", "appam", "idiyappam", "pongal", "upma", "uttapam", "chapati", "chapatti", "roti", "paratha",
  "parotta", "puri", "poori", "rice bowl", "combo", "lunch", "dinner", "breakfast", "kuzhambu",
  "kozhambu", "vatha", "varuval", "sukha", "chepala", "nalli", "nihari", "fry",
];

function isHomeChefVendor(vendorType?: string | null, category?: string | null): boolean {
  const vt = String(vendorType || "").trim().toLowerCase();
  const cat = String(category || "").trim().toLowerCase();
  return vt === "home chef" || vt === "home_chef" || cat === "home food";
}

function isNonMealGroceryCategory(category?: string | null): boolean {
  const cat = String(category || "").trim().toLowerCase();
  return [
    "eggs",
    "vegetables",
    "fruits",
    "meat & fish",
    "milk & dairy",
    "rice & staples",
    "groceries",
    "bakery",
    "snacks",
    "spices & papads",
  ].includes(cat);
}

/**
 * Looks up the recommended HSN/SAC code and GST rate from the official GST schedule reference.
 * - Home Chefs: auto-populates default SAC "996331" (5%) for meals and weekly plans.
 * - Home Bakers & other categories: matches individual product description/SKU against the GST database.
 * - Never guesses or invents a code when no reliable match exists (`status: "no_reliable_match"`).
 */
export function lookupHsnDirectory(input: HsnLookupInput): HsnLookupResult {
  const combinedRaw = [input.skuGroup, input.productName, input.description]
    .filter((v) => v && String(v).trim() && String(v).trim().toLowerCase() !== "other")
    .join(" ");
  const normalizedText = normalizeSearchText(combinedRaw);

  const isHomeChef = isHomeChefVendor(input.vendorType, input.category);
  const looksLikePreparedMeal =
    Boolean(input.isWeeklyPlan) ||
    String(input.category || "").trim().toLowerCase() === "home food" ||
    HOME_CHEF_MEAL_TERMS.some((term) => containsWholePhrase(normalizedText, term));

  // Home Chefs: default SAC 996331 for applicable meals and weekly plans
  if (input.isWeeklyPlan || (isHomeChef && (looksLikePreparedMeal || !isNonMealGroceryCategory(input.category)))) {
    return {
      status: "matched",
      source: "home_chef_default",
      confidence: "high",
      hsnCode: HOME_CHEF_DEFAULT_HSN,
      gstRate: HOME_CHEF_DEFAULT_GST_RATE,
      entry: HOME_CHEF_SAC_ENTRY,
      alternatives: [],
      reason: "Default SAC 996331 applied for Home Chef meals and weekly plans (5% GST)",
    };
  }

  if (!normalizedText || normalizedText.length < 2) {
    return {
      status: "no_reliable_match",
      source: "none",
      confidence: "none",
      hsnCode: null,
      gstRate: null,
      entry: null,
      alternatives: [],
      reason: "Enter a descriptive product name or SKU to look up an HSN code, or enter it manually.",
    };
  }

  // Tier 1: Curated precision matching mapped directly to verified entries in HSN_DIRECTORY_ENTRIES.
  // Pick the rule with the longest matched phrase so specific phrases like "pizza bread",
  // "milk bread", "cake mix", or "butter chicken" beat shorter generic tokens like "bread" or "milk".
  let bestRule: { rule: CuratedRule; matchedPhraseLen: number; entry: HsnDirectoryEntry } | null = null;
  for (const rule of CURATED_RULES) {
    if (rule.exclude?.some((ex) => containsWholePhrase(normalizedText, ex))) continue;
    let longestMatch = 0;
    for (const kw of rule.keywords) {
      if (containsWholePhrase(normalizedText, kw)) {
        const len = normalizeSearchText(kw).length;
        if (len > longestMatch) longestMatch = len;
      }
    }
    if (longestMatch === 0) continue;
    const entry = ENTRY_BY_ID.get(rule.entryId);
    if (!entry) continue;
    if (!bestRule || longestMatch > bestRule.matchedPhraseLen) {
      bestRule = { rule, matchedPhraseLen: longestMatch, entry };
    }
  }

  if (bestRule) {
    const alts = (bestRule.rule.altEntryIds || [])
      .map((id) => ENTRY_BY_ID.get(id))
      .filter((e): e is HsnDirectoryEntry => Boolean(e));
    return {
      status: "matched",
      source: "curated_directory",
      confidence: bestRule.rule.confidence || "high",
      hsnCode: bestRule.entry.primaryCode,
      gstRate: bestRule.entry.igstRate,
      entry: bestRule.entry,
      alternatives: alts,
      reason: bestRule.rule.reason,
    };
  }

  // Tier 2: Strict fallback search on official food chapters (02-25) only when a meaningful
  // specific token clearly matches an entry description; otherwise return no_reliable_match
  // rather than inventing or assuming a wrong HSN code.
  const queryTokens = normalizedText
    .split(/\s+/)
    .filter(
      (t) =>
        t.length >= 4 &&
        !["pack", "fresh", "homemade", "home", "made", "organic", "pure", "special", "combo", "small", "large", "medium", "other", "with", "from", "premium", "box", "item", "product"].includes(t)
    );

  if (queryTokens.length > 0) {
    const foodEntries = HSN_DIRECTORY_ENTRIES.filter((e) => FOOD_CHAPTER_PREFIXES.test(e.primaryCode));
    let topEntry: HsnDirectoryEntry | null = null;
    let topScore = 0;
    const runnerUps: HsnDirectoryEntry[] = [];

    for (const entry of foodEntries) {
      if (!entry.primaryCode || entry.primaryCode.length < 4) continue;
      const descNorm = normalizeSearchText(entry.description);
      let hits = 0;
      let score = 0;
      for (const tok of queryTokens) {
        if (containsWholePhrase(descNorm, tok)) {
          hits++;
          score += tok.length >= 6 ? 2 : 1.5;
        }
      }
      if (hits === 0) continue;
      // Require strong alignment: either multiple token matches or a highly specific (>=6 char) food term match
      if (hits === queryTokens.length || score >= 2) {
        if (score > topScore) {
          if (topEntry) runnerUps.unshift(topEntry);
          topScore = score;
          topEntry = entry;
        } else {
          runnerUps.push(entry);
        }
      }
    }

    if (topEntry && topScore >= 2) {
      return {
        status: "matched",
        source: "directory_search",
        confidence: "medium",
        hsnCode: topEntry.primaryCode,
        gstRate: topEntry.igstRate,
        entry: topEntry,
        alternatives: runnerUps.slice(0, 4),
        reason: `Schedule ${topEntry.schedule} (S.No. ${topEntry.sNo}): Matched "${topEntry.description.slice(0, 80)}${topEntry.description.length > 80 ? "..." : ""}"`,
      };
    }
  }

  return {
    status: "no_reliable_match",
    source: "none",
    confidence: "none",
    hsnCode: null,
    gstRate: null,
    entry: null,
    alternatives: [],
    reason: "No reliable HSN match found in GST Directory. Enter HSN Code and GST Rate manually.",
  };
}

/**
 * Searches the GST Reference Directory by HSN prefix (preserving leading zeros) or product description keywords.
 */
export function searchHsnDirectory(
  query: string,
  options?: { limit?: number; includeFoodFirst?: boolean; includeHomeChefSac?: boolean }
): HsnDirectoryEntry[] {
  const limit = Math.max(1, Math.min(50, options?.limit ?? 15));
  const includeHomeChefSac = options?.includeHomeChefSac ?? true;
  const trimmed = String(query || "").trim();
  const pool = includeHomeChefSac ? ALL_ENTRIES_WITH_SAC : HSN_DIRECTORY_ENTRIES;

  if (!trimmed) {
    const defaults = includeHomeChefSac ? [HOME_CHEF_SAC_ENTRY] : [];
    const foodSample = HSN_DIRECTORY_ENTRIES.filter((e) => FOOD_CHAPTER_PREFIXES.test(e.primaryCode));
    return [...defaults, ...foodSample].slice(0, limit);
  }

  const digitsQuery = trimmed.replace(/\s+/g, "");
  const isCodeQuery = /^\d{2,8}$/.test(digitsQuery);
  const normQuery = normalizeSearchText(trimmed);
  const tokens = normQuery.split(/\s+/).filter(Boolean);

  const scored: Array<{ entry: HsnDirectoryEntry; score: number }> = [];
  for (const entry of pool) {
    let score = 0;
    if (isCodeQuery) {
      if (entry.primaryCode === digitsQuery || entry.codes.includes(digitsQuery)) score += 100;
      else if (entry.primaryCode.startsWith(digitsQuery) || entry.codes.some((c) => c.startsWith(digitsQuery))) score += 60;
      else if (entry.hsnHeading.replace(/\s+/g, "").includes(digitsQuery)) score += 20;
    } else if (tokens.length) {
      const descNorm = normalizeSearchText(entry.description);
      const headingNorm = normalizeSearchText(entry.hsnHeading);
      let matchedTokens = 0;
      for (const tok of tokens) {
        if (containsWholePhrase(descNorm, tok)) {
          matchedTokens++;
          score += 15;
        } else if (descNorm.includes(tok) || headingNorm.includes(tok)) {
          matchedTokens++;
          score += 8;
        }
      }
      if (matchedTokens === tokens.length) score += 20;
      if (options?.includeFoodFirst !== false && FOOD_CHAPTER_PREFIXES.test(entry.primaryCode)) score += 5;
    }
    if (score > 0) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || a.entry.primaryCode.localeCompare(b.entry.primaryCode));
  return scored.slice(0, limit).map((s) => s.entry);
}

/**
 * Enriches catalogue draft items with HSN/GST recommendations from the Directory
 * ONLY when an item does not already have a manually supplied HSN Code.
 * Never overwrites existing HSN values or invents codes when no reliable match exists.
 */
export function enrichCatalogueItemsWithHsn<
  T extends {
    name: string;
    category?: string | null;
    description?: string | null;
    hsnCode?: string | null;
    gstRate?: number | null;
  },
>(
  items: T[],
  options?: { vendorType?: string | null; defaultCategory?: string | null }
): Array<
  T & {
    hsnSource?: "manual" | "home_chef_default" | "curated_directory" | "directory_search" | "none";
    hsnLookupReason?: string;
    hsnMatchEntry?: HsnDirectoryEntry | null;
  }
> {
  return items.map((item) => {
    const existing = normalizeHsnCodePreserveZeros(item.hsnCode) ?? (String(item.hsnCode || "").trim() || null);
    if (existing) {
      return {
        ...item,
        hsnCode: existing,
        hsnSource: "manual" as const,
      };
    }

    const match = lookupHsnDirectory({
      vendorType: options?.vendorType,
      category: item.category || options?.defaultCategory,
      productName: item.name,
      description: item.description,
    });

    if (match.status === "matched" && match.hsnCode) {
      return {
        ...item,
        hsnCode: match.hsnCode,
        gstRate: item.gstRate !== undefined && item.gstRate !== null ? item.gstRate : match.gstRate,
        hsnSource: match.source,
        hsnLookupReason: match.reason,
        hsnMatchEntry: match.entry,
      };
    }

    return {
      ...item,
      hsnSource: "none" as const,
      hsnLookupReason: match.reason,
      hsnMatchEntry: null,
    };
  });
}
