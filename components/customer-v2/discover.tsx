"use client";
// Discovery screens of the redesigned customer portal: Marketplace sections
// (category grid, promo, vendor rows), the Maps tab, the Food Drops tab and the
// Schedules tab wrapper.
import { TwoTone } from "@/components/two-tone";
import type * as React from "react";
import type { ComponentType } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isLiveSupabaseMode, loadConnectVendorsNearby, normalizeWhatsAppNumber, trackLiveVendorWhatsAppClick, type ConnectVendor, type WhatsAppClickSource } from "@/lib/supabase";
import { mergeMarketplaceAndConnectPins, tasterVendorPublicUploads, uniqueById } from "@/lib/connect-map";
import { BadgeCheck, InfoIcon as Info, List, MapPin, Search, Timer, Zap, MessageCircle, Soup, BowlFood, Fish, Carrot, Basket, Croissant, ChefHat, Drop, Cookie, Sparkles, Star } from "@/components/icons";
import { ChevronLeft, ChevronRight, Eye, Image as ImageIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { MARKET_GROUPS } from "@/lib/market-groups";
import { isCityWideBrandsVendor } from "@/lib/city-wide-brands";
import { getMapVendorOrderStatus } from "@/lib/same-day-scheduling";
import { allVendorPlanTags } from "@/lib/weekly-menu";
import { calculateBillingSummary } from "@/lib/billing";
import { claimedPercent, discountPercent, dropDisplayStatus, formatCountdown, type FoodDrop } from "@/lib/food-drops";
import { canCreateFoodDrop, isVendorSubscriptionCustomerBlocked } from "@/lib/plans";
import type { NearbyVendorsMap as NearbyVendorsMapComponent, MapVendor, MapPerson } from "@/components/nearby-vendors-map";
import type { Vendor, V3State } from "@/components/sheplates-v3";
import type { SocialApi } from "@/lib/social";
import type { FoodShort, ShortsApi } from "@/lib/food-shorts";
import type { PeopleApi } from "@/lib/people";
import { DesignIcon } from "./design-icon";
import { PeopleDistanceChips, PersonRow, usePeopleQuery } from "./people";
import { EmptyState, PhotoTile, SectionHeader, SegTabs, Stars, categoryEmoji, haversineKm, money, shortArea, useIsMobile, useTicker, vendorPhoto, vendorRating, priceOf } from "./kit";

/** True from 1024 px up, where the Maps tab shows the list and the map side by side (W21). */
function useIsWide() {
  const [wide, setWide] = useState(false);
  useEffect(() => { const query = window.matchMedia("(min-width: 1024px)"); const update = () => setWide(query.matches); update(); query.addEventListener("change", update); return () => query.removeEventListener("change", update); }, []);
  return wide;
}

type Coords = { latitude?: number; longitude?: number; address?: string };

export function vendorDistanceKm(profile: Coords, vendor: Vendor) {
  return haversineKm(profile.latitude, profile.longitude, vendor.latitude, vendor.longitude);
}

/* ---------- Marketplace sections ---------- */

const GROUP_ICON: Record<string, ComponentType<{ className?: string }>> = {
  "Ready to Cook": Soup, "Home Meals": BowlFood, "Cloud Kitchens": ChefHat, "Meat & Seafood": Fish, "Vegetables & Fruits": Carrot, "Grocery & Staples": Basket,
  "Home Bakery": Croissant, "Beverages & Dairy": Drop, Snacks: Cookie, "Premium & Artisan": Sparkles, "Food Brands": Sparkles,
};

/** Popular Categories from the design: eight picture tiles. Keys are the app's own category groups, so filtering is unchanged. */
const HOME_TILES: { key: string; label: string; image: string }[] = [
  { key: "Ready to Cook", label: "Ready to Cook", image: "cat1" },
  { key: "Home Meals", label: "Meals", image: "cat2" },
  { key: "Meat & Seafood", label: "Meat & Seafood", image: "cat3" },
  { key: "Vegetables & Fruits", label: "Vegetables & Fruits", image: "cat4" },
  { key: "Grocery & Staples", label: "Grocery & Staples", image: "cat5" },
  { key: "Home Bakery", label: "Bakery & Desserts", image: "cat6" },
  { key: "Beverages & Dairy", label: "Beverages & Dairy", image: "cat7" },
  { key: "Snacks", label: "Snacks", image: "cat8" },
];

export function CategoryTiles({ selected, onSelect }: { selected: string; onSelect: (key: string) => void }) {
  return <section data-tour="categories" aria-label="Browse categories" className="sh hm-cats">
    <div className="hm-in">
      <h2 className="hm-title">Popular Categories</h2>
      <div className="hm-cat-row">
        {HOME_TILES.map((tile) => {
          const active = selected === tile.key;
          return <button key={tile.key} type="button" aria-label={tile.key} aria-pressed={active} onClick={() => onSelect(active ? "All" : tile.key)} className={`hm-cat${active ? " on" : ""}`}>
            <img src={`/design/home/${tile.image}.webp`} alt="" loading="lazy" width={240} height={265} />
            <span>{tile.label}</span>
          </button>;
        })}
      </div>
    </div>
  </section>;
}

export function CategoryGrid({ selected, onSelect }: { selected: string; onSelect: (key: string) => void }) {
  return <section data-tour="categories" aria-label="Browse categories" className="sh k-chips">
    {MARKET_GROUPS.map((group) => {
      const active = selected === group.key;
      const Icon = GROUP_ICON[group.key] ?? Sparkles;
      return <button key={group.key} type="button" aria-label={group.key} aria-pressed={active} onClick={() => onSelect(active ? "All" : group.key)} className={`chip${active ? " on" : ""}`}><Icon className="size-5" />{group.key}</button>;
    })}
  </section>;
}

const MENU_KINDS = ["Home food", "Caterer", "Cloud kitchen", "Ready to cook", "Bakery", "Snacks"];
const compactCount = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n);

