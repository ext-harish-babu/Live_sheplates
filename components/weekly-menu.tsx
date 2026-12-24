"use client";
// Home-food weekly menu. Vendor side: price each plan once, then write what is cooked on each weekday.
// Customer side (WeeklyMenuTab): see the week, then order one day, subscribe to a weekday, or subscribe to the whole week.
import { TwoTone } from "@/components/two-tone";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Check, ChevronDown, Pencil, ShieldCheck, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FoodTypeMark } from "@/components/food-type-mark";
import { errorMessage } from "@/lib/error-message";
import {
  deleteLiveWeeklyMenuDay,
  deleteLiveWeeklyMenuPlan,
  isLiveSupabaseMode,
  saveLiveVendorProduct,
  saveLiveWeeklyMenuCells,
  updateLivePlanProduct,
} from "@/lib/supabase";
import {
  CUISINE_TAGS,
  DIETS,
  DIET_LABEL,
  HEALTH_TAGS,
  MAX_DISHES,
  MEALS,
  MEAL_LABEL,
  WEEKDAYS,
  WEEKDAY_NAMES,
  allVendorPlanTags,
  buildWeeklyPlanDraft,
  cellFor,
  dayPrice,
  hasSensitiveMedicalHealthTag,
  isOrderable,
  normalizeDishes,
  orderableDays,
  planChoice,
  planName,
  planTagsFor,
  plansOffered,
  validateDayPrice,
  visibleCustomerHealthTags,
  weeklyPlanSyncSignature,
  withMarkup,
  type Diet,
  type HealthTagVerificationStatus,
  type Meal,
  type MenuCell,
  type PlanChoice,
  type Weekday,
  type WeeklyPlanDayDraft,
} from "@/lib/weekly-menu";
import { MENU_FILTER_CHIP, STORE_FOOD_PREF_OPTIONS } from "@/lib/store-menu-filters";
import { HOME_CHEF_DEFAULT_GST_RATE, HOME_CHEF_DEFAULT_HSN, lookupHsnDirectory } from "@/lib/hsn-directory";
import { validateProductGstFields } from "@/lib/catalogue-import";
import type { Product, V3State, Vendor } from "@/components/sheplates-v3";

type SetState = React.Dispatch<React.SetStateAction<V3State>>;
const chip = MENU_FILTER_CHIP;
const field = "w-full rounded-2xl border border-stone-200 bg-white p-3 text-sm outline-none focus:border-[var(--s-202923,#174C3C)] focus:ring-2 focus:ring-[var(--s-cc3a1e,#174C3C)]/10";
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

export function planProductOf(products: Product[], vendorId: string, meal: Meal, diet: Diet) {
  const name = planName(meal, diet).toLowerCase();
  return products.find((p) => p.vendorId === vendorId && p.name.trim().toLowerCase() === name);
}

