"use client";
// Public social profile + account hub (Profile tab), and the public vendor
// profile that opens from vendor cards across the app.
import { useState } from "react";
import { errorMessage } from "@/lib/error-message";
import type * as React from "react";
import Image from "next/image";
import { BadgeCheck, Camera, CalendarDays, ChevronRight, ClipboardCheck, Heart, HelpCircle, ListChecks, LogOut, Package, ShoppingCart, TicketCheck, UserRound, Zap, FileText, MapPin } from "@/components/icons";
import { ArrowLeft, Heart as HeartOutline, ShoppingBag, Store, UserPlus, Users, QrCode, Search, ShoppingCart as CartOutline } from "lucide-react";
import { VendorQrCode } from "@/components/vendor-qr-code";
import { toast } from "sonner";
import { FoodTypeMark } from "@/components/food-type-mark";
import { isFoodBrandVendor } from "@/lib/city-wide-brands";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { calculateBillingSummary } from "@/lib/billing";
import { discountPercent, dropDisplayStatus, formatCountdown, type FoodDrop } from "@/lib/food-drops";
import type { Product, V3State, Vendor } from "@/components/sheplates-v3";
import { isProductOrderableToday } from "@/lib/same-day-scheduling";
import { StoreMenuFilterBar, WeeklyMenuTab, type PlanPreset } from "@/components/weekly-menu";
import { filterStoreProducts, getAvailableStoreMenuFilters } from "@/lib/store-menu-filters";
import { plansOffered } from "@/lib/weekly-menu";
import { compressImage, type SocialApi } from "@/lib/social";
import { GENDERS, saveOwnPhone, useProfileExtras, type ProfileExtras } from "@/lib/profile-extras";
import { Avatar, EmptyState, PhotoTile, SegTabs, ShopStatusBoard, Stars, money, priceOf, shortArea, useTicker, vendorPhoto, vendorRating } from "./kit";
import { LazyMap, vendorDistanceKm } from "./discover";
import { DesignIcon } from "./design-icon";
import type { FoodShort } from "@/lib/food-shorts";
import { ShortThumb } from "./shorts";
import { DiscoverCard, FollowListDialog, FollowRequestsPanel } from "./people";
import type { PeopleApi } from "@/lib/people";
import type { StatusesApi } from "@/lib/statuses";

type Coords = { latitude?: number; longitude?: number; address?: string };
function CameraPick({ label, onFile }: { label: string; onFile: (file: File) => void }) {
  return <label className="ep-cam" title={label}><Camera className="size-6" aria-hidden="true" /><input type="file" accept="image/*" aria-label={label} onChange={(e) => { const file = e.target.files?.[0]; if (file) onFile(file); e.target.value = ""; }} /></label>;
}

function EditProfileDialog({ onClose, social, name, email, phone, details, onPhone }: { onClose: () => void; social: SocialApi; name: string; email: string; phone: string; details: ReturnType<typeof useProfileExtras>; onPhone: (phone: string) => void }) {
  const [handle, setHandle] = useState(social.profile.handle); const [bio, setBio] = useState(social.profile.bio); const [busy, setBusy] = useState(false);
  const [mobile, setMobile] = useState(phone);
  const [draft, setDraft] = useState<ProfileExtras>(details.extras);
  async function pick(field: "photo" | "cover", file: File) {
    try { const image = await compressImage(file, field === "photo" ? 480 : 1400, 0.78); setDraft((current) => ({ ...current, [field]: image })); }
    catch (error) { toast.error(errorMessage(error, "That photo could not be used")); }
  }
  async function save() {
    const number = mobile.replace(/[\s-]/g, "");
    if (number && number !== phone && !/^\+?\d{10,13}$/.test(number)) { toast.error("Enter a 10 digit phone number"); return; }
    setBusy(true);
    try {
      await social.saveProfile({ handle, bio });
      if (number && number !== phone) { await saveOwnPhone(number); onPhone(number); }
      if (details.available) await details.save(draft);
      toast.success("Profile updated"); onClose();
    } catch (error) { toast.error(errorMessage(error, "Profile could not be saved")); } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(v) => !v && onClose()}><DialogContent className="ep max-h-[92vh] overflow-y-auto rounded-2xl sm:max-w-md">
    <DialogHeader><DialogTitle className="ep-title">Edit profile</DialogTitle><DialogDescription>Only your name, handle and bio are public. Diet, allergies and addresses never appear here.</DialogDescription></DialogHeader>
    <div className="ep-who"><span className="ep-photo">{draft.photo ? <img src={draft.photo} alt="Your profile photo" /> : <Avatar name={name} size={96} />}{details.available && <CameraPick label="Change profile photo" onFile={(file) => void pick("photo", file)} />}</span><b>{name}</b></div>
    <div className="ep-field"><span>@</span><input value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))} maxLength={24} aria-label="Handle" placeholder="User name" /></div>
    <div className="ep-field off"><input value={email} readOnly aria-label="Email" /></div>
    <div className="ep-field"><input value={mobile} onChange={(e) => setMobile(e.target.value.replace(/[^\d+ -]/g, ""))} inputMode="tel" maxLength={16} aria-label="Phone number" placeholder="Phone number" /></div>
    {details.available && <>
      <div className="ep-field"><select value={draft.gender} onChange={(e) => setDraft((current) => ({ ...current, gender: e.target.value }))} aria-label="Gender"><option value="">Gender</option>{GENDERS.map((gender) => <option key={gender} value={gender}>{gender}</option>)}</select></div>
      <div><p className="ep-label">Cover Photo</p><div className="ep-cover"><img src={draft.cover || "/design/profile/banner.webp"} alt="Your cover photo" /><CameraPick label="Change cover photo" onFile={(file) => void pick("cover", file)} /></div></div>
    </>}
    <div><textarea value={bio} onChange={(e) => setBio(e.target.value)} maxLength={160} rows={4} aria-label="Bio" placeholder="Bio" className="ep-bio" /><span className="ep-count">{bio.length}/160</span></div>
    <button type="button" disabled={busy} onClick={() => void save()} className="ep-save">{busy ? "Saving…" : "Save changes"}</button>
  </DialogContent></Dialog>;
}