export function VendorMiniCard({ state, vendor, profile, onOpen }: { state: V3State; vendor: Vendor; profile: Coords; onOpen: (id: string) => void }) {
  const rating = vendorRating(state, vendor.id); const distance = vendorDistanceKm(profile, vendor);
  const planTags = vendor.category === "Home food" ? allVendorPlanTags(state.weeklyMenus || [], vendor.id) : { cuisineTags: [], healthTags: [] };
  const previewBadges = [...planTags.cuisineTags.slice(0, 2), ...planTags.healthTags.slice(0, 1)];
  const area = shortArea(vendor.address);
  return <article className="sh hm-nb snap-start" onClick={() => onOpen(vendor.id)}>
    <div className="hm-nb-img">
      <PhotoTile imageUrl={vendorPhoto(state, vendor)} category={vendor.category} initial={vendor.businessName?.[0]} className="hm-nb-photo" emojiSize={42} />
      <span className="hm-nb-rate"><b aria-hidden="true">★</b>{rating ? rating.average.toFixed(1) : "New"}{rating ? <i>({compactCount(rating.count)})</i> : null}</span>
    </div>
    <div className="hm-nb-body">
      <h3>{vendor.businessName}</h3>
      <div className="hm-nb-meta">{isCityWideBrandsVendor(vendor.category) ? <span><MapPin className="size-3.5" />{vendor.fixedDeliveryCharge != null ? `Chennai · ₹${vendor.fixedDeliveryCharge} delivery` : "Chennai-wide"}</span> : (distance !== null && <span><DesignIcon name="clock" className="hm-ico" />{distance.toFixed(1)} km</span>)}</div>
      {vendor.bio && <p className="hm-nb-tag">{vendor.bio}</p>}
      {area && <p className="hm-nb-loc"><MapPin className="size-3.5" />{area}</p>}
      {previewBadges.length > 0 && <div className="hm-nb-chips">{previewBadges.map((tag) => <span key={tag}>{tag}</span>)}</div>}
      <button type="button" aria-label={`Open ${vendor.businessName}`} onClick={(event) => { event.stopPropagation(); onOpen(vendor.id); }} className="hm-nb-btn">{MENU_KINDS.includes(vendor.category) ? "View Menu" : "View Store"}</button>
    </div>
  </article>;
}

export function VendorRow({ title, alignActions, vendors, state, profile, onOpen, onSeeAll }: { title: string; alignActions?: boolean; vendors: Vendor[]; state: V3State; profile: Coords; onOpen: (id: string) => void; onSeeAll?: () => void }) {
  if (!vendors.length) return null;
  return <section className="sh hm-row"><div className="hm-in">
    <div className="hm-title-row"><h2 className="hm-title">{title}</h2>{onSeeAll && <button type="button" className="hm-see" onClick={onSeeAll}>See all</button>}</div>
    <div className="hm-nb-row hide-scrollbar" data-align-actions={alignActions}>{vendors.map((vendor) => <VendorMiniCard key={vendor.id} state={state} vendor={vendor} profile={profile} onOpen={onOpen} />)}</div>
  </div></section>;
}

/* ---------- Vendor list card (Maps tab) ---------- */

export function VendorCard({ state, vendor, profile, onOpen, compact = false, connectVendor, onContact, contactPending = false, contactSource = "map" }: { state: V3State; vendor: Vendor; profile: Coords; onOpen: (id: string) => void; compact?: boolean; connectVendor?: ConnectVendor; onContact?: (vendor: ConnectVendor, source: WhatsAppClickSource) => void; contactPending?: boolean; contactSource?: WhatsAppClickSource }) {
  const rating = vendorRating(state, vendor.id); const distance = vendorDistanceKm(profile, vendor);
  const from = startingPrice(state, vendor.id);
  const isTasterOrConnect = !vendor.plan || vendor.plan === "Taster" || vendor.vendorKind === "p0_connect";
  const connectNumber = connectVendor?.whatsapp_number ? normalizeWhatsAppNumber(connectVendor.whatsapp_number) : null;
  const nowMs = useTicker(30_000);
  const orderStatus = getMapVendorOrderStatus(vendor, state.deliverySlots || [], new Date(nowMs));
  const orderStatusClass = orderStatus.tone === "green"
    ? "text-emerald-700"
    : orderStatus.tone === "amber"
      ? "text-amber-700"
      : "text-rose-700";
  const isFoodBrand = isCityWideBrandsVendor(vendor.category) || isCityWideBrandsVendor(vendor.vendorType);
  const kind = !isFoodBrand && vendor.delivery && vendor.pickup ? "Delivery & pickup" : !isFoodBrand && vendor.pickup ? "Pickup only" : "Delivery only";
  return <div className={`mp-item${compact ? " compact" : ""}`}>
    <PhotoTile imageUrl={vendorPhoto(state, vendor)} category={vendor.category} initial={vendor.businessName?.[0]} className="mp-ph" emojiSize={34} />
    <div className="mp-main">
      <h3>{vendor.businessName}{vendor.verification === "Verified" && <BadgeCheck className="size-4 shrink-0" aria-label="Verified" />}</h3>
      <p>{isFoodBrand ? <span><MapPin className="size-3.5" />{vendor.fixedDeliveryCharge != null ? `Chennai · ₹${vendor.fixedDeliveryCharge} delivery` : "Chennai-wide"}</span> : (distance !== null && <span><DesignIcon name="clock" className="hm-ico" />{distance < 1 ? `${Math.round(distance * 1000)} m` : `${distance.toFixed(1)} km`}</span>)}{from !== null && <span>₹ {Math.round(from)} onwards</span>}{rating ? <span><b aria-hidden="true">★</b>{rating.average.toFixed(1)}<i>({rating.count})</i></span> : <span>New on Sheplates</span>}</p>
      <p><span className={vendor.openToday ? "mp-open" : "mp-closed"}>{vendor.openToday ? "Open Now" : "Closed"}</span><span>{vendor.category} · {kind}</span></p>
      <p className="mp-area"><MapPin className="size-3.5" />{shortArea(vendor.address)}</p>
      <p data-testid="map-vendor-order-status" className={`mt-0.5 text-[11px] font-medium italic leading-tight ${orderStatusClass}`}>
        {orderStatus.label}
      </p>
      <div className="mp-act">
        {connectVendor && connectNumber && onContact && (isTasterOrConnect ? <button type="button" disabled={contactPending} onClick={() => onContact(connectVendor, contactSource)} className="mp-wa"><MessageCircle className="size-3.5" />{contactPending ? "Opening…" : "WhatsApp"}</button> : null)}
        <button type="button" aria-label={`Open ${vendor.businessName}`} onClick={() => onOpen(vendor.id)}>{MENU_KINDS.includes(vendor.category) ? "View Menu" : "View Store"}</button>
      </div>
    </div>
  </div>;
}

