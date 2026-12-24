// Authoritative website data for Lumen Lane Bakery (a fictional demo business).
// The visible page AND the agents read this same data (FR-GRD-003).
// Prices are integer cents to avoid floating-point money errors.

export const SHOP = Object.freeze({
  name: "Lumen Lane Bakery",
  address: "12 Orchard Row, Riverbend",
  phone: "(555) 010-4477",
  hours: [
    { days: "Monday–Friday", open: "07:00", close: "18:00" },
    { days: "Saturday", open: "08:00", close: "16:00" },
    { days: "Sunday", open: null, close: null },
  ],
  delivery: { feeCents: 300, freeOverCents: 3000, minimumCents: 1200, radiusMiles: 3 },
  pickupReadyMinutes: 15,
  cannotDo: [
    "take payment or store card details (this is a demo)",
    "accept discount codes or coupons",
    "take custom or celebration cake orders (call the shop)",
    "reserve tables",
    "change or cancel an order after it is placed",
    "send confirmation emails or texts",
  ],
});

export const MENU = Object.freeze(
  [
    { id: "butter-croissant", name: "Butter Croissant", category: "pastry", priceCents: 375, dietary: ["vegetarian"], allergens: ["wheat", "milk", "egg"], available: true, description: "Flaky, laminated all-butter croissant." },
    { id: "almond-croissant", name: "Almond Croissant", category: "pastry", priceCents: 450, dietary: ["vegetarian"], allergens: ["wheat", "milk", "egg", "tree nuts"], available: true, description: "Twice-baked with almond frangipane." },
    { id: "blueberry-muffin", name: "Vegan Blueberry Muffin", category: "pastry", priceCents: 350, dietary: ["vegan", "vegetarian", "dairy-free"], allergens: ["wheat"], available: true, description: "Wild blueberries, oat crumble, no dairy or eggs." },
    { id: "apple-turnover", name: "Vegan Apple Turnover", category: "pastry", priceCents: 425, dietary: ["vegan", "vegetarian", "dairy-free"], allergens: ["wheat"], available: true, description: "Flaky plant-based pastry filled with cinnamon apples." },
    { id: "chocolate-banana-muffin", name: "Vegan Chocolate Banana Muffin", category: "pastry", priceCents: 400, dietary: ["vegan", "vegetarian", "dairy-free"], allergens: ["wheat"], available: true, description: "Banana crumb with dark chocolate pieces, no dairy or eggs." },
    { id: "cinnamon-roll", name: "Cinnamon Roll", category: "pastry", priceCents: 425, dietary: ["vegetarian"], allergens: ["wheat", "milk", "egg"], available: false, description: "Soft brioche swirl with cinnamon sugar." },
    { id: "chocolate-brownie", name: "Gluten-Free Chocolate Brownie", category: "dessert", priceCents: 400, dietary: ["vegetarian", "gluten-free", "nut-free"], allergens: ["egg", "milk"], available: true, description: "Fudgy dark-chocolate brownie made without wheat." },
    { id: "lemon-tart", name: "Lemon Tart", category: "dessert", priceCents: 525, dietary: ["vegetarian", "nut-free"], allergens: ["wheat", "milk", "egg"], available: true, description: "Sharp lemon curd in a sweet pastry shell." },
    { id: "sourdough-loaf", name: "Country Sourdough Loaf", category: "bread", priceCents: 750, dietary: ["vegan", "vegetarian", "dairy-free", "nut-free"], allergens: ["wheat"], available: true, description: "48-hour fermented, crackly crust." },
    { id: "seeded-rye", name: "Seeded Rye Loaf", category: "bread", priceCents: 800, dietary: ["vegan", "vegetarian", "dairy-free"], allergens: ["rye", "wheat", "sesame"], available: true, description: "Dense rye with sunflower, pumpkin and sesame seeds." },
    { id: "feta-quiche", name: "Spinach & Feta Quiche", category: "savory", priceCents: 650, dietary: ["vegetarian", "nut-free"], allergens: ["wheat", "milk", "egg"], available: true, description: "A generous slice, served warm." },
    { id: "flat-white", name: "Flat White", category: "drink", priceCents: 400, dietary: ["vegetarian", "gluten-free", "nut-free"], allergens: ["milk"], available: true, description: "Double ristretto with silky steamed milk." },
    { id: "oat-latte", name: "Oat Milk Latte", category: "drink", priceCents: 450, dietary: ["vegan", "vegetarian", "dairy-free", "nut-free"], allergens: ["oats"], available: true, description: "Espresso with steamed oat milk." },
    { id: "hibiscus-tea", name: "Hibiscus Iced Tea", category: "drink", priceCents: 325, dietary: ["vegan", "vegetarian", "dairy-free", "gluten-free", "nut-free"], allergens: [], available: true, description: "Tart, lightly sweetened, caffeine-free." },
  ].map((item) => Object.freeze({ ...item, dietary: Object.freeze(item.dietary), allergens: Object.freeze(item.allergens) })),
);

export const CATEGORIES = Object.freeze(["pastry", "dessert", "bread", "savory", "drink"]);
export const DIETARY_TAGS = Object.freeze(["vegan", "vegetarian", "gluten-free", "dairy-free", "nut-free"]);
export const menuIds = () => MENU.map((m) => m.id);