export function ProfileTab({ session, state, setState, social, people, statuses, onNavigate, onSetLocation, onOpenVendor, onReplayTour, onSignOut }: {
  session: { name: string; email: string }; state: V3State; setState: React.Dispatch<React.SetStateAction<V3State>>; social: SocialApi; people: PeopleApi; statuses: StatusesApi; onNavigate: (label: string) => void; onSetLocation: () => void; onOpenVendor: (vendorId: string) => void; onReplayTour: () => void; onSignOut: () => void;
}) {
  const [editing, setEditing] = useState(false); const [list, setList] = useState<null | "followers" | "following">(null); const [vendorListOpen, setVendorListOpen] = useState(false); const [privacyBusy, setPrivacyBusy] = useState(false);
  const customer = state.customers.find((c) => c.email === session.email);
  const details = useProfileExtras(session.email);
  async function setAccountPrivacy(privateAccount: boolean) {
    setPrivacyBusy(true);
    try {
      await people.setPrivateAccount(privateAccount);
      setState((current) => ({ ...current, customers: current.customers.map((item) => item.email === session.email ? { ...item, privateAccount } : item) }));
      toast.success(privateAccount ? "Private account enabled" : "Public account enabled");
    } catch (error) { toast.error(errorMessage(error, "Account privacy could not be updated")); }
    finally { setPrivacyBusy(false); }
  }
  const myReviews = state.reviews.filter((r) => r.customerEmail === session.email);
  const links: [string, React.ComponentType<{ className?: string }>][] = [["Wishlist", Heart], ["Profile & food", UserRound], ["Orders", Package], ["My schedule", CalendarDays], ["Food Drops", Zap], ["My quotations", ClipboardCheck], ["Ticket centre", TicketCheck]];
  const active = statuses.mine.length;
  return <div className="pf mx-auto max-w-3xl space-y-5">
    <section className="k-prof pf-hero">
      <div className="pf-banner" aria-hidden="true"><img src={details.extras.cover || "/design/profile/banner.webp"} alt="" /></div>
      <div className="k-prof-head pf-head"><span className="pf-av">{details.extras.photo ? <img className="pf-photo" src={details.extras.photo} alt="" /> : <Avatar name={session.name} size={96} ring />}</span>
        <div className="min-w-0 flex-1"><h1 className="truncate text-[22px] font-bold">{session.name}</h1><div className="pf-contact text-sm text-[var(--s-565b50,#69756E)]"><span>@{social.profile.handle} · {session.email}</span>{customer?.phone ? <span>{customer.phone.startsWith("+") ? customer.phone : `+91 ${customer.phone}`}</span> : null}</div>
          <div className="mt-1 text-xs font-bold text-stone-500">{shortArea(customer?.address)}</div></div></div>
      <div className="pf-about"><h2>About</h2><p className="mt-3 text-sm leading-6 text-stone-600">{social.profile.bio || "Add a bio so neighbours know what you love to eat."}</p></div>
      <div className="pf-stats mt-4 grid gap-3 sm:grid-cols-2" data-testid="profile-stats">
        <section className="rounded-2xl bg-stone-50 p-3" aria-label="People followers and following"><h2 className="px-1 text-[10px] font-black uppercase tracking-[.12em] text-stone-400">People</h2><div className="mt-1 grid grid-cols-3 gap-1 text-center">
          <button type="button" onClick={() => setList("followers")} className="rounded-xl py-1 transition hover:bg-white" aria-label={`People followers ${people.followCounts.followers}`}><Users className="pf-sico" aria-hidden="true" /><div className="text-lg font-black">{people.followCounts.followers}</div><div className="text-[11px] font-bold text-stone-500">Followers</div></button>
          <button type="button" onClick={() => setList("following")} className="rounded-xl py-1 transition hover:bg-white" aria-label={`People following ${people.followCounts.following}`}><UserPlus className="pf-sico" aria-hidden="true" /><div className="text-lg font-black">{people.followCounts.following}</div><div className="text-[11px] font-bold text-stone-500">Following</div></button>
          <button type="button" onClick={() => onNavigate("Orders")} className="rounded-xl py-1 transition hover:bg-white" aria-label={`Orders ${state.orders.filter((o) => o.customerEmail === session.email).length}`}><ShoppingBag className="pf-sico" aria-hidden="true" /><div className="text-lg font-black">{state.orders.filter((o) => o.customerEmail === session.email).length}</div><div className="text-[11px] font-bold text-stone-500">Orders</div></button>
        </div></section>
        <section className="rounded-2xl bg-stone-50 p-3" aria-label="Vendors you follow"><h2 className="px-1 text-[10px] font-black uppercase tracking-[.12em] text-stone-400">Vendors</h2><button type="button" onClick={() => setVendorListOpen(true)} className="mt-1 w-full rounded-xl py-1 text-center transition hover:bg-white" aria-label={`Vendors following ${social.followed.length}`}><Store className="pf-sico" aria-hidden="true" /><div className="text-lg font-black">{social.followed.length}</div><div className="text-[11px] font-bold text-stone-500">Vendors I follow</div></button></section>
      </div>
      <button type="button" onClick={() => setEditing(true)} className="pf-edit mt-4 h-11 w-full rounded-xl border border-stone-300 text-sm font-black transition hover:border-[var(--s-202923,#174C3C)] hover:text-[var(--s-a33f27,#174C3C)]">Edit Profile</button>
    </section>
    <div className="pf-prefhead"><p>Preferences</p><h2>Account &amp; Privacy</h2><span>Manage how people can connect with and discover you.</span></div>
    <section className="k-rowcard" aria-label="Account privacy">
      <div className="min-w-0"><h2 className="text-sm font-black">{people.privateAccount ? "Private account" : "Public account"}</h2><p className="mt-1 text-xs leading-5 text-stone-500">{people.privateAccount ? "People must request to follow you. You approve each request." : "Other customers can follow you without approval."}</p></div>
      <button type="button" role="switch" aria-label="Private account" aria-checked={people.privateAccount} disabled={privacyBusy} onClick={() => void setAccountPrivacy(!people.privateAccount)} className={`relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-60 ${people.privateAccount ? "bg-[var(--s-cc3a1e,#174C3C)]" : "bg-stone-300"}`}><span className={`absolute top-0.5 size-6 rounded-full bg-white shadow transition-all ${people.privateAccount ? "left-[22px]" : "left-0.5"}`} /></button>
    </section>
    <FollowRequestsPanel people={people} />
    <section className="k-rowcard" aria-label="Your status">
      <div className="min-w-0"><h2 className="text-sm font-black">Your status</h2><p className="mt-0.5 text-xs font-bold text-stone-500">{active ? `${active} active. Each disappears after 24 hours.` : "Share a photo or a 30 second video. It disappears after 24 hours."}</p></div>
      <button type="button" onClick={() => onNavigate("Stories")} className="shrink-0 rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 py-2 text-xs font-black text-white">{active ? "View" : "Add status"}</button>
    </section>
    <DiscoverCard people={people} onSetLocation={onSetLocation} />
    {myReviews.length > 0 && <section className="space-y-2" aria-label="My reviews"><h2 className="px-1 text-xs font-black uppercase tracking-[.14em] text-stone-400">My reviews</h2>{myReviews.map((r) => { const product = state.products.find((p) => p.id === r.productId); return <div key={r.id} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-stone-200/70"><div className="flex items-center justify-between gap-2"><b className="truncate">{product?.name || "Product"}</b><Stars value={r.rating} /></div><p className="mt-1 text-sm text-stone-600">{r.comment || "No written feedback."}</p></div>; })}</section>}
    <section className="k-rows pf-links" aria-label="Account">
      {links.map(([label, Icon]) => <button key={label} type="button" onClick={() => onNavigate(label)} className="k-row"><Icon className="size-5" /><span className="grow">{label}</span><ChevronRight className="size-5 text-[var(--s-62675b,#69756E)]" /></button>)}
      <button type="button" onClick={() => onNavigate("Cart")} className="k-row"><ShoppingCart className="size-5" /><span className="grow">Cart</span><ChevronRight className="size-5 text-[var(--s-62675b,#69756E)]" /></button>
      <button type="button" onClick={onReplayTour} className="k-row"><HelpCircle className="size-5" /><span className="grow">Help · Product tour</span><ChevronRight className="size-5 text-[var(--s-62675b,#69756E)]" /></button>
      <div className="k-row"><FileText className="size-5" /><span className="grow">Terms and Conditions · Privacy Policy</span></div>
      <button type="button" onClick={onSignOut} className="k-signout"><LogOut className="size-5" />Sign out</button>
    </section>
    {editing && <EditProfileDialog onClose={() => setEditing(false)} social={social} name={session.name} email={session.email} phone={customer?.phone || ""} details={details} onPhone={(phone) => setState((current) => ({ ...current, customers: current.customers.map((item) => item.email === session.email ? { ...item, phone } : item) }))} />}
    <FollowListDialog open={list !== null} kind={list || "followers"} onClose={() => setList(null)} people={people} />
    <Dialog open={vendorListOpen} onOpenChange={(value) => !value && setVendorListOpen(false)}><DialogContent className="max-h-[85vh] overflow-y-auto rounded-[28px] sm:max-w-md"><DialogHeader><DialogTitle className="text-lg font-black">Vendors I follow</DialogTitle><DialogDescription>The stores you follow on Sheplates appear here.</DialogDescription></DialogHeader>{social.followed.length ? <div className="space-y-2">{social.followed.map((vendorId) => { const vendor = state.vendors.find((item) => item.id === vendorId); if (!vendor) return null; return <button key={vendorId} type="button" onClick={() => { setVendorListOpen(false); onOpenVendor(vendorId); }} className="flex w-full items-center gap-3 rounded-2xl border border-stone-200/70 bg-white p-3 text-left transition hover:bg-stone-50"><span className="grid size-10 place-items-center rounded-xl bg-[var(--s-fcf1c8,#EAEAEA)] text-sm font-black text-[var(--s-a33f27,#174C3C)]">{vendor.businessName.slice(0, 1)}</span><span className="min-w-0 flex-1"><b className="block truncate text-sm">{vendor.businessName}</b><span className="block truncate text-xs text-stone-500">{vendor.category}</span></span><span className="text-xs font-black text-[var(--s-a33f27,#174C3C)]">View</span></button>; })}</div> : <EmptyState emoji="🏪" title="No followed vendors yet" body="Open a vendor profile from Marketplace and tap Follow to save a store here." />}</DialogContent></Dialog>
  </div>;
}

/* ---------- Public vendor profile ---------- */

const VENDOR_TABS = ["Menu", "New Products", "Food Drops", "About", "Shorts", "Reviews", "Weekly menu", "Schedule"] as const;
type VendorTabKey = (typeof VENDOR_TABS)[number];

function ProductRow({ product, vendor, state, customerEmail, onPlan, onToggleWishlist, isNew, planLabel = "Schedule" }: { product: Product; vendor?: Vendor; state: V3State; customerEmail: string; onAdd?: (p: Product) => void; onPlan: (p: Product) => void; onToggleWishlist: (p: Product) => void; isNew?: boolean; planLabel?: string }) {
  const isWishlisted = state.wishlist.some((item) => item.customerEmail === customerEmail && item.productId === product.id);
  const [descExpanded, setDescExpanded] = useState(false);
  const hasDesc = Boolean(product.description?.trim());
  const availableTodayCheck = vendor
    ? isProductOrderableToday({ vendor, product, deliverySlots: state.deliverySlots || [] })
    : { showAvailableTodayTag: false };
  return <article className="sv-card">
    <div className="sv-img">
      <PhotoTile imageUrl={product.imageUrl} category={product.category} className="h-full w-full" emojiSize={36}>{isNew && <span className="sv-new">New</span>}</PhotoTile>
      <button type="button" onClick={() => onToggleWishlist(product)} aria-label={isWishlisted ? "Remove from wishlist" : "Save to wishlist"} aria-pressed={isWishlisted} title={isWishlisted ? "Remove from wishlist" : "Add to wishlist"} className={`sv-heart${isWishlisted ? " on" : ""}`}><Heart className="size-5" /></button>
    </div>
    <div className="sv-body">
      <div className="sv-name"><h4><span>{product.name}</span><FoodTypeMark type={product.foodType} hideLabel /></h4></div>
      <p className="sv-unit">{product.baseUnit}{product.calories > 0 ? ` · ${product.calories} kcal` : ""}</p>
      {hasDesc && <div className="sv-desc">
        <p className={descExpanded ? "whitespace-pre-wrap break-words" : "line-clamp-2 break-words"}>{product.description!.trim()}</p>
        {product.description!.trim().length > 70 && <button type="button" onClick={() => setDescExpanded(!descExpanded)}>{descExpanded ? "less" : "more"}</button>}
      </div>}
      {(availableTodayCheck.showAvailableTodayTag || product.dietaryTags[0]) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {availableTodayCheck.showAvailableTodayTag && (
            <span
              data-testid="available-today-tag"
              className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700"
            >
              Available Today
            </span>
          )}
          {product.dietaryTags[0] && <span className="sv-tag">{product.dietaryTags[0]}</span>}
        </div>
      )}
      <p className="sv-price">{money(priceOf(product, state))}</p>
      <button type="button" onClick={() => onPlan(product)} className="sv-btn"><CalendarDays className="size-4" />{planLabel}</button>
    </div>
  </article>;
}

function VendorDropRow({ drop, product, vendor, onPreorder }: { drop: FoodDrop; product?: Product; vendor: V3State["vendors"][number]; onPreorder: (d: FoodDrop) => void }) {
  const now = useTicker();
  const currentTime = new Date(now);
  const status = dropDisplayStatus(drop, currentTime);
  const gst = calculateBillingSummary({
    items: [{ name: drop.title, price: drop.dropPrice, quantity: 1, category: product?.category }],
    mode: "self_pickup",
    gstMode: vendor.gstMode,
    vendorCategory: vendor.category,
    vendorPlan: vendor.plan,
    commissionPercentOverride: vendor.commissionPercent,
  });
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-stone-200/70 bg-white p-3">
      <PhotoTile imageUrl={drop.imageUrl || product?.imageUrl} category={product?.category} className="size-14 shrink-0 rounded-xl" emojiSize={24} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-black">{drop.title}</div>
        <div className="mt-0.5 text-xs font-bold text-stone-500">
          {status === "live" ? <>Ends in {formatCountdown(drop.endsAt, currentTime)}</> : drop.remainingQuantity <= 0 ? <span className="text-red-600">Sold Out</span> : <>Upcoming</>} · {drop.remainingQuantity <= 0 ? "0 left" : `${drop.remainingQuantity} left`} · Max {Math.max(1, drop.maxQuantityPerCustomer ?? drop.totalQuantity ?? 1)}/customer · {discountPercent(drop)}% off
        </div>
        <div className="mt-0.5 text-[11px] font-semibold text-[var(--s-a33f27,#174C3C)]">
          {gst.gstAmount > 0 ? `+ ${money(gst.gstAmount)} GST (${gst.gstRate}%)` : "0% GST"}
        </div>
      </div>
      <div className="text-right">
        <div className="font-black">{money(drop.dropPrice)}</div>
        {drop.originalPrice > drop.dropPrice && <div className="text-[11px] text-stone-400 line-through">{money(drop.originalPrice)}</div>}
        <button
          type="button"
          aria-label={`Schedule ${drop.title}`}
          disabled={status !== "live" || drop.remainingQuantity <= 0}
          onClick={() => onPreorder(drop)}
          className={`mt-1 rounded-full px-4 py-1.5 text-xs font-black text-white disabled:cursor-not-allowed ${drop.remainingQuantity <= 0 ? "bg-stone-400" : status === "live" ? "bg-[var(--s-cc3a1e,#174C3C)]" : "bg-[var(--s-62675b,#69756E)]"}`}
        >
          {drop.remainingQuantity <= 0 ? "Sold Out" : status === "live" ? "Preorder" : "Upcoming"}
        </button>
      </div>
    </div>
  );
}

export function VendorProfileDialog({ vendorId, onClose, state, customerEmail, social, profile, onAdd, onPlan, onToggleWishlist, onClaimDrop, onPreorderDrop, onFollowed, shorts = [], onOpenShorts, cartLines = [], onViewCart, tomorrow = "", isGuest = false, onRequireAuth, onGo }: {
  tomorrow?: string;
  cartLines?: { id: string; name: string; quantity: number; total: number }[]; onViewCart?: () => void; shorts?: FoodShort[]; onOpenShorts?: (list: FoodShort[], index: number) => void;
  vendorId: string | null; onClose: () => void; state: V3State; customerEmail: string; social: SocialApi; profile: Coords;
  onAdd: (p: Product) => void; onPlan: (p: Product, preset?: PlanPreset) => void; onToggleWishlist: (p: Product) => void; onClaimDrop?: (d: FoodDrop, q: number) => Promise<void>; onPreorderDrop?: (d: FoodDrop) => void; onFollowed?: (vendor: V3State["vendors"][number]) => void;
  isGuest?: boolean;
  onRequireAuth?: (action: { type: string; product?: Product; preset?: PlanPreset; drop?: FoodDrop }) => void;
  onGo?: (page: "Wishlist" | "Search") => void;
}) {
  const [tab, setTab] = useState<VendorTabKey>("Menu");
  const [qrOpen, setQrOpen] = useState(false);
  const [menuFilterState, setMenuFilterState] = useState<{ vendorId: string; meal: string; pref: string }>({ vendorId: "", meal: "all", pref: "all" });
  const vendor = vendorId ? state.vendors.find((v) => v.id === vendorId) : undefined;
  if (!vendor) return null;

  const handleAdd = (p: Product) => {
    if (isGuest || !customerEmail) {
      onRequireAuth?.({ type: "add_to_cart", product: p });
      return;
    }
    onAdd(p);
  };
  const handlePlan = (p: Product, preset?: PlanPreset) => {
    if (isGuest || !customerEmail) {
      onRequireAuth?.({ type: "plan", product: p, preset });
      return;
    }
    onPlan(p, preset);
  };
  const handleToggleWishlist = (p: Product) => {
    if (isGuest || !customerEmail) {
      onRequireAuth?.({ type: "wishlist", product: p });
      return;
    }
    onToggleWishlist(p);
  };
  const handleViewCart = () => {
    if (isGuest || !customerEmail) {
      onRequireAuth?.({ type: "checkout" });
      return;
    }
    onViewCart?.();
  };

  const products = state.products.filter((p) => p.vendorId === vendor.id && p.active);
  const availableFilters = getAvailableStoreMenuFilters(products);
  const activeMealFilter = menuFilterState.vendorId === vendor.id && availableFilters.mealCategories.includes(menuFilterState.meal) ? menuFilterState.meal : "all";
  const activePrefFilter = menuFilterState.vendorId === vendor.id && availableFilters.foodPreferences.some((p) => p.value === menuFilterState.pref) ? menuFilterState.pref : "all";
  const filteredProducts = filterStoreProducts(products, { mealCategory: activeMealFilter, foodPreference: activePrefFilter });
  const hasActiveMenuFilter = activeMealFilter !== "all" || activePrefFilter !== "all";
  const selectMealFilter = (value: string) => setMenuFilterState({ vendorId: vendor.id, meal: value, pref: activePrefFilter });
  const selectPrefFilter = (value: string) => setMenuFilterState({ vendorId: vendor.id, meal: activeMealFilter, pref: value });
  const resetMenuFilters = () => setMenuFilterState({ vendorId: vendor.id, meal: "all", pref: "all" });
  const drops = state.foodDrops.filter((d) => {
    if (d.vendorId !== vendor.id) return false;
    const ds = dropDisplayStatus(d);
    return ds === "live" || ds === "scheduled" || (ds === "sold_out" && new Date(d.endsAt).getTime() > Date.now());
  });
  const handlePreorderDrop = (d: FoodDrop) => {
    if (isGuest || !customerEmail) {
      onRequireAuth?.({ type: "claim_drop", drop: d });
      return;
    }
    if (onPreorderDrop) {
      onPreorderDrop(d);
    } else if (onClaimDrop) {
      void onClaimDrop(d, 1);
    }
  };
  const productIds = new Set(products.map((p) => p.id)); const reviews = state.reviews.filter((r) => productIds.has(r.productId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const rating = vendorRating(state, vendor.id); const distance = vendorDistanceKm(profile, vendor); const following = social.followed.includes(vendor.id);
  const photo = vendorPhoto(state, vendor);
  return <Dialog open onOpenChange={(v) => !v && onClose()}><DialogContent className="st-page max-h-[94vh] gap-0 overflow-y-auto overflow-x-hidden rounded-[28px] p-0 sm:max-w-5xl [&>*]:min-w-0">
    <DialogHeader className="sr-only"><DialogDescription>{vendor.businessName} — public vendor profile</DialogDescription></DialogHeader>
    <div className="st-head">
      <button type="button" aria-label="Back" onClick={onClose}><ArrowLeft className="size-6" /></button>
      <b>Store</b>
      {onGo && <button type="button" aria-label="Wishlist" onClick={() => onGo("Wishlist")}><HeartOutline className="size-5" /></button>}
      {onGo && <button type="button" aria-label="Search" onClick={() => onGo("Search")}><Search className="size-5" /></button>}
      {onViewCart && <button type="button" aria-label="Cart" onClick={handleViewCart}><CartOutline className="size-5" /></button>}
    </div>
    <div className="st-banner"><PhotoTile imageUrl={vendor.bannerUrl} category={vendor.category} className="h-full w-full" emojiSize={90} /></div>
    <div className="st-band"><div className="st-band-in">
      <div className="st-logo">
        <PhotoTile imageUrl={vendor.logoUrl || photo} category={vendor.category} initial={vendor.businessName?.[0]} className="h-full w-full" emojiSize={64} />
        <button type="button" onClick={() => setQrOpen(true)} title="Kitchen QR code" aria-label="Scan kitchen QR code" data-testid="kitchen-profile-qr-button" className="st-qr"><QrCode className="size-4" /></button>
      </div>
      <div className="st-info">
        <DialogTitle asChild><h2 className="st-name">{vendor.businessName}{vendor.verification === "Verified" && <BadgeCheck className="st-tick" aria-label="Verified" />}</h2></DialogTitle>
        <p className="st-meta"><span>{vendor.category}</span>{isFoodBrandVendor(vendor.category) ? <span>Chennai-wide{vendor.fixedDeliveryCharge != null ? ` · ₹${Number(vendor.fixedDeliveryCharge).toFixed(2)} Fixed Delivery` : ""}</span> : distance !== null && <span><DesignIcon name="delivery-location" className="st-ico" />{distance.toFixed(1)} km away</span>}{rating ? <span><b className="st-star" aria-hidden="true">★</b><b>{rating.average.toFixed(1)}</b><i>({rating.count})</i></span> : <span className="st-quiet">No reviews yet</span>}</p>
        <div className="st-chips">
          {vendor.verification === "Verified" && <span className="st-chip st-chip-g"><DesignIcon name="fssi-verified" className="st-ico" />FSSAI Verified</span>}
          {isFoodBrandVendor(vendor.category) && <span className="st-chip st-chip-p">Food Brands · Chennai{vendor.fixedDeliveryCharge != null ? ` (₹${vendor.fixedDeliveryCharge} Fixed Delivery)` : ""}</span>}
          {(vendor.delivery || (!isFoodBrandVendor(vendor.category) && !isFoodBrandVendor(vendor.vendorType) && vendor.pickup)) && (
            <span className="st-chip st-chip-p">
              <DesignIcon name="delivery" className="st-ico" />
              {vendor.delivery && !isFoodBrandVendor(vendor.category) && !isFoodBrandVendor(vendor.vendorType) && vendor.pickup
                ? "Delivery & pickup"
                : !isFoodBrandVendor(vendor.category) && !isFoodBrandVendor(vendor.vendorType) && vendor.pickup
                  ? "Pickup"
                  : "Delivery"}
            </span>
          )}
          <span className="st-chip">{vendor.openToday ? "Open Now" : "Closed Today"}</span>
          <span className="st-chip">{vendor.ownerRole || "Proprietor"}: {vendor.ownerName || "Verified Vendor"}</span>
        </div>
      </div>
      <div className="st-actions flex shrink-0 flex-wrap items-center gap-3">
        <ShopStatusBoard vendorId={vendor.id} openToday={vendor.openToday} deliverySlots={state.deliverySlots || []} />
        <button type="button" aria-pressed={following} onClick={() => { if (isGuest || !customerEmail) { onRequireAuth?.({ type: "follow" }); return; } void social.toggleFollow(vendor.id).then(() => { if (!following) onFollowed?.(vendor); toast.success(following ? `Unfollowed ${vendor.businessName}` : `Following ${vendor.businessName}`); }).catch((e) => toast.error(errorMessage(e, "Could not update follow"))); }} className={`st-follow ${following ? "on" : ""} h-11 rounded-full px-7 text-sm font-black transition ${following ? "border border-stone-300 bg-white text-stone-700" : "bg-[var(--s-202923,#174C3C)] text-white shadow-none"}`}>{following ? "Following" : "Follow"}</button>
      </div>
    </div></div>
    <div className="st-wrap">
      {vendor.bio && tab !== "About" && <p className="st-bio">{vendor.bio}</p>}
      {!vendor.openToday && (
        <div className="mb-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
          This shop is currently closed for same-day orders. You can still schedule orders for tomorrow or eligible future dates.
        </div>
      )}
      <div className="st-main"><div className="min-w-0">
        <SegTabs tabs={VENDOR_TABS.filter((t) => (t !== "Shorts" || shorts.length > 0) && (t !== "Weekly menu" || plansOffered(state.weeklyMenus || [], vendor.id).length > 0)) as readonly VendorTabKey[]} value={tab} onChange={setTab} className="st-tabs" />
        <div className="st-content">
          {tab === "Menu" && (products.length ? <div className="space-y-3">
            <StoreMenuFilterBar
              mealCategories={availableFilters.mealCategories}
              foodPreferences={availableFilters.foodPreferences}
              selectedMeal={activeMealFilter}
              selectedPref={activePrefFilter}
              onSelectMeal={selectMealFilter}
              onSelectPref={selectPrefFilter}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black">Today&apos;s Menu ({filteredProducts.length}{hasActiveMenuFilter ? ` of ${products.length}` : ""})</h3>
              {hasActiveMenuFilter && <button type="button" onClick={resetMenuFilters} className="text-xs font-bold text-[var(--s-a33f27,#174C3C)] hover:underline">Reset filters</button>}
            </div>
            {filteredProducts.length ? (
              <div className="sv-grid">
                {filteredProducts.map((p) => <ProductRow key={p.id} product={p} vendor={vendor} state={state} customerEmail={customerEmail} onAdd={handleAdd} onPlan={handlePlan} onToggleWishlist={handleToggleWishlist} />)}
              </div>
            ) : (
              <div className="rounded-2xl bg-stone-50 p-6 text-center space-y-2">
                <p className="text-sm font-bold text-stone-700">No items match the selected filters</p>
                <p className="text-xs text-stone-500">Try a different meal category or food preference.</p>
                <button type="button" onClick={resetMenuFilters} className="mt-1 inline-flex h-9 items-center rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 text-xs font-bold text-white">Reset filters</button>
              </div>
            )}
          </div> : <EmptyState emoji="🍽️" title="Nothing on the menu today" body="This vendor hasn&apos;t published any items right now." />)}
          {tab === "Weekly menu" && <WeeklyMenuTab vendor={vendor} state={state} tomorrow={tomorrow} onPlan={handlePlan} />}
          {tab === "New Products" && (products.length ? <div className="sv-grid">{products.slice(0, 10).map((p) => <ProductRow key={p.id} product={p} vendor={vendor} state={state} customerEmail={customerEmail} onAdd={handleAdd} onPlan={handlePlan} onToggleWishlist={handleToggleWishlist} isNew />)}</div> : <EmptyState emoji="✨" title="No new products" body="Newly added items appear here first." />)}
          {tab === "Schedule" && (products.length ? <div className="space-y-3">
            <p className="text-xs font-bold text-stone-500">Pick any item and set how often you want it — daily, weekly or on custom days.</p>
            <StoreMenuFilterBar
              mealCategories={availableFilters.mealCategories}
              foodPreferences={availableFilters.foodPreferences}
              selectedMeal={activeMealFilter}
              selectedPref={activePrefFilter}
              onSelectMeal={selectMealFilter}
              onSelectPref={selectPrefFilter}
            />
            {filteredProducts.length ? (
              <div className="sv-grid">
                {filteredProducts.map((p) => <ProductRow key={p.id} product={p} vendor={vendor} state={state} customerEmail={customerEmail} onAdd={handleAdd} onPlan={handlePlan} onToggleWishlist={handleToggleWishlist} />)}
              </div>
            ) : (
              <div className="rounded-2xl bg-stone-50 p-6 text-center space-y-2">
                <p className="text-sm font-bold text-stone-700">No items match the selected filters</p>
                <button type="button" onClick={resetMenuFilters} className="mt-1 inline-flex h-9 items-center rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-4 text-xs font-bold text-white">Reset filters</button>
              </div>
            )}
          </div> : <EmptyState emoji="🔁" title="No scheduled items" body="Items you can schedule appear here." />)}
          {tab === "Food Drops" && (drops.length ? drops.map((d) => <VendorDropRow key={d.id} drop={d} product={products.find((p) => p.id === d.productId)} vendor={vendor} onPreorder={handlePreorderDrop} />) : <EmptyState emoji="⚡" title="No discounted offers" body="Follow this vendor to see their discounted Food Drop offers here." />)}
          {tab === "About" && (
            <div className="st-about text-sm">
              <section className="st-about-bio"><h3>Bio</h3>{vendor.bio ? <p>{vendor.bio}</p> : <p className="st-quiet">No kitchen description added yet.</p>}</section>
              <div className="st-about-cols">
                <section><h3>Designated Representative</h3><dl><dt>{vendor.ownerRole || "Proprietor"} Name</dt><dd>{vendor.ownerName}</dd></dl>{vendor.verification === "Verified" && <span className="st-chip st-chip-g">Verified vendor</span>}</section>
                <section><h3>Food Safety &amp; Compliance</h3><dl><dt>Status</dt><dd>{vendor.fssaiNumber ? `FSSAI: ${vendor.fssaiNumber}` : "Licence pending"}</dd></dl>{vendor.verification === "Verified" && <span className="st-chip st-chip-g">FSSAI Verified</span>}</section>
                <section><h3>Kitchen Address &amp; Contact</h3><dl><dt>Address</dt><dd>{vendor.address}</dd>{vendor.phone && !vendor.phone.includes("@") && <><dt>Contact</dt><dd>{vendor.phone}</dd></>}</dl></section>
              </div>
              <div className="st-about-reach">
                <section><h3>Reach</h3>{vendor.latitude != null && vendor.longitude != null && profile.latitude != null && profile.longitude != null
                  ? <div className="st-map"><LazyMap customerLat={profile.latitude} customerLng={profile.longitude} vendors={[{ id: vendor.id, name: vendor.businessName, lat: vendor.latitude, lng: vendor.longitude, distanceKm: distance ?? 0, verified: vendor.verification === "Verified", emoji: "🍽️", photoUrl: vendorPhoto(state, vendor), kind: "vendor", shortCount: 0 }]} radiusKm={vendor.radiusKm || 5} onRadiusChange={() => {}} height={220} photoPins selectedId={vendor.id} onPinClick={() => {}} /></div>
                  : <p className="st-quiet">The kitchen has not shared a map location yet.</p>}</section>
                <section><h3>Service</h3><dl><dt>Service Radius</dt><dd>{vendor.radiusKm} km</dd><dt>Delivery Options</dt><dd>{[vendor.pickup && "Store pickup", vendor.delivery && "Vendor delivery"].filter(Boolean).join(", ") || "Standard service"}</dd><dt>Today</dt><dd>{vendor.openToday ? "Open Today" : "Closed Today"}</dd></dl></section>
              </div>
              {vendor.outlets && vendor.outlets.length > 0 && (
                <section className="st-about-out"><h3>POS / Physical Outlets</h3><div className="space-y-2">{vendor.outlets.map((outlet) => <div key={outlet.id} className="st-outlet"><b>{outlet.name}</b><span>{outlet.address}</span>{outlet.certificateNumber && <span>FSSAI: {outlet.certificateNumber}</span>}</div>)}</div></section>
              )}
            </div>
          )}
          {tab === "Shorts" && <div className="st-vshorts grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="vendor-shorts">{shorts.map((s, i) => <ShortThumb key={s.id} short={s} onOpen={() => { onClose(); onOpenShorts?.(shorts, i); }} />)}</div>}
          {tab === "Reviews" && (reviews.length ? reviews.slice(0, 20).map((r) => { const product = state.products.find((p) => p.id === r.productId); const verified = !/^demo\d+@sheplates\.demo$/.test(r.customerEmail); return <div key={r.id} className="rounded-2xl border border-stone-200/70 bg-white p-3.5"><div className="flex items-center justify-between gap-2"><div className="flex items-center gap-2"><Avatar name={r.customerName} size={30} /><div><div className="text-sm font-black">{r.customerName}</div><div className="text-[11px] font-bold text-stone-400">{product?.name || "Product"} · {r.createdAt}</div></div></div><Stars value={r.rating} /></div>{verified && <span className="mt-2 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-black text-emerald-700"><BadgeCheck className="size-3" />Verified Purchase</span>}<p className="mt-1.5 text-sm text-stone-600">{r.comment || "No written feedback."}</p></div>; }) : <EmptyState emoji="⭐" title="No reviews yet" body="Reviews appear after customers receive an order." />)}
        </div>
      </div>
        <aside className="st-cart" aria-label="Your cart"><h3 className="text-lg font-semibold">Your cart</h3>
          {cartLines.length ? <div className="mt-3 space-y-2 text-sm">{cartLines.map((line) => <div key={line.id} className="flex justify-between gap-3"><span className="min-w-0 truncate">{line.quantity} × {line.name}</span><b className="tabular-nums">{money(line.total)}</b></div>)}</div> : <p className="mt-2 text-sm text-[var(--s-565b50,#69756E)]">Nothing yet. Add something from the menu.</p>}
          <div className="mt-3 flex items-start gap-2 rounded-2xl bg-[var(--s-edf3fd,#EAEAEA)] p-3 text-xs font-medium text-[#285fba]"><span className="mt-0.5 shrink-0">ⓘ</span>One kitchen per order. Adding from another kitchen clears this cart.</div>
          <button type="button" disabled={!cartLines.length} onClick={handleViewCart} className="mt-3 h-12 w-full rounded-full bg-[var(--s-cc3a1e,#174C3C)] text-[15px] font-bold text-white disabled:opacity-50">View cart{cartLines.length ? ` · ${cartLines.reduce((sum, line) => sum + line.quantity, 0)} items · ${money(cartLines.reduce((sum, line) => sum + line.total, 0))}` : ""}</button></aside>
      </div>
    </div>
    {qrOpen && (
      <Dialog open onOpenChange={(v) => !v && setQrOpen(false)}>
        <DialogContent className="max-h-[92vh] w-full max-w-[calc(100%-2rem)] overflow-y-auto rounded-[28px] p-6 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-black">{vendor.businessName} QR Code</DialogTitle>
            <DialogDescription>Scan to view kitchen menu, schedule orders, and share with neighbours.</DialogDescription>
          </DialogHeader>
          <div className="mt-2" data-testid="kitchen-profile-qr-modal">
            <VendorQrCode
              vendorId={vendor.id}
              vendorName={vendor.businessName}
              vendor={vendor}
              vendorCategory={vendor.category}
              vendorAddress={vendor.address}
              vendorLogo={vendor.logoUrl || photo}
              customerView
            />
          </div>
        </DialogContent>
      </Dialog>
    )}
  </DialogContent></Dialog>;
}