/* ---------------------------------------- Vendor ---------------------------------------- */
export function WeeklyMenuManager({ vendor, state, setState }: { vendor: Vendor; state: V3State; setState: SetState }) {
  const [meal, setMeal] = useState<Meal>("lunch"), [diet, setDiet] = useState<Diet>("veg");
  const [editorRevision, setEditorRevision] = useState(0);
  const [planToDelete, setPlanToDelete] = useState<{ meal: Meal; diet: Diet; daysCount: number } | null>(null);
  const [deletingPlan, setDeletingPlan] = useState(false);
  const editorContainerRef = useRef<HTMLDivElement>(null);

  const openPlanInEditor = (targetMeal: Meal, targetDiet: Diet) => {
    setMeal(targetMeal);
    setDiet(targetDiet);
    setEditorRevision((r) => r + 1);
    requestAnimationFrame(() => {
      const container = editorContainerRef.current;
      if (!container) return;
      if (typeof container.scrollIntoView === "function") {
        container.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      const firstField = container.querySelector("textarea, input") as HTMLElement | null;
      if (firstField && typeof firstField.focus === "function") {
        firstField.focus({ preventScroll: true });
      }
    });
  };

  if (vendor.category !== "Home food") return <div className="rounded-3xl bg-white p-8 text-center"><h2 className="text-lg font-black">Weekly menu is for home-food kitchens</h2><p className="mt-2 text-sm text-[#565B50]">Your store is listed under {vendor.category}. Use the Catalog to add your items.</p></div>;

  const menus = state.weeklyMenus || [];
  const savedPlans = MEALS.flatMap((m) =>
    DIETS.map((d) => {
      const planCells = menus.filter((c) => c.vendorId === vendor.id && c.meal === m && c.diet === d);
      const activeCells = planCells.filter(isOrderable);
      const product = planProductOf(state.products, vendor.id, m, d);
      if (!activeCells.length && !product) return null;
      const prices = activeCells.map((c) => dayPrice(c, product?.vendorPrice ?? 0)).filter((p) => p > 0);
      const lowestPrice = prices.length ? Math.min(...prices) : (product?.vendorPrice ?? 0);
      return {
        meal: m,
        diet: d,
        daysCount: activeCells.length,
        lowestPrice,
        product,
        tags: planTagsFor(menus, vendor.id, m, d),
      };
    }).filter((x): x is NonNullable<typeof x> => Boolean(x)),
  );

  async function confirmDeletePlan() {
    if (!planToDelete) return;
    setDeletingPlan(true);
    const { meal: targetMeal, diet: targetDiet } = planToDelete;
    const targetProduct = planProductOf(state.products, vendor.id, targetMeal, targetDiet);
    try {
      let productDeleted = true;
      let removedFromBaskets = 0;
      if (isLiveSupabaseMode()) {
        const res = await deleteLiveWeeklyMenuPlan({
          vendorId: vendor.id,
          meal: targetMeal,
          diet: targetDiet,
          planProductId: targetProduct?.id,
        });
        productDeleted = res.productDeleted;
        removedFromBaskets = res.removedFromBaskets;
      }
      setState((s) => ({
        ...s,
        weeklyMenus: (s.weeklyMenus || []).filter((c) => !(c.vendorId === vendor.id && c.meal === targetMeal && c.diet === targetDiet)),
        products: targetProduct
          ? (productDeleted
              ? s.products.filter((p) => p.id !== targetProduct.id)
              : s.products.map((p) => p.id === targetProduct.id ? { ...p, active: false } : p))
          : s.products,
        cart: targetProduct && productDeleted ? s.cart.filter((item) => item.productId !== targetProduct.id) : s.cart,
      }));
      setPlanToDelete(null);
      setEditorRevision((r) => r + 1);
      const label = planName(targetMeal, targetDiet);
      toast.success(
        !targetProduct || productDeleted
          ? `${label} deleted${removedFromBaskets ? ` and removed from ${removedFromBaskets} basket(s)` : ""}.`
          : `${label} menu cleared and taken off sale (past orders keep their record).`,
      );
    } catch (error) {
      toast.error(errorMessage(error, "Could not delete the weekly plan"));
    } finally {
      setDeletingPlan(false);
    }
  }

  // Re-keyed by meal, diet, and revision so each plan starts from its own saved values.
  return <div className="space-y-5">
    <div><p className="sp-eyebrow">HOME FOOD</p><h1 className="sp-title"><TwoTone text="Weekly menu" /></h1><p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--s-565b50,#69756E)]">Set a price for each plan, then write what you cook on each day. Customers see the whole week and can order one day, a weekday every week, or the full week, starting from tomorrow.</p></div>

    {savedPlans.length > 0 && (
      <section aria-label="Saved weekly plans" className="space-y-2.5" data-testid="saved-weekly-plans">
        <div className="text-xs font-black uppercase tracking-[.12em] text-stone-500">Saved weekly plans ({savedPlans.length})</div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {savedPlans.map((sp) => {
            const isCurrent = sp.meal === meal && sp.diet === diet;
            const title = planName(sp.meal, sp.diet).replace(/^./, (c) => c.toUpperCase());
            return (
              <div
                key={`${sp.meal}-${sp.diet}`}
                className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 bg-white transition ${isCurrent ? "border-[var(--s-202923,#174C3C)] ring-2 ring-[var(--s-cc3a1e,#174C3C)]/15" : "border-stone-200"}`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <b className="flex items-center gap-1.5 text-sm text-[var(--s-1e1f1a,#202923)]">
                      <FoodTypeMark type={sp.diet === "veg" ? "veg" : "non_veg"} />
                      {title}
                    </b>
                    {isCurrent && (
                      <span className="rounded-full bg-[var(--s-fcf1c8,#EAEAEA)] px-2 py-0.5 text-[10px] font-black text-[var(--s-a33f27,#174C3C)]">In editor</span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--s-565b50,#69756E)]">
                    {sp.daysCount} of 7 days{sp.lowestPrice > 0 ? ` · From ₹${sp.lowestPrice}` : ""}
                  </p>
                  {(sp.tags.cuisineTags.length > 0 || sp.tags.healthTags.length > 0) && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {sp.tags.cuisineTags.map((t) => (
                        <span key={t} className="rounded-full bg-[var(--s-fcf1c8,#EAEAEA)] px-2 py-0.5 text-[10px] font-bold text-[var(--s-a33f27,#174C3C)]">{t}</span>
                      ))}
                      {sp.tags.healthTags.map((t) => (
                        <span key={t} className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">{t}</span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 border-t border-stone-100 pt-2.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={isCurrent ? "default" : "outline"}
                    onClick={() => openPlanInEditor(sp.meal, sp.diet)}
                    className={`h-8 flex-1 rounded-xl text-xs font-bold ${isCurrent ? "bg-[var(--s-cc3a1e,#174C3C)] text-white" : ""}`}
                  >
                    <Pencil className="size-3.5 mr-1" />
                    {isCurrent ? "Edit plan" : "Edit"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`Delete ${title}`}
                    onClick={() => setPlanToDelete({ meal: sp.meal, diet: sp.diet, daysCount: sp.daysCount })}
                    className="h-8 rounded-xl border-rose-200 px-2.5 text-xs font-bold text-rose-700 hover:bg-rose-50"
                  >
                    <Trash2 className="size-3.5 mr-1" />
                    Delete
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    )}
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Meal">{MEALS.map((m) => <button key={m} type="button" aria-pressed={meal === m} onClick={() => setMeal(m)} className={chip(meal === m)}>{MEAL_LABEL[m]}</button>)}<span className="mx-1 h-6 w-px bg-stone-300" />{DIETS.map((d) => <button key={d} type="button" aria-pressed={diet === d} onClick={() => setDiet(d)} className={chip(diet === d)}>{DIET_LABEL[d]}</button>)}</div>
    <div ref={editorContainerRef} id="weekly-plan-editor" className="scroll-mt-4">
      <PlanEditor
        key={`${meal}-${diet}-${editorRevision}`}
        vendor={vendor}
        state={state}
        setState={setState}
        meal={meal}
        diet={diet}
        onRequestDeletePlan={(daysCount) => setPlanToDelete({ meal, diet, daysCount })}
      />
    </div>

    <Dialog open={Boolean(planToDelete)} onOpenChange={(open) => !open && !deletingPlan && setPlanToDelete(null)}>
      <DialogContent className="rounded-[28px] sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg font-black">
            Delete {planToDelete ? planName(planToDelete.meal, planToDelete.diet) : "weekly plan"}?
          </DialogTitle>
          <DialogDescription>
            This removes all {planToDelete?.daysCount ?? 0} scheduled day(s) and dishes from {planToDelete ? planName(planToDelete.meal, planToDelete.diet) : "this plan"} for customers. Past orders retain their own history.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button type="button" variant="outline" disabled={deletingPlan} onClick={() => setPlanToDelete(null)} className="rounded-xl">
            Keep plan
          </Button>
          <Button type="button" disabled={deletingPlan} onClick={() => void confirmDeletePlan()} className="rounded-xl bg-red-600 text-white hover:bg-red-700">
            <Trash2 className="size-4 mr-1.5" />
            {deletingPlan ? "Deleting…" : "Delete plan"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}

function MultiSelectTagDropdown({
  label,
  hint,
  options,
  selected,
  onChange,
  placeholder,
  badgeClass,
  testId,
}: {
  label: string;
  hint?: string;
  options: readonly string[];
  selected: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  badgeClass: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const toggle = (item: string) => {
    onChange(selected.includes(item) ? selected.filter((x) => x !== item) : [...selected, item]);
  };

  return (
    <div className="relative space-y-1.5" ref={boxRef} data-testid={testId}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-black uppercase tracking-wider text-stone-700">{label}</span>
        {selected.length > 0 && (
          <button type="button" onClick={() => onChange([])} className="text-[11px] font-bold text-[var(--s-a33f27,#174C3C)] hover:underline">
            Clear ({selected.length})
          </button>
        )}
      </div>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl border border-stone-200 bg-white px-3.5 py-2 text-left text-sm transition hover:border-[var(--s-202923,#174C3C)] focus:border-[var(--s-202923,#174C3C)] focus:outline-none"
      >
        <span className={`truncate ${selected.length ? "font-bold text-[var(--s-1e1f1a,#202923)]" : "text-stone-400"}`}>
          {selected.length ? `${selected.length} selected: ${selected.join(", ")}` : placeholder}
        </span>
        <ChevronDown className={`size-4 shrink-0 text-stone-500 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-2xl border border-stone-200 bg-white p-1.5 shadow-xl"
        >
          {options.map((opt) => {
            const active = selected.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => toggle(opt)}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm transition ${
                  active ? "bg-[var(--s-fcf1c8,#EAEAEA)] font-bold text-[var(--s-a33f27,#174C3C)]" : "text-stone-700 hover:bg-stone-50"
                }`}
              >
                <span>{opt}</span>
                <span className={`grid size-4 place-items-center rounded border ${active ? "border-[var(--s-202923,#174C3C)] bg-[var(--s-202923,#174C3C)] text-white" : "border-stone-300 bg-white"}`}>
                  {active && <Check className="size-3" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {selected.map((tag) => (
            <span key={tag} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${badgeClass}`}>
              {tag}
              <button type="button" aria-label={`Remove ${tag}`} onClick={() => toggle(tag)} className="rounded-full p-0.5 hover:bg-black/10">
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {hint && <p className="text-[11px] leading-4 text-stone-500">{hint}</p>}
    </div>
  );
}

export function WeeklyPlanTagBadges({
  cuisineTags,
  healthTags,
  healthTagsStatus = "unverified",
  compact = false,
}: {
  cuisineTags?: string[];
  healthTags?: string[];
  healthTagsStatus?: HealthTagVerificationStatus;
  compact?: boolean;
}) {
  const cuisines = cuisineTags || [];
  const healthInfo = visibleCustomerHealthTags(healthTags || [], healthTagsStatus);
  if (!cuisines.length && !healthInfo.tags.length) return null;

  return (
    <div className={compact ? "space-y-1.5" : "space-y-2"} data-testid="weekly-plan-tags">
      <div className="flex flex-wrap items-center gap-1.5">
        {cuisines.map((tag) => (
          <span
            key={`cuisine-${tag}`}
            className="inline-flex items-center rounded-full border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--s-a33f27,#174C3C)]"
          >
            {tag}
          </span>
        ))}
        {healthInfo.tags.map((tag) => (
          <span
            key={`health-${tag}`}
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
              healthInfo.isVerified
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            {healthInfo.isVerified && <ShieldCheck className="size-3 shrink-0" />}
            {tag}
          </span>
        ))}
      </div>
      {healthInfo.tags.length > 0 && healthInfo.label && (
        <p className={`text-[11px] font-semibold ${healthInfo.isVerified ? "text-emerald-700" : "text-amber-800"}`}>
          {healthInfo.label}
        </p>
      )}
    </div>
  );
}

function PlanEditor({ vendor, state, setState, meal, diet, onRequestDeletePlan }: { vendor: Vendor; state: V3State; setState: SetState; meal: Meal; diet: Diet; onRequestDeletePlan?: (daysCount: number) => void }) {
  const menus = state.weeklyMenus || [];
  const product = planProductOf(state.products, vendor.id, meal, diet);
  const initialPlanTags = planTagsFor(menus, vendor.id, meal, diet);
  const savedSignature = weeklyPlanSyncSignature(menus, vendor.id, meal, diet, product);
  const [draft, setDraft] = useState<Record<Weekday, WeeklyPlanDayDraft>>(() => buildWeeklyPlanDraft(menus, vendor.id, meal, diet, product));
  const [cuisineTags, setCuisineTags] = useState<string[]>(() => initialPlanTags.cuisineTags.length ? initialPlanTags.cuisineTags : (product?.cuisineTags || []));
  const [healthTags, setHealthTags] = useState<string[]>(() => initialPlanTags.healthTags.length ? initialPlanTags.healthTags : (product?.healthTags || []));
  const defaultPlanLookup = useMemo(
    () => lookupHsnDirectory({ vendorType: vendor.vendorType || "Home Chef", category: "Home food", productName: planName(meal, diet), isWeeklyPlan: true }),
    [vendor.vendorType, meal, diet],
  );
  const [planHsnCode, setPlanHsnCode] = useState<string>(() => product?.hsnCode || defaultPlanLookup.hsnCode || HOME_CHEF_DEFAULT_HSN);
  const [planGstRateInput, setPlanGstRateInput] = useState<string>(() =>
    product?.gstRate != null ? String(product.gstRate) : String(defaultPlanLookup.gstRate ?? HOME_CHEF_DEFAULT_GST_RATE),
  );
  const [planHsnManuallyEdited, setPlanHsnManuallyEdited] = useState<boolean>(() => Boolean(product?.hsnCode));
  const [dirty, setDirty] = useState(false);
  const [syncedSignature, setSyncedSignature] = useState(savedSignature);
  if (syncedSignature !== savedSignature) {
    setSyncedSignature(savedSignature);
    if (!dirty) {
      setDraft(buildWeeklyPlanDraft(menus, vendor.id, meal, diet, product));
      setCuisineTags(initialPlanTags.cuisineTags.length ? initialPlanTags.cuisineTags : (product?.cuisineTags || []));
      setHealthTags(initialPlanTags.healthTags.length ? initialPlanTags.healthTags : (product?.healthTags || []));
      if (!planHsnManuallyEdited) {
        setPlanHsnCode(product?.hsnCode || defaultPlanLookup.hsnCode || HOME_CHEF_DEFAULT_HSN);
        setPlanGstRateInput(product?.gstRate != null ? String(product.gstRate) : String(defaultPlanLookup.gstRate ?? HOME_CHEF_DEFAULT_GST_RATE));
      }
      if (product?.hsnCode) setPlanHsnManuallyEdited(true);
    }
  }
  const [sameFor, setSameFor] = useState("");
  const [busy, setBusy] = useState(false);
  const [clearingDay, setClearingDay] = useState<Weekday | null>(null);
  const isCooking = (d: Weekday) => draft[d].open && normalizeDishes(draft[d].text).length > 0;
  const filledDays = WEEKDAYS.filter(isCooking).length;
  const hasSavedPlanData = Boolean(product) || menus.some((c) => c.vendorId === vendor.id && c.meal === meal && c.diet === diet && (c.dishes.length > 0 || c.open));
  const set = (day: Weekday, patch: Partial<WeeklyPlanDayDraft>) => { setDirty(true); setDraft((cur) => ({ ...cur, [day]: { ...cur[day], ...patch } })); };
  const copyToAll = (from: Weekday) => { setDirty(true); setDraft((cur) => Object.fromEntries(WEEKDAYS.map((d) => [d, d === from ? cur[d] : { ...cur[d], text: cur[from].text, open: cur[from].open }])) as typeof cur); toast.success(`${WEEKDAY_NAMES[from]}'s dishes copied to every day. Prices stay as they are. Change any day you like, then save.`); };
  const applyPrice = () => { const error = validateDayPrice(Number(sameFor)); if (error) return void toast.error(`Price: ${error}.`); setDirty(true); setDraft((cur) => Object.fromEntries(WEEKDAYS.map((d) => [d, { ...cur[d], price: sameFor }])) as typeof cur); toast.success(`₹${sameFor} set for every day. You can still change any day.`); };

  async function deleteDayMenu(day: Weekday) {
    const savedCell = cellFor(menus, vendor.id, day, meal, diet);
    const hadSaved = Boolean(savedCell && (savedCell.dishes.length > 0 || savedCell.price != null));
    if (!hadSaved) {
      set(day, { open: false, text: "", price: "" });
      toast.success(`${WEEKDAY_NAMES[day]} cleared.`);
      return;
    }
    setClearingDay(day);
    try {
      const live = isLiveSupabaseMode();
      if (live) {
        await deleteLiveWeeklyMenuDay({ vendorId: vendor.id, weekday: day, meal, diet });
      }
      const nextMenus = (state.weeklyMenus || []).filter((c) => !(c.vendorId === vendor.id && c.weekday === day && c.meal === meal && c.diet === diet));
      const remainingOpenDays = nextMenus.filter((c) => c.vendorId === vendor.id && c.meal === meal && c.diet === diet && isOrderable(c)).length;
      if (product && remainingOpenDays === 0 && live) {
        await updateLivePlanProduct(product.id, { price: product.vendorPrice, active: false });
      }
      setState((s) => ({
        ...s,
        weeklyMenus: (s.weeklyMenus || []).filter((c) => !(c.vendorId === vendor.id && c.weekday === day && c.meal === meal && c.diet === diet)),
        products: product && remainingOpenDays === 0 ? s.products.map((p) => p.id === product.id ? { ...p, active: false } : p) : s.products,
      }));
      setDraft((cur) => ({ ...cur, [day]: { ...cur[day], open: false, text: "", price: "" } }));
      toast.success(`${WEEKDAY_NAMES[day]} menu deleted.`);
    } catch (error) {
      toast.error(errorMessage(error, `Could not delete ${WEEKDAY_NAMES[day]} menu`));
    } finally {
      setClearingDay(null);
    }
  }

  const priorHealthKey = [...initialPlanTags.healthTags].sort().join("|");
  const currentHealthKey = [...healthTags].sort().join("|");
  const nextHealthStatus: HealthTagVerificationStatus = !healthTags.length
    ? "unverified"
    : initialPlanTags.healthTagsStatus === "verified" && priorHealthKey === currentHealthKey
      ? "verified"
      : "pending_review";

  const isVendorGstRegistered = Boolean(
    vendor.gstRegistered || vendor.documents?.some((d) => d.documentType === "business_details" && /GSTIN/i.test(String(d.metadata?.regType || "")) && d.documentNumber),
  );

  async function save() {
    for (const d of WEEKDAYS) if (isCooking(d)) { const error = validateDayPrice(Number(draft[d].price)); if (error) return void toast.error(`${WEEKDAY_NAMES[d]}: ${error}.`); }
    const gstCheck = validateProductGstFields({ gstRegistered: isVendorGstRegistered, hsnCode: planHsnCode, gstRate: planGstRateInput });
    if (!gstCheck.ok) return void toast.error(gstCheck.errors[0]);
    const prices = WEEKDAYS.filter(isCooking).map((d) => Number(draft[d].price));
    setBusy(true);
    try {
      const live = isLiveSupabaseMode();
      const on = vendor.verification === "Verified" && filledDays > 0;
      // The catalogue product carries the plan's lowest day price (shown as "from") and is the fallback for a day without its own price.
      const lowest = prices.length ? Math.min(...prices) : product?.vendorPrice ?? 0;
      let plan = product;
      if (plan) {
        if (live) {
          await updateLivePlanProduct(plan.id, {
            price: lowest || plan.vendorPrice,
            active: on,
            hsnCode: gstCheck.hsnCode,
            gstRate: gstCheck.gstRate,
            cuisineTags,
            healthTags,
            healthTagsStatus: nextHealthStatus,
          });
        }
        plan = {
          ...plan,
          vendorPrice: lowest || plan.vendorPrice,
          active: on,
          hsnCode: gstCheck.hsnCode ?? undefined,
          gstRate: gstCheck.gstRate,
          cuisineTags,
          healthTags,
          healthTagsStatus: nextHealthStatus,
        };
      } else if (filledDays > 0) {
        const productId = live
          ? await saveLiveVendorProduct({
            vendorId: vendor.id,
            name: planName(meal, diet),
            category: "Home food",
            unit: "meal",
            price: lowest,
            stock: 10,
            active: on,
            calories: 0,
            protein: 0,
            carbs: 0,
            fat: 0,
            fibre: 0,
            dietaryTags: [],
            packAmount: 1,
            packMeasure: "meal",
            foodType: diet === "veg" ? "veg" : "non_veg",
            hsnCode: gstCheck.hsnCode,
            gstRate: gstCheck.gstRate,
            nutritionStatus: "pending_review",
            cuisineTags,
            healthTags,
            healthTagsStatus: nextHealthStatus,
          })
          : newId("PRD");
        plan = {
          id: productId,
          vendorId: vendor.id,
          name: planName(meal, diet),
          category: "Home food",
          emoji: "🍱",
          baseUnit: "meal",
          quantityStep: 1,
          vendorPrice: lowest,
          stock: 10,
          active: on,
          calories: 0,
          protein: 0,
          carbs: 0,
          fat: 0,
          fibre: 0,
          dietaryTags: [],
          nutritionStatus: "Pending review",
          foodType: diet === "veg" ? "veg" : "non_veg",
          hsnCode: gstCheck.hsnCode ?? undefined,
          gstRate: gstCheck.gstRate,
          cuisineTags,
          healthTags,
          healthTagsStatus: nextHealthStatus,
        };
      }
      const cells: MenuCell[] = WEEKDAYS.map((d) => ({
        vendorId: vendor.id,
        weekday: d,
        meal,
        diet,
        dishes: normalizeDishes(draft[d].text),
        open: isCooking(d),
        price: Number.isFinite(Number(draft[d].price)) && draft[d].price !== "" ? Number(draft[d].price) : null,
        cuisineTags,
        healthTags,
        healthTagsStatus: nextHealthStatus,
      }));
      if (live) await saveLiveWeeklyMenuCells(cells);
      setDirty(false);
      setState((s) => ({ ...s, products: plan ? (s.products.some((x) => x.id === plan!.id) ? s.products.map((x) => x.id === plan!.id ? plan! : x) : [plan!, ...s.products]) : s.products, weeklyMenus: [...(s.weeklyMenus || []).filter((c) => !(c.vendorId === vendor.id && c.meal === meal && c.diet === diet)), ...cells] }));
      toast.success(`${planName(meal, diet)} saved: ${filledDays} day${filledDays === 1 ? "" : "s"} on the menu.${healthTags.length && nextHealthStatus === "pending_review" ? " Health tags sent for Operations verification." : ""}${vendor.verification === "Verified" ? "" : " It goes on sale once Operations verifies your store."}`);
    } catch (error) { toast.error(errorMessage(error, "The weekly menu could not be saved")); } finally { setBusy(false); }
  }

  return <div className="space-y-4">
    <section className="space-y-4 rounded-3xl bg-white p-5">
      <div className="flex flex-wrap items-end gap-4">
        <div><h2 className="flex items-center gap-2 text-lg font-black"><FoodTypeMark type={diet === "veg" ? "veg" : "non_veg"} />{planName(meal, diet).replace(/^./, (c) => c.toUpperCase())}</h2><p className="mt-1 text-xs text-[var(--s-565b50,#69756E)]">Each day has its own price. Customers pay the price of the day they order.</p></div>
        <label className="text-sm font-semibold">Same price for all days (₹)<span className="mt-1 flex gap-2"><input aria-label="Same price for all days" inputMode="decimal" value={sameFor} onChange={(e) => setSameFor(e.target.value.replace(/[^\d.]/g, ""))} className={`${field} h-11 w-32 p-0 px-3`} /><Button type="button" variant="outline" onClick={applyPrice} className="h-11 rounded-xl">Apply</Button></span></label>
        <label className="text-sm font-semibold">HSN / SAC{isVendorGstRegistered ? " *" : ""}<span className="mt-1 flex items-center gap-2"><input aria-label="Weekly plan HSN/SAC code" value={planHsnCode} maxLength={8} inputMode="numeric" onChange={(e) => { setDirty(true); setPlanHsnManuallyEdited(true); setPlanHsnCode(e.target.value.replace(/\D/g, "").slice(0, 8)); }} className={`${field} h-11 w-28 p-0 px-3 font-mono`} placeholder="996331" /></span></label>
        <label className="text-sm font-semibold">GST %{isVendorGstRegistered ? " *" : ""}<span className="mt-1 flex items-center gap-2"><input aria-label="Weekly plan GST rate (%)" type="number" min="0" max="100" step="0.5" value={planGstRateInput} onChange={(e) => { setDirty(true); setPlanHsnManuallyEdited(true); setPlanGstRateInput(e.target.value); }} className={`${field} h-11 w-20 p-0 px-3`} placeholder="5" /></span></label>
        <p className="text-sm font-semibold text-[var(--s-a33f27,#174C3C)]">{filledDays} of 7 days on the menu</p>
        {hasSavedPlanData && onRequestDeletePlan && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onRequestDeletePlan(filledDays)}
            className="ml-auto h-10 rounded-xl border-rose-200 font-bold text-rose-700 hover:bg-rose-50"
          >
            <Trash2 className="size-4 mr-1.5" />
            Delete plan
          </Button>
        )}
      </div>
      <div className="grid gap-4 border-t border-stone-100 pt-4 md:grid-cols-2">
        <MultiSelectTagDropdown
          label="Cuisine Tags"
          placeholder="Select cooking styles (Chettinad, Kongu Cuisine, etc.)"
          options={CUISINE_TAGS}
          selected={cuisineTags}
          onChange={(next) => { setDirty(true); setCuisineTags(next); }}
          badgeClass="bg-[var(--s-fcf1c8,#EAEAEA)] text-[var(--s-a33f27,#174C3C)] ring-1 ring-[var(--s-ebd596,#E8EDE8)]"
          hint="Select one or more regional cuisines represented in this weekly plan."
          testId="weekly-cuisine-tags-select"
        />
        <MultiSelectTagDropdown
          label="Health Tags"
          placeholder="Select dietary suitability (Diabetic Friendly, High Protein, etc.)"
          options={HEALTH_TAGS}
          selected={healthTags}
          onChange={(next) => { setDirty(true); setHealthTags(next); }}
          badgeClass="bg-amber-50 text-amber-900 ring-1 ring-amber-200"
          hint="Only select accurate health/dietary suitability tags."
          testId="weekly-health-tags-select"
        />
      </div>
      {healthTags.length > 0 && (
        <div className={`flex flex-wrap items-start gap-2.5 rounded-2xl border p-3.5 text-xs ${
          nextHealthStatus === "verified"
            ? "border-emerald-200 bg-emerald-50 text-emerald-900"
            : initialPlanTags.healthTagsStatus === "rejected" && priorHealthKey === currentHealthKey
              ? "border-rose-200 bg-rose-50 text-rose-900"
              : "border-amber-200 bg-amber-50 text-amber-950"
        }`}>
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div className="space-y-1">
            <div className="font-black">
              Health Tag Status:{" "}
              {nextHealthStatus === "verified"
                ? "Verified by Operations (Non-Medical Suitability)"
                : initialPlanTags.healthTagsStatus === "rejected" && priorHealthKey === currentHealthKey
                  ? "Rejected — Update dishes/tags and save to resubmit"
                  : "Pending Verification"}
            </div>
            <p className="leading-relaxed">
              {hasSensitiveMedicalHealthTag(healthTags)
                ? "Diabetic Friendly and Renal-Friendly tags require strict accuracy and Operations verification before approval. Sheplates never presents health tags as medically certified unless verified."
                : "Health tags are subject to Operations verification before approval and are never displayed as medically certified unless verified."}
            </p>
            {initialPlanTags.healthTagsReviewNote && (
              <p className="font-bold">Operations note: {initialPlanTags.healthTagsReviewNote}</p>
            )}
          </div>
        </div>
      )}
    </section>
    <div className="grid gap-3 md:grid-cols-2">{WEEKDAYS.map((d) => <section key={d} aria-label={WEEKDAY_NAMES[d]} className={`rounded-3xl p-4 ${draft[d].open ? "bg-white" : "bg-stone-100"}`}>
      <div className="flex items-center justify-between gap-2"><h3 className="font-black">{WEEKDAY_NAMES[d]}</h3>
        <div className="flex items-center gap-3">
          {(draft[d].text.trim() || draft[d].price.trim() || Boolean(cellFor(menus, vendor.id, d, meal, diet)?.dishes.length)) && (
            <button
              type="button"
              disabled={clearingDay === d}
              onClick={() => void deleteDayMenu(d)}
              aria-label={`Delete ${WEEKDAY_NAMES[d]} menu`}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
            >
              <Trash2 className="size-3" />
              {clearingDay === d ? "Deleting…" : "Delete day"}
            </button>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-xs font-bold"><input type="checkbox" checked={draft[d].open} onChange={(e) => set(d, { open: e.target.checked })} className="size-4 accent-[var(--s-202923,#174C3C)]" />{draft[d].open ? "Cooking" : "Off"}</label>
        </div></div>
      <textarea aria-label={`${WEEKDAY_NAMES[d]} dishes`} disabled={!draft[d].open} value={draft[d].text} onChange={(e) => set(d, { text: e.target.value })} rows={4} placeholder={"One dish per line\nRice\nSambar\nCurd"} className={`${field} mt-2 disabled:opacity-50`} />
      <div className="mt-2 flex items-center justify-between gap-2"><label className="flex items-center gap-2 text-xs font-bold text-[var(--s-33362f,#202923)]">Price ₹<input aria-label={`${WEEKDAY_NAMES[d]} price`} inputMode="decimal" disabled={!draft[d].open} value={draft[d].price} onChange={(e) => set(d, { price: e.target.value.replace(/[^\d.]/g, "") })} className={`${field} h-9 w-24 p-0 px-2.5 disabled:opacity-50`} /></label>
        <button type="button" onClick={() => copyToAll(d)} disabled={!draft[d].open} className="text-[11px] font-bold text-[var(--s-a33f27,#174C3C)] underline disabled:opacity-40">Copy dishes to all days</button></div>
      <div className="mt-1 text-[11px] text-[var(--s-565b50,#69756E)]">{normalizeDishes(draft[d].text).length} / {MAX_DISHES} dishes</div></section>)}</div>
    <div className="sticky bottom-3 flex justify-start"><Button onClick={() => void save()} disabled={busy} className="h-12 rounded-2xl bg-[var(--s-cc3a1e,#174C3C)] px-8 shadow-lg">{busy ? "Saving…" : `Save ${planName(meal, diet)}`}</Button></div>
  </div>;
}

/* ---------------------------------------- Customer ---------------------------------------- */
export function StoreMenuFilterBar({
  mealCategories,
  foodPreferences,
  selectedMeal,
  selectedPref,
  onSelectMeal,
  onSelectPref,
}: {
  mealCategories: string[];
  foodPreferences: Array<{ value: string; label: string }>;
  selectedMeal: string;
  selectedPref: string;
  onSelectMeal: (value: string) => void;
  onSelectPref: (value: string) => void;
}) {
  if (!mealCategories.length && !foodPreferences.length) return null;
  const showAllMeals = mealCategories.length > 0;
  const showAllPrefs = foodPreferences.length > 0;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="store-menu-filters">
      {showAllMeals && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Meal category filter">
          <button type="button" aria-pressed={selectedMeal === "all"} onClick={() => onSelectMeal("all")} className={chip(selectedMeal === "all")}>
            All
          </button>
          {mealCategories.map((cat) => (
            <button
              key={cat}
              type="button"
              aria-pressed={selectedMeal === cat}
              onClick={() => onSelectMeal(selectedMeal === cat ? "all" : cat)}
              className={chip(selectedMeal === cat)}
            >
              {cat}
            </button>
          ))}
        </div>
      )}
      {showAllMeals && showAllPrefs && <span className="hidden h-6 w-px bg-stone-300 sm:inline-block" aria-hidden="true" />}
      {showAllPrefs && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Food preference filter">
          {!showAllMeals && (
            <button type="button" aria-pressed={selectedPref === "all"} onClick={() => onSelectPref("all")} className={chip(selectedPref === "all")}>
              All
            </button>
          )}
          {foodPreferences.map((pref) => (
            <button
              key={pref.value}
              type="button"
              aria-pressed={selectedPref === pref.value}
              onClick={() => onSelectPref(selectedPref === pref.value ? "all" : pref.value)}
              className={chip(selectedPref === pref.value)}
            >
              {pref.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The values the schedule form opens with. A plan from the weekly menu sets the days; She Agent can also set the quantity, "Daily" and an end date. */
export type PlanPreset = Omit<PlanChoice, "recurrence"> & { recurrence: PlanChoice["recurrence"] | "Daily"; quantity?: number; endDate?: string };
export function WeeklyMenuTab({ vendor, state, tomorrow, onPlan }: { vendor: Vendor; state: V3State; tomorrow: string; onPlan: (product: Product, preset: PlanPreset) => void }) {
  const menus = useMemo(() => state.weeklyMenus || [], [state.weeklyMenus]);
  const offered = useMemo(() => plansOffered(menus, vendor.id), [menus, vendor.id]);
  const [meal, setMeal] = useState<Meal | null>(null), [diet, setDiet] = useState<Diet | null>(null);
  const [cuisineFilter, setCuisineFilter] = useState<string>("all");
  const [healthFilter, setHealthFilter] = useState<string>("all");

  const vendorTags = useMemo(() => allVendorPlanTags(menus, vendor.id), [menus, vendor.id]);
  const matchingOffered = useMemo(() => {
    return offered.filter((o) => {
      const tags = planTagsFor(menus, vendor.id, o.meal, o.diet);
      const visibleHealth = visibleCustomerHealthTags(tags.healthTags, tags.healthTagsStatus).tags;
      if (cuisineFilter !== "all" && !tags.cuisineTags.includes(cuisineFilter)) return false;
      if (healthFilter !== "all" && !visibleHealth.includes(healthFilter)) return false;
      return true;
    });
  }, [offered, menus, vendor.id, cuisineFilter, healthFilter]);

  if (!offered.length) return <div className="rounded-2xl bg-stone-50 p-6 text-center text-sm text-stone-500">This kitchen has not published a weekly menu yet.</div>;
  const activePool = matchingOffered;
  const mealsOffered = MEALS.filter((m) => activePool.some((o) => o.meal === m));
  const m = meal && mealsOffered.includes(meal) ? meal : mealsOffered[0];
  const dietsOffered = m ? DIETS.filter((d) => activePool.some((o) => o.meal === m && o.diet === d)) : [];
  const dt = diet && dietsOffered.includes(diet) ? diet : dietsOffered[0];
  const plan = m && dt ? planProductOf(state.products, vendor.id, m, dt) : undefined;
  const open = m && dt ? orderableDays(menus, vendor.id, m, dt) : [];
  const markup = plan ? state.markups?.[plan.id] || 0 : 0;
  const unitOn = (d: Weekday) => (plan && m && dt) ? withMarkup(dayPrice(cellFor(menus, vendor.id, d, m, dt), plan.vendorPrice), markup) : 0;
  const weekTotal = open.reduce((sum, d) => sum + unitOn(d), 0);
  const prefLabel = (d: Diet) => STORE_FOOD_PREF_OPTIONS.find((opt) => opt.value === d)?.label ?? DIET_LABEL[d];
  const selectedPlanTags = m && dt ? planTagsFor(menus, vendor.id, m, dt) : { cuisineTags: [], healthTags: [], healthTagsStatus: "unverified" as HealthTagVerificationStatus };

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="weekly-menu-filters">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Meal">{mealsOffered.map((x) => <button key={x} type="button" aria-pressed={m === x} onClick={() => setMeal(x)} className={chip(m === x)}>{MEAL_LABEL[x]}</button>)}</div>
      {mealsOffered.length > 0 && dietsOffered.length > 0 && <span className="hidden h-6 w-px bg-stone-300 sm:inline-block" aria-hidden="true" />}
      {dietsOffered.length > 0 && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Food preference">{dietsOffered.map((x) => <button key={x} type="button" aria-pressed={dt === x} onClick={() => setDiet(x)} className={chip(dt === x)}>{prefLabel(x)}</button>)}</div>}
    </div>
    {(vendorTags.cuisineTags.length > 0 || vendorTags.healthTags.length > 0) && (
      <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--s-faf6ec,#EAEAEA)] p-2.5" data-testid="weekly-cuisine-health-filters">
        {vendorTags.cuisineTags.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs font-bold text-stone-700">
            <span>Cuisine</span>
            <select
              aria-label="Filter weekly plans by cuisine"
              value={cuisineFilter}
              onChange={(e) => setCuisineFilter(e.target.value)}
              className="h-9 rounded-full border border-stone-200 bg-white px-3 text-xs font-bold text-[var(--s-1e1f1a,#202923)] outline-none focus:border-[var(--s-202923,#174C3C)]"
            >
              <option value="all">All cuisines</option>
              {vendorTags.cuisineTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
            </select>
          </label>
        )}
        {vendorTags.healthTags.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs font-bold text-stone-700">
            <span>Health</span>
            <select
              aria-label="Filter weekly plans by health tag"
              value={healthFilter}
              onChange={(e) => setHealthFilter(e.target.value)}
              className="h-9 rounded-full border border-stone-200 bg-white px-3 text-xs font-bold text-[var(--s-1e1f1a,#202923)] outline-none focus:border-[var(--s-202923,#174C3C)]"
            >
              <option value="all">All health tags</option>
              {vendorTags.healthTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
            </select>
          </label>
        )}
        {(cuisineFilter !== "all" || healthFilter !== "all") && (
          <button
            type="button"
            onClick={() => { setCuisineFilter("all"); setHealthFilter("all"); }}
            className="text-xs font-bold text-[var(--s-a33f27,#174C3C)] hover:underline px-2"
          >
            Reset tag filters
          </button>
        )}
      </div>
    )}
    {(!m || !dt) ? (
      <div className="rounded-2xl bg-stone-50 p-6 text-center space-y-2">
        <p className="text-sm font-bold text-stone-700">No weekly plans match the selected Cuisine or Health tags</p>
        <button type="button" onClick={() => { setCuisineFilter("all"); setHealthFilter("all"); }} className="inline-flex h-9 items-center rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 text-xs font-bold text-white">Reset tag filters</button>
      </div>
    ) : (
      <>
        <WeeklyPlanTagBadges
          cuisineTags={selectedPlanTags.cuisineTags}
          healthTags={selectedPlanTags.healthTags}
          healthTagsStatus={selectedPlanTags.healthTagsStatus}
        />
        <p className="text-xs font-bold text-stone-500">Same price every day. Each day has its own price. Orders and schedules start from tomorrow.</p>
        {!plan || !plan.active ? <div className="rounded-2xl bg-stone-50 p-4 text-sm text-stone-500">This plan is not on sale right now.</div> : <>
          <button type="button" onClick={() => onPlan(plan, planChoice("whole_week", open[0], open, tomorrow))} className="w-full rounded-2xl bg-[var(--s-cc3a1e,#174C3C)] px-4 py-3 text-sm font-black text-white">Schedule the whole week ({open.length} day{open.length === 1 ? "" : "s"}) · ₹{Math.round(weekTotal)} a week</button>
          <ul className="space-y-2">{WEEKDAYS.map((d) => { const cell = cellFor(menus, vendor.id, d, m, dt); const ok = isOrderable(cell); return <li key={d} className={`rounded-2xl p-3 ${ok ? "bg-white shadow-sm ring-1 ring-stone-200/70" : "bg-stone-100 text-stone-400"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2"><b>{WEEKDAY_NAMES[d]}{ok && <span className="ml-2 text-sm font-black text-[var(--s-a33f27,#174C3C)]">₹{Math.round(unitOn(d))}</span>}</b>{ok ? <span className="flex gap-1.5"><button type="button" onClick={() => onPlan(plan, planChoice("single_day", d, open, tomorrow))} className="h-9 rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 text-xs font-bold text-white">Order this day</button><button type="button" onClick={() => onPlan(plan, planChoice("weekly_day", d, open, tomorrow))} className="h-9 rounded-full bg-white px-4 text-xs font-bold ring-1 ring-stone-300">Every {d}</button></span> : <span className="text-xs font-bold">Not cooking</span>}</div>
            {ok && <p className="mt-1.5 text-sm leading-6 text-stone-600">{cell!.dishes.join(" · ")}</p>}</li>; })}</ul></>}
      </>
    )}
  </div>;
}