function ConnectVendorCard({ vendor, selected, onSelect }: { vendor: ConnectVendor; selected: boolean; onSelect: () => void }) {
  return <button type="button" onClick={onSelect} aria-pressed={selected} className={`flex w-full items-center gap-3 rounded-[22px] border bg-white p-3 text-left shadow-sm transition sm:p-4 ${selected ? "border-[var(--s-202923,#174C3C)] ring-2 ring-[var(--s-ebd596,#E8EDE8)]" : "border-stone-200/70 hover:border-[var(--s-ebd596,#E8EDE8)]"}`}>
    <PhotoTile imageUrl={vendor.logo_url} category={vendor.category} initial={vendor.vendor_name?.[0]} className="size-[72px] shrink-0 rounded-2xl" emojiSize={30} />
    <span className="min-w-0 flex-1">
      <span className="block truncate font-black">{vendor.vendor_name}</span>
      <span className="mt-0.5 block truncate text-xs font-bold text-stone-500">{vendor.category} · {vendor.distance_km.toFixed(1)} km</span>
      <span className="mt-1 block truncate text-xs text-stone-500">{vendor.locality || vendor.address || "Address unavailable"}</span>
    </span>
  </button>;
}

function ConnectVendorDetails({ vendor, onContact, contactPending, source }: {
  vendor: ConnectVendor;
  onContact: (vendor: ConnectVendor, source: WhatsAppClickSource) => void;
  contactPending: boolean;
  source: WhatsAppClickSource;
}) {
  const [uploadsOpen, setUploadsOpen] = useState(false);
  const [previewUploadKey, setPreviewUploadKey] = useState<string | null>(null);
  const publicUploads = useMemo(() => tasterVendorPublicUploads(vendor), [vendor]);
  const activePreviewIndex = previewUploadKey
    ? publicUploads.findIndex((item) => item.key === previewUploadKey)
    : -1;
  const activePreview = activePreviewIndex >= 0 ? publicUploads[activePreviewIndex] : null;
  const whatsappNumber = vendor.whatsapp_number
    ? normalizeWhatsAppNumber(vendor.whatsapp_number)
    : null;
  const durationHours = vendor.operating_hours?.duration_hours;
  const isTasterOrConnect = !vendor.vendor_kind || vendor.vendor_kind === "p0_connect" || vendor.vendor_kind === "taster";
  const whatsappUrl = isTasterOrConnect && whatsappNumber
    ? `https://wa.me/${whatsappNumber.slice(1)}?text=${encodeURIComponent(`Hi ${vendor.vendor_name}, I found your business on Sheplates and would like to enquire.`)}`
    : null;
  return <section data-testid="connect-vendor-details" aria-label={`${vendor.vendor_name} details`} className="rounded-3xl bg-white p-4 ring-2 ring-[var(--s-cc3a1e,#174C3C)] sm:p-5">
    <div className="flex items-start gap-3">
      <PhotoTile imageUrl={vendor.logo_url} category={vendor.category} initial={vendor.vendor_name?.[0]} className="size-16 shrink-0 rounded-2xl" emojiSize={28} />
      <div className="min-w-0 flex-1">
        <h2 className="font-black">{vendor.vendor_name}</h2>
        <p className="mt-0.5 text-xs font-bold text-stone-500">{vendor.category} · {vendor.distance_km.toFixed(1)} km away</p>
        <p className="mt-1 text-xs text-stone-500">{vendor.address || vendor.locality || "Address unavailable"}</p>
      </div>
    </div>
    <div className="mt-3 flex flex-wrap gap-2"><span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--s-eaf5ec,#EAEAEA)] px-3 py-1 text-xs font-semibold text-[var(--s-21683b,#174C3C)]"><BadgeCheck className="size-4" />Verified by Sheplates</span>{typeof durationHours === "number" && Number.isFinite(durationHours) && <span className="rounded-full bg-[var(--s-f3ebda,#EAEAEA)] px-3 py-1 text-xs font-semibold">Open about {durationHours} hours a day</span>}</div>
    {vendor.description && <p className="mt-3 text-sm leading-6 text-stone-600">{vendor.description}</p>}
    {typeof durationHours === "number" && Number.isFinite(durationHours) && <p className="mt-2 text-xs text-stone-500">Operating duration: {durationHours} hours (schedule not specified)</p>}
    <button
      type="button"
      data-testid="taster-view-uploads-button"
      onClick={() => {
        setPreviewUploadKey(null);
        setUploadsOpen(true);
      }}
      className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-[var(--s-202923,#174C3C)] bg-[var(--s-f9f4ea,#EAEAEA)] px-4 py-2.5 text-sm font-bold text-[var(--s-1e1f1a,#202923)] transition hover:bg-[var(--s-f3ebda,#EAEAEA)]"
    >
      <ImageIcon className="size-4" />
      View Uploads{publicUploads.length > 0 ? ` (${publicUploads.length})` : ""}
    </button>
    {whatsappUrl && <button type="button" disabled={contactPending} onClick={() => onContact(vendor, source)} className="mt-2.5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--s-25d366,#2F8F5B)] px-4 py-2.5 text-[15px] font-bold text-[var(--s-1e1f1a,#202923)] transition hover:bg-[var(--s-1fb957,#2F8F5B)] disabled:cursor-wait disabled:opacity-70"><MessageCircle className="size-5" />{contactPending ? "Opening WhatsApp…" : "Contact on WhatsApp"}</button>}
    <p className="mt-3 rounded-2xl bg-[var(--s-edf3fd,#EAEAEA)] p-3 text-xs font-medium text-[#285fba]">This kitchen takes orders directly on WhatsApp. These orders are arranged with the kitchen and are not paid through Sheplates.</p>

    <Dialog open={uploadsOpen} onOpenChange={(open) => { setUploadsOpen(open); if (!open) setPreviewUploadKey(null); }}>
      <DialogContent data-testid="taster-view-uploads-modal" className="max-h-[90vh] max-w-2xl overflow-hidden rounded-3xl p-0">
        <DialogHeader className="border-b border-stone-200 px-5 py-4 pr-12">
          <DialogTitle className="text-lg font-black text-[#1E1F1A]">{vendor.vendor_name} — Public Uploads</DialogTitle>
          <DialogDescription className="text-xs text-stone-500">
            Public storefront and product images uploaded by this Taster vendor.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[72vh] overflow-y-auto p-5">
          {publicUploads.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-stone-50 p-6 text-center text-sm text-stone-500">
              No public images uploaded by this Taster vendor yet.
            </div>
          ) : activePreview ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewUploadKey(null)}
                  className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-bold text-stone-700 hover:bg-stone-50"
                >
                  <ChevronLeft className="size-3.5" />
                  All images
                </button>
                <span className="text-sm font-black text-[#A33F27]">{activePreview.heading}</span>
                {publicUploads.length > 1 ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      aria-label="Previous image"
                      onClick={() => {
                        const prevIdx = (activePreviewIndex - 1 + publicUploads.length) % publicUploads.length;
                        setPreviewUploadKey(publicUploads[prevIdx].key);
                      }}
                      className="rounded-lg border border-stone-200 bg-white p-1.5 text-stone-700 hover:bg-stone-50"
                    >
                      <ChevronLeft className="size-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Next image"
                      onClick={() => {
                        const nextIdx = (activePreviewIndex + 1) % publicUploads.length;
                        setPreviewUploadKey(publicUploads[nextIdx].key);
                      }}
                      className="rounded-lg border border-stone-200 bg-white p-1.5 text-stone-700 hover:bg-stone-50"
                    >
                      <ChevronRight className="size-4" />
                    </button>
                  </div>
                ) : <span />}
              </div>
              <div className="overflow-hidden rounded-2xl border border-stone-200 bg-stone-50">
                <img
                  src={activePreview.url}
                  alt={`${vendor.vendor_name} ${activePreview.heading}`}
                  className="max-h-[52vh] w-full object-contain"
                />
              </div>
              {publicUploads.length > 1 && (
                <div className="flex flex-wrap gap-2">
                  {publicUploads.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setPreviewUploadKey(item.key)}
                      className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-bold transition ${
                        item.key === activePreview.key
                          ? "border-[#A33F27] bg-[#FCF1C8] text-[#A33F27]"
                          : "border-stone-200 bg-white text-stone-600 hover:border-stone-300"
                      }`}
                    >
                      <img src={item.url} alt="" className="size-7 rounded-md object-cover" />
                      <span>{item.heading}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {publicUploads.map((item) => (
                <div key={item.key} className="overflow-hidden rounded-2xl border border-stone-200 bg-[#F9F4EA]">
                  <div className="flex items-center justify-between border-b border-stone-200/70 px-3.5 py-2.5">
                    <h3 className="text-xs font-black uppercase tracking-wider text-[#1E1F1A]">{item.heading}</h3>
                    <button
                      type="button"
                      onClick={() => setPreviewUploadKey(item.key)}
                      className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-[#A33F27] ring-1 ring-stone-200 hover:bg-[#FCF1C8]"
                    >
                      <Eye className="size-3.5" />
                      Preview
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewUploadKey(item.key)}
                    aria-label={`Preview ${item.heading}`}
                    className="block w-full bg-white text-left"
                  >
                    <img
                      src={item.url}
                      alt={`${vendor.vendor_name} ${item.heading}`}
                      className="h-44 w-full object-cover transition hover:opacity-95"
                    />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

/* ---------- Maps tab ---------- */

type MapTab = "Nearby" | "Following" | "Price" | "People" | "Trending" | "Shorts";
// The design's buttons come first; Trending and Shorts follow the quick filters.
const MAP_TABS = ["Nearby", "Following", "Price", "People"] as const;
const MORE_MAP_TABS = ["Trending", "Shorts"] as const;

/** The cheapest thing a vendor sells, for the map list and the Price order. */
const startingPrice = (state: V3State, vendorId: string) => {
  const prices = state.products.filter((product) => product.vendorId === vendorId).map((product) => priceOf(product, state));
  return prices.length ? Math.min(...prices) : null;
};
const PEOPLE_FILTERS = ["Everyone", "Following", "With status"] as const;
type PeopleFilter = (typeof PEOPLE_FILTERS)[number];

export function LazyMap(props: React.ComponentProps<typeof NearbyVendorsMapComponent>) {
  const [Component, setComponent] = useState<typeof NearbyVendorsMapComponent | null>(null);
  useEffect(() => { let alive = true; import("@/components/nearby-vendors-map").then((mod) => { if (alive) setComponent(() => mod.NearbyVendorsMap); }); return () => { alive = false; }; }, []);
  if (!Component) return <div className="grid h-[330px] place-items-center md:h-[460px] rounded-[26px] border border-stone-200/70 bg-stone-50 text-sm text-stone-400">Loading map…</div>;
  return <Component {...props} />;
}

export function MapsTab({ state, profile, social, shorts, people, peopleRadius, onPeopleRadius, onOpenShorts, locationConfirmed, onOpenVendor, onConfirmLocation, initialTab }: {
  initialTab?: "People";
  shorts: ShortsApi; people: PeopleApi; peopleRadius: number; onPeopleRadius: (km: number) => void; onOpenShorts: (list: FoodShort[], index: number) => void;
  state: V3State; profile: Coords; social: SocialApi; locationConfirmed: boolean;
  onOpenVendor: (id: string) => void; onConfirmLocation: () => void;
}) {
  const [tab, setTab] = useState<MapTab>(initialTab ?? "Nearby");
  const [view, setView] = useState<"map" | "list">("map");
  const [vendorRadius, setVendorRadius] = useState(10);
  const [radiusLoaded, setRadiusLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [peopleFilter, setPeopleFilter] = useState<PeopleFilter>("Everyone");
  const [quick, setQuick] = useState<string[]>([]);
  const toggleQuick = (name: string) => setQuick((cur) => cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]);
  const [pendingWhatsAppVendorId, setPendingWhatsAppVendorId] = useState<string | null>(null);
  const whatsappClickLocks = useRef(new Set<string>());
  const mobile = useIsMobile();
  const wide = useIsWide();
  const onPeople = tab === "People";
  const [connectLoad, setConnectLoad] = useState<
    | { locationKey: string; status: "loading" }
    | { locationKey: string; status: "loaded"; vendors: ConnectVendor[] }
    | { locationKey: string; status: "error"; error: string }
    | null
  >(null);
  // Direct-contact (WhatsApp) vendors come from the live database; demo mode has none and should not show an error for that.
  const locationKey = isLiveSupabaseMode() && locationConfirmed &&
    Number.isFinite(profile.latitude) &&
    Number.isFinite(profile.longitude)
    ? `${profile.latitude}:${profile.longitude}`
    : null;
  const currentConnectLoad = connectLoad?.locationKey === locationKey ? connectLoad : null;
  const connectVendors = currentConnectLoad?.status === "loaded" ? currentConnectLoad.vendors : [];
  const connectLoading = Boolean(locationKey && (!currentConnectLoad || currentConnectLoad.status === "loading"));
  const connectError = currentConnectLoad?.status === "error" ? currentConnectLoad.error : null;
  useEffect(() => {
    if (!locationKey) return;
    const requestLocationKey = locationKey;

    let cancelled = false;

    async function loadConnectVendors() {
      setConnectLoad({ locationKey: requestLocationKey, status: "loading" });

      try {
        const vendors = await loadConnectVendorsNearby(
          profile.latitude!,
          profile.longitude!
        );

        if (!cancelled) {
          setConnectLoad({ locationKey: requestLocationKey, status: "loaded", vendors });
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Unable to load Taster vendors:", error);
          setConnectLoad({
            locationKey: requestLocationKey,
            status: "error",
            error: "Taster vendors are temporarily unavailable.",
          });
        }
      }
    }

    void loadConnectVendors();

    return () => {
      cancelled = true;
    };
  }, [locationKey, profile.latitude, profile.longitude]);
  // Restore the saved vendor radius when the Maps tab mounts.
  useEffect(() => {
    try {
      const savedRadius = localStorage.getItem("sheplates-map-vendor-radius-km");

      if (savedRadius !== null) {
        const parsedRadius = Number(savedRadius);

        if (Number.isFinite(parsedRadius) && parsedRadius > 0) {
          queueMicrotask(() => setVendorRadius(parsedRadius));
        }
      }
    } catch (error) {
      console.error("Could not restore map radius:", error);
    } finally {
      setRadiusLoaded(true);
    }
  }, []);

  // Save only after restoring the saved value, so the default doesn't overwrite it.
  useEffect(() => {
    if (!radiusLoaded) return;

    try {
      localStorage.setItem("sheplates-map-vendor-radius-km", String(vendorRadius));
    } catch (error) {
      console.error("Could not save map radius:", error);
    }
  }, [vendorRadius, radiusLoaded]);

  const radius = onPeople ? peopleRadius : vendorRadius;
  const setRadius = onPeople ? onPeopleRadius : setVendorRadius;

  // Shorts the customer may see inside the map radius, grouped by vendor (the data layer already applies each vendor's own reach)
  const shortsByVendor = useMemo(() => {
    const map = new Map<string, FoodShort[]>();
    for (const s of shorts.nearby(vendorRadius)) map.set(s.vendorId, [...(map.get(s.vendorId) || []), s]);
    return map;
  }, [shorts, vendorRadius]);

  const rows = useMemo(() => {
    const activity = (vendorId: string) => {
      return (shortsByVendor.get(vendorId)?.length || 0) * 2 + state.foodDrops.filter((d) => d.vendorId === vendorId && dropDisplayStatus(d) === "live").length * 3 + state.orders.filter((o) => o.vendorId === vendorId).length * 0.2;
    };
    let vendors = state.vendors.filter((v) => {
      if (!Number.isFinite(v.latitude) || !Number.isFinite(v.longitude)) return false;
      if (v.marketplaceVisible === false || v.operational !== "Active") return false;
      const blocked = isVendorSubscriptionCustomerBlocked({
        vendorKind: v.vendorKind,
        periodEnd: v.periodEnd || v.subscriptionExpiresAt,
        gracePeriodEnd: v.gracePeriodEnd,
        subscriptionStatus: v.subscriptionStatus,
        operationalStatus: v.operational,
        verificationStatus: v.verification,
        onboardingStatus: v.onboardingStatus,
        billingStatus: v.billingStatus,
        subscriptionDateVerificationStatus: v.subscriptionDateVerificationStatus,
      });
      return !blocked.blocked;
    });
    const q = query.trim().toLowerCase(); if (q) vendors = vendors.filter((v) => `${v.businessName} ${v.category}`.toLowerCase().includes(q));
    if (tab === "Following") vendors = vendors.filter((v) => social.followed.includes(v.id));
    if (tab === "Shorts") vendors = vendors.filter((v) => shortsByVendor.has(v.id));
    if (onPeople) vendors = [];
    const withDistance = vendors.map((vendor) => ({ vendor, distance: vendorDistanceKm(profile, vendor) ?? 0 }));
    const inRange = withDistance.filter((r) => tab === "Following" || r.distance <= vendorRadius || isCityWideBrandsVendor(r.vendor.category) || isCityWideBrandsVendor(r.vendor.vendorType));
    const quickFiltered = inRange.filter((r) => {
      if (quick.includes("Open Now") && !r.vendor.openToday) return false;
      if (quick.includes("Grocery") && MENU_KINDS.includes(r.vendor.category)) return false; // stores, not kitchens
      if (quick.includes("Food") && !MENU_KINDS.includes(r.vendor.category)) return false;
      return true;
    });
    const ordered = quick.includes("Top Rated")
      ? quickFiltered.sort((a, b) => (vendorRating(state, b.vendor.id)?.average ?? 0) - (vendorRating(state, a.vendor.id)?.average ?? 0) || a.distance - b.distance)
      : tab === "Price"
        ? quickFiltered.sort((a, b) => (startingPrice(state, a.vendor.id) ?? Infinity) - (startingPrice(state, b.vendor.id) ?? Infinity) || a.distance - b.distance)
        : tab === "Trending"
          ? quickFiltered.sort((a, b) => activity(b.vendor.id) - activity(a.vendor.id))
          : quickFiltered.sort((a, b) => a.distance - b.distance);
    return uniqueById(ordered, (row) => row.vendor.id);
  }, [state, state.vendors, state.foodDrops, state.orders, social.followed, tab, query, quick, vendorRadius, onPeople, profile, shortsByVendor]);

  // People who chose to be on the map, inside the radius (the database already limits what it returns)
  const peopleQuery = usePeopleQuery(() => people.nearby(peopleRadius, query), [peopleRadius, query, people.mode, people.hasPin, locationConfirmed], onPeople && locationConfirmed && people.hasPin);
  const nearbyPeople = useMemo(() => peopleQuery.rows
    .map((p) => ({ ...p, following: people.followingIds.has(p.id), requested: people.requestedIds.has(p.id) }))
    .filter((p) => peopleFilter === "Everyone" || (peopleFilter === "Following" ? p.following : Boolean(p.hasStatus))), [peopleQuery.rows, people.followingIds, people.requestedIds, peopleFilter]);
  const selectedPerson = nearbyPeople.find((p) => p.id === selectedId) || nearbyPeople[0];

  const existingMapVendors: MapVendor[] = rows.map(({ vendor, distance }) => ({
    id: vendor.id,
    name: vendor.businessName,
    lat: vendor.latitude!,
    lng: vendor.longitude!,
    distanceKm: distance,
    verified: vendor.verification === "Verified",
    emoji: categoryEmoji(vendor.category),
    photoUrl: vendorPhoto(state, vendor),
    kind: "vendor",
    shortCount: shortsByVendor.get(vendor.id)?.length || 0,
  }));

  const connectRows = uniqueById(connectVendors.filter((vendor) => {
    if (tab !== "Nearby" ||
      !Number.isFinite(vendor.latitude) ||
      !Number.isFinite(vendor.longitude) ||
      vendor.latitude < -90 ||
      vendor.latitude > 90 ||
      vendor.longitude < -180 ||
      vendor.longitude > 180 ||
      !Number.isFinite(vendor.distance_km) ||
      vendor.distance_km < 0 ||
      !Number.isFinite(vendor.service_radius_km) ||
      vendor.service_radius_km < 0 ||
      vendor.distance_km > vendor.service_radius_km ||
      vendor.distance_km > vendorRadius ||
      !vendor.vendor_id.trim()) return false;
    const q = query.trim().toLowerCase();
    return !q || `${vendor.vendor_name} ${vendor.category} ${vendor.locality} ${vendor.address || ""}`.toLowerCase().includes(q);
  }), (vendor) => vendor.vendor_id);
  const connectMapVendors: MapVendor[] = connectRows.map((vendor) => ({
      id: vendor.vendor_id,
      name: vendor.vendor_name,
      lat: vendor.latitude,
      lng: vendor.longitude,
      distanceKm: vendor.distance_km,
      verified: true,
      emoji: categoryEmoji(vendor.category),
      photoUrl: vendor.logo_url || undefined,
      kind: "vendor",
    }));

  // Marketplace data remains authoritative for overlapping pins and product
  // cards; Connect contributes an action only when its eligible RPC row exists.
  const mapVendors: MapVendor[] =
    tab === "People"
      ? []
      : mergeMarketplaceAndConnectPins(existingMapVendors, connectMapVendors);
  const selectedMapVendor = mapVendors.find((vendor) => vendor.id === selectedId) || mapVendors[0];
  const selectedMarketplaceVendor = selectedMapVendor && rows.find((row) => row.vendor.id === selectedMapVendor.id);
  const selectedConnectVendor = selectedMapVendor && connectRows.find((vendor) => vendor.vendor_id === selectedMapVendor.id);
  async function contactConnectVendor(vendor: ConnectVendor, source: WhatsAppClickSource) {
    if (whatsappClickLocks.current.has(vendor.vendor_id)) return;
    const normalizedNumber = vendor.whatsapp_number
      ? normalizeWhatsAppNumber(vendor.whatsapp_number)
      : null;
    if (!normalizedNumber) {
      toast.error("This vendor does not have a valid WhatsApp number.");
      return;
    }
    const message = `Hi ${vendor.vendor_name}, I found your business on Sheplates and would like to enquire.`;
    const whatsappUrl = `https://wa.me/${normalizedNumber.slice(1)}?text=${encodeURIComponent(message)}`;
    const destination = window.open("about:blank", "_blank");
    if (!destination) {
      toast.error("Allow pop-ups to open WhatsApp for this vendor.");
      return;
    }

    destination.opener = null;
    whatsappClickLocks.current.add(vendor.vendor_id);
    setPendingWhatsAppVendorId(vendor.vendor_id);
    try {
      await trackLiveVendorWhatsAppClick(vendor.vendor_id, source);
    } catch (error) {
      console.error("Unable to record WhatsApp contact click:", error);
      toast.error("WhatsApp will open, but this contact click could not be recorded.");
    } finally {
      if (!destination.closed) {
        destination.location.replace(whatsappUrl);
      } else {
        window.location.assign(whatsappUrl);
      }
      whatsappClickLocks.current.delete(vendor.vendor_id);
      setPendingWhatsAppVendorId((current) => current === vendor.vendor_id ? null : current);
    }
  }
  const mapPeople: MapPerson[] | undefined = onPeople ? nearbyPeople.flatMap((p) => (p.pin ? [{ id: p.id, handle: p.handle, lat: p.pin.lat, lng: p.pin.lng, distanceKm: p.distanceKm ?? 0, following: p.following, hasStatus: p.hasStatus }] : [])) : undefined;

  if (!locationConfirmed) return <EmptyState emoji="📍" title="Confirm your location to see the map" body="We match vendors to your exact delivery pin, so the map only appears once it's set." action={<button type="button" onClick={onConfirmLocation} className="rounded-full bg-[var(--s-cc3a1e,#174C3C)] px-5 py-2 text-sm font-black text-white">Set my location</button>} />;

  return <div className={wide ? "k-maps space-y-4" : "space-y-4"}>
    <div className="mp-top"><div className="mp-top-in">
    <div className="mp-search"><Search className="size-4 text-stone-400" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={onPeople ? "Search people on the map by handle" : "Search vendors on the map"} aria-label={onPeople ? "Search people on the map" : "Search vendors on the map"} className="min-w-0 flex-1 bg-transparent text-sm outline-none" /></div>
    <div className="mp-chips"><SegTabs tabs={MAP_TABS} value={tab} onChange={(next) => { setTab(next); setSelectedId(""); }} />{!onPeople && <div role="group" aria-label="Quick filters" className="mp-quick">{["Top Rated", "Open Now", "Grocery", "Food"].map((name) => <button key={name} type="button" aria-pressed={quick.includes(name)} className={quick.includes(name) ? "on" : ""} onClick={() => toggleQuick(name)}>{name}</button>)}</div>}<SegTabs tabs={MORE_MAP_TABS} value={tab as (typeof MORE_MAP_TABS)[number]} onChange={(next) => { setTab(next); setSelectedId(""); }} /></div>
    </div></div>
    {onPeople && <div className="space-y-2">
      <PeopleDistanceChips value={peopleRadius} onChange={onPeopleRadius} />
      <div role="tablist" aria-label="Who to show" className="flex gap-2 overflow-x-auto pb-1 hide-scrollbar">{PEOPLE_FILTERS.map((f) => <button key={f} role="tab" type="button" aria-selected={f === peopleFilter} onClick={() => setPeopleFilter(f)} className={`shrink-0 rounded-full border px-3.5 py-2 text-[13px] font-bold transition ${f === peopleFilter ? "border-stone-900 bg-stone-900 text-white" : "border-stone-200 bg-white text-stone-600 hover:border-stone-400"}`}>{f}</button>)}</div>
    </div>}
    {(view === "map" || wide) && <div className="k-maps-map overflow-hidden rounded-[28px]">
      <LazyMap customerLat={profile.latitude!} customerLng={profile.longitude!} vendors={mapVendors} radiusKm={radius} onRadiusChange={setRadius} height={mobile ? 330 : 460} photoPins selectedId={selectedMapVendor?.id} onPinClick={setSelectedId}
        people={mapPeople} selectedPersonId={selectedPerson?.id} onPersonClick={setSelectedId} />
    </div>}
    {(view === "list" || wide) && (onPeople ? <div className="space-y-2" data-testid="people-list">{nearbyPeople.map((p) => <PersonRow key={p.id} person={p} selected={p.id === selectedPerson?.id} onSelect={() => setSelectedId(p.id)} onFollow={people.follow} onUnfollow={people.unfollow} />)}</div>
      : <div className="space-y-3">{rows.map((r) => {
        const connectVendor = connectRows.find((item) => item.vendor_id === r.vendor.id);
        return <VendorCard key={r.vendor.id} state={state} vendor={r.vendor} profile={profile} onOpen={onOpenVendor} connectVendor={connectVendor} onContact={contactConnectVendor} contactPending={pendingWhatsAppVendorId === r.vendor.id} contactSource="search" />;
      })}{connectRows.filter((vendor) => !rows.some((row) => row.vendor.id === vendor.vendor_id)).map((vendor) => <ConnectVendorCard key={vendor.vendor_id} vendor={vendor} selected={vendor.vendor_id === selectedId} onSelect={() => setSelectedId(vendor.vendor_id)} />)}</div>)}
    {!onPeople && view === "list" && selectedConnectVendor && <ConnectVendorDetails vendor={selectedConnectVendor} onContact={contactConnectVendor} contactPending={pendingWhatsAppVendorId === selectedConnectVendor.vendor_id} source="search" />}
    {!onPeople && connectLoading && <p role="status" className="text-sm font-bold text-stone-500">Loading nearby Taster vendors…</p>}
    {!onPeople && connectError && <p role="alert" className="text-sm font-bold text-red-600">{connectError}</p>}
    {onPeople ? (view === "map" && (selectedPerson ? <PersonRow person={selectedPerson} onFollow={people.follow} onUnfollow={people.unfollow} />
      : peopleQuery.error ? <p role="alert" className="text-sm font-bold text-red-600">{peopleQuery.error}</p>
        : !peopleQuery.loading && <EmptyState emoji="🧭" title={peopleFilter === "Following" ? "Nobody you follow is on the map here" : `Nobody on the map within ${peopleRadius} km`} body="People appear here only when they choose to be on the map. Try a wider distance, or search a handle from Stories." />))
      : view === "map" && (selectedMarketplaceVendor ? <div className="space-y-2">{!wide && <VendorCard state={state} vendor={selectedMarketplaceVendor.vendor} profile={profile} onOpen={onOpenVendor} connectVendor={selectedConnectVendor} onContact={contactConnectVendor} contactPending={pendingWhatsAppVendorId === selectedMarketplaceVendor.vendor.id} contactSource={query.trim() ? "search" : "map"} />}{(() => { const list = shortsByVendor.get(selectedMarketplaceVendor.vendor.id) || []; return list.length ? <button type="button" onClick={() => onOpenShorts(list, 0)} data-testid="watch-shorts" className="flex w-full items-center justify-center gap-2 rounded-2xl border border-[var(--s-ebd596,#E8EDE8)] bg-[var(--s-fcf1c8,#EAEAEA)] px-4 py-3 text-sm font-black text-[var(--s-a33f27,#174C3C)] transition hover:bg-[var(--s-fcf1c8,#EAEAEA)]">▶ Watch {list.length} Food Short{list.length === 1 ? "" : "s"} from {selectedMarketplaceVendor.vendor.businessName}</button> : null; })()}</div> : selectedConnectVendor ? <ConnectVendorDetails vendor={selectedConnectVendor} onContact={contactConnectVendor} contactPending={pendingWhatsAppVendorId === selectedConnectVendor.vendor_id} source={query.trim() ? "search" : "map"} /> : connectLoading ? null : connectError ? null : <EmptyState emoji={tab === "Following" ? "💛" : tab === "Shorts" ? "🎬" : "🗺️"} title={tab === "Following" ? "You're not following any vendors yet" : tab === "Shorts" ? "No Food Shorts in this range" : "No vendors in this range"} body={tab === "Following" ? "Open a vendor and tap Follow — they'll show up here and in your Following feed." : tab === "Shorts" ? "Vendors with a Food Short that reaches you appear here. Try widening the radius with the + button." : "Try widening the radius with the + button."} />)}
    {onPeople && <p className="px-1 text-[11px] font-bold text-stone-400">Shown to the nearest half kilometre. You appear here only if you switch on “Let people nearby find me” in your profile.</p>}
    {!wide && <div className="flex justify-center"><button type="button" onClick={() => setView((v) => (v === "map" ? "list" : "map"))} className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-5 py-2 text-sm font-black shadow-sm transition hover:border-[var(--s-ebd596,#E8EDE8)]">{view === "map" ? <><List className="size-4" />List ({onPeople ? nearbyPeople.length : mapVendors.length})</> : <><MapPin className="size-4" />Map</>}</button></div>}
  </div>;
}

/* ---------- Food Drops tab ---------- */

const DROP_SCOPES = ["Nearby", "Following", "Trending", "Across City"] as const;
type DropScope = (typeof DROP_SCOPES)[number];

const formatDateShort = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function DiscountDropCard({
  drop,
  state,
  profile,
  onPreorder,
}: {
  drop: FoodDrop;
  state: V3State;
  profile: Coords;
  onPreorder: (drop: FoodDrop) => void;
}) {
  const now = useTicker();
  const product = state.products.find((p) => p.id === drop.productId);
  const vendor = state.vendors.find((v) => v.id === drop.vendorId);
  const distance = vendor ? vendorDistanceKm(profile, vendor) : null;
  const status = dropDisplayStatus(drop, new Date(now));
  const left = drop.remainingQuantity;
  const pct = discountPercent(drop);

  const gstSummary = calculateBillingSummary({
    items: [{ name: drop.title, price: drop.dropPrice, quantity: 1, category: product?.category }],
    mode: "self_pickup",
    gstMode: vendor?.gstMode,
    vendorCategory: vendor?.category,
    vendorPlan: vendor?.plan,
    commissionPercentOverride: vendor?.commissionPercent,
  });

  const priceWithGst = Math.round((drop.dropPrice + gstSummary.gstAmount) * 100) / 100;

  const calories = product && product.calories > 0 ? `${product.calories} kcal . ${product.protein} g protein` : "";
  return (
    <article className="fd-item">
      <div className="fd-img">
        <PhotoTile imageUrl={drop.imageUrl || product?.imageUrl} category={product?.category} className="fd-photo" emojiSize={48} />
        {status !== "live" && <span className="fd-badge">Starts {formatDateShort(drop.startsAt)}</span>}
      </div>
      <div className="fd-main">
        <h3>{drop.title}</h3>
        {calories && <p>{calories}</p>}
        <p>{product?.baseUnit || "Regular"}{distance !== null ? ` · ${distance < 1 ? `${Math.round(distance * 1000)} m` : `${distance.toFixed(1)} km`}` : ""}</p>
        <p className={left > 0 ? "ok" : "out"}>{left > 0 ? `${left} pack${left === 1 ? "" : "s"} left` : "Sold Out"} · Max {Math.max(1, drop.maxQuantityPerCustomer ?? drop.totalQuantity ?? 1)} per customer</p>
        <p className="text-[11px] font-medium text-stone-500">Valid: {formatDateShort(drop.startsAt)} – {formatDateShort(drop.endsAt)}</p>
        {status === "live" && <p className="fd-ends"><Timer className="size-3.5" />Ends in {formatCountdown(drop.endsAt, new Date(now))}</p>}
        <button type="button" aria-label={`Preorder ${drop.title}`} disabled={left <= 0 || status !== "live"} onClick={() => onPreorder(drop)} className={`fd-btn${left <= 0 ? " bg-stone-400 text-white" : status === "live" ? "" : " bg-[var(--s-62675b,#69756E)] text-white"}`}><DesignIcon name="schedules" className="hm-ico" />{left <= 0 ? "Sold Out" : status === "live" ? "Preorder" : "Upcoming"}</button>
      </div>
      <div className="fd-price">
        <b>{money(drop.dropPrice)}</b>
        {drop.originalPrice > drop.dropPrice && <s>{money(drop.originalPrice)}</s>}
        {pct > 0 && <span>{pct}% off</span>}
        <small>{gstSummary.gstAmount > 0 ? `+ ${money(gstSummary.gstAmount)} GST (${gstSummary.gstRate}%) · ${money(priceWithGst)} incl. GST` : "0% GST"}</small>
      </div>
    </article>
  );
}

export function FoodDropsTab({
  state,
  profile,
  social,
  onPreorder,
  onRefresh,
}: {
  state: V3State;
  profile: Coords;
  social: SocialApi;
  onPreorder: (drop: FoodDrop) => void;
  onRefresh: () => void;
}) {
  const [scope, setScope] = useState<DropScope>("Nearby");
  useEffect(() => {
    onRefresh();
    const id = window.setInterval(onRefresh, 30_000);
    return () => window.clearInterval(id);
  }, [onRefresh]);

  const drops = useMemo(() => {
    const known = (d: FoodDrop) => {
      const v = state.vendors.find((item) => item.id === d.vendorId);
      if (!v || !canCreateFoodDrop(v.plan).allowed) return null;
      if (v.verification !== "Verified" || v.operational !== "Active" || v.marketplaceVisible === false) return null;
      const blocked = isVendorSubscriptionCustomerBlocked({
        vendorKind: v.vendorKind,
        periodEnd: v.periodEnd || v.subscriptionExpiresAt,
        gracePeriodEnd: v.gracePeriodEnd,
        subscriptionStatus: v.subscriptionStatus,
        operationalStatus: v.operational,
        verificationStatus: v.verification,
        onboardingStatus: v.onboardingStatus,
        billingStatus: v.billingStatus,
        subscriptionDateVerificationStatus: v.subscriptionDateVerificationStatus,
      });
      if (blocked.blocked) return null;
      return v;
    };
    const nowMs = Date.now();
    const active = state.foodDrops.filter((d) => {
      const ds = dropDisplayStatus(d, new Date(nowMs));
      const soldOutStillInWindow = ds === "sold_out" && new Date(d.endsAt).getTime() > nowMs;
      return (ds === "live" || ds === "scheduled" || soldOutStillInWindow) && Boolean(known(d));
    });
    const km = (d: FoodDrop) => {
      const v = known(d);
      return v ? vendorDistanceKm(profile, v) ?? 99 : 99;
    };
    if (scope === "Nearby") return active.filter((d) => km(d) <= 12).sort((a, b) => new Date(a.endsAt).getTime() - new Date(b.endsAt).getTime());
    if (scope === "Following") return active.filter((d) => social.followed.includes(d.vendorId));
    if (scope === "Trending") return [...active].sort((a, b) => claimedPercent(b) - claimedPercent(a) || discountPercent(b) - discountPercent(a));
    return [...active].sort((a, b) => new Date(a.endsAt).getTime() - new Date(b.endsAt).getTime());
  }, [state.foodDrops, state.vendors, scope, social.followed, profile]);
  const groups = useMemo(() => {
    const byVendor = new Map<string, { vendorId: string; name: string; drops: FoodDrop[] }>();
    for (const drop of drops) {
      const entry = byVendor.get(drop.vendorId) ?? { vendorId: drop.vendorId, name: state.vendors.find((v) => v.id === drop.vendorId)?.businessName || "Local vendor", drops: [] };
      entry.drops.push(drop);
      byVendor.set(drop.vendorId, entry);
    }
    return [...byVendor.values()];
  }, [drops, state.vendors]);
  return (
    <div className="fd-page">
      <div className="fd-head">
        <h1 className="sp-title"><TwoTone text="Food Drops" /></h1>
        <p>Discounted products from nearby kitchens with applicable GST. Tap Schedule to plan your order.</p>
      </div>
      <SegTabs tabs={DROP_SCOPES} value={scope} onChange={setScope} />
      {groups.length ? (
        <div className="fd-groups">
          {groups.map((group) => (
            <section key={group.vendorId} className="fd-group" aria-label={group.name}>
              <header><span className="fd-av">{group.name.slice(0, 2)}</span><h2>{group.name}</h2><span className="fd-count">{group.drops.length} Item{group.drops.length === 1 ? "" : "s"}</span></header>
              <div className="fd-items">{group.drops.map((drop) => <DiscountDropCard key={drop.id} drop={drop} state={state} profile={profile} onPreorder={onPreorder} />)}</div>
            </section>
          ))}
        </div>
      ) : (
        <EmptyState
          emoji={scope === "Following" ? "💛" : "⚡"}
          title={scope === "Following" ? "No discounted products from vendors you follow" : "No discounted products right now"}
          body={scope === "Following" ? "Follow vendors from their profile and their discounted offers appear here first." : "Vendors publish discounted products here with start and end dates. Check back soon or try Across City."}
        />
      )}
    </div>
  );
}

/* ---------- Schedules tab ---------- */


export function SchedulesTab({
  initial,
  orders,
  subscriptions,
}: {
  initial: "Orders" | "Subscriptions";
  orders: React.ReactNode;
  subscriptions: React.ReactNode;
}) {
  // Orders and Schedules are separate pages in the menu (W14 / W16), so each shows only its own content.
  return <>{initial === "Orders" ? orders : subscriptions}</>;
}