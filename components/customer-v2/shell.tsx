"use client";
// Navigation chrome for the customer portal, built from the approved boards (W07 website, C07 phone):
// a top bar (logo, delivery area, search, She Agent, wishlist, alerts, cart, account), a menu row on
// desktop/tablet, a floating bottom pill on phones, and a footer with the legal and support details.
import { Wordmark } from "@/components/brand";
import { ART, SOCIAL, soon } from "@/components/landing/site-chrome";
import { Heart, Bell, ShoppingBag, MapPin, ChevronDown, Search, Sparkles, SlidersHorizontal, Home, UserRound, CalendarDays, ClipboardCheck, TicketCheck, HelpCircle, LogOut, Package, HeartPulse, Storefront, LocateFixed, ArrowLeft, Menu, Star, CheckCircle2, ShoppingCart } from "@/components/icons";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { CustomerSearchBar } from "./search-bar";
import { DesignIcon, designIcon } from "./design-icon";
import type { Product, Vendor } from "@/components/sheplates-v3";
import type { CustomerLocationProfile } from "@/lib/marketplace-search";

type Icon = ComponentType<{ className?: string }>;

/** Menu row (desktop/tablet). `key` is the page name the app routes on. */
export const CUSTOMER_MENU: { key: string; label: string; icon: Icon }[] = [
  { key: "Marketplace", label: "Home", icon: designIcon("home") },
  { key: "Search", label: "Marketplace", icon: designIcon("marketplace") },
  { key: "Food Drops", label: "Food Drop", icon: designIcon("fooddrops") },
  { key: "Stories", label: "Stories", icon: designIcon("stories") },
  { key: "Maps", label: "Map", icon: designIcon("map") },
  { key: "My quotations", label: "Quotations", icon: designIcon("quotation") },
  { key: "My schedule", label: "Schedules", icon: designIcon("schedules") },
  { key: "Orders", label: "Orders", icon: designIcon("orders") },
];

/** Bottom bar (phones), in the order of the phone design. */
export const CUSTOMER_PHONE_TABS: { key: string; label: string; icon: Icon }[] = [
  { key: "Maps", label: "Map", icon: designIcon("map") },
  { key: "Marketplace", label: "Home", icon: designIcon("marketplace") },
  { key: "Stories", label: "Stories", icon: designIcon("stories") },
  { key: "Food Drops", label: "Food Drop", icon: designIcon("fooddrops") },
  { key: "My schedule", label: "Schedules", icon: designIcon("schedules") },
];

/** Title shown beside the back arrow on a phone, where the page name differs from its key. */
const PHONE_TITLES: Record<string, string> = { Maps: "Map", "Food Drops": "Food Drops", "My schedule": "My Schedule", Schedules: "My Schedule", "My quotations": "Quotations", "Monthly requirement": "Build your grocery list", "Ticket centre": "Ticket center", Orders: "Orders & Tracking", Cart: "My Cart", "Profile & food": "Profile & Food" };
/** Inner pages that show the delivery area under their title on a phone. */
const PHONE_AREA_PAGES = ["Food Drops", "My schedule", "Schedules", "Wishlist", "My quotations", "Monthly requirement", "Ticket centre", "Notifications", "Cart", "Orders"];

export type PastOrder = { id: string; name: string; image?: string; status: string; rating: number };

const ALIAS: Record<string, string> = { Schedules: "My schedule", "Monthly requirement": "My quotations" };

/** Page name as the menu knows it (legacy names keep working as deep links). */
export const tabOf = (active: string) => ALIAS[active] ?? active;

const ACCOUNT_LINKS: [string, Icon][] = [
  ["Profile", UserRound],
  ["Profile & food", HeartPulse],
  ["Wishlist", Heart],
  ["Orders", Package],
  ["My schedule", CalendarDays],
  ["My quotations", ClipboardCheck],
  ["Ticket centre", TicketCheck],
];

export function CustomerHeader({
  active,
  name,
  email,
  area,
  unread,
  cartCount,
  accountOpen,
  onToggleAccount,
  onNavigate,
  onAgent,
  onNotifications,
  onLocation,
  onReplayTour,
  onSignOut,
  searchQuery = "",
  onSearchQueryChange,
  onNavigateToSearch,
  onOpenProduct,
  onOpenVendor,
  onSelectCategory,
  onToggleFilters,
  activeFilterCount = 0,
  products = [],
  vendors = [],
  profile = null,
  locationConfirmed = true,
  markups = {},
  onBack,
  pastOrders = [],
  onRateOrder,
}: {
  active: string;
  name: string;
  email: string;
  area: string;
  unread: number;
  cartCount: number;
  accountOpen: boolean;
  onToggleAccount: () => void;
  onNavigate: (key: string) => void;
  onAgent: () => void;
  onNotifications: () => void;
  onLocation: () => void;
  onReplayTour: () => void;
  onSignOut: () => void;
  searchQuery?: string;
  onSearchQueryChange?: (q: string) => void;
  onNavigateToSearch?: (q: string) => void;
  onOpenProduct?: (product: Product) => void;
  onOpenVendor?: (vendorId: string) => void;
  onSelectCategory?: (category: string) => void;
  onToggleFilters?: () => void;
  activeFilterCount?: number;
  products?: Product[];
  vendors?: Vendor[];
  profile?: CustomerLocationProfile | null;
  locationConfirmed?: boolean;
  markups?: Record<string, number>;
  onBack?: () => void;
  pastOrders?: PastOrder[];
  onRateOrder?: (orderId: string) => void;
}) {
  const current = tabOf(active);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Phones follow the app design: Home has the delivery area, shortcuts and search; inner pages have back and a title.
  const view = current === "Marketplace" ? "home" : current === "Search" ? "search" : "inner";
  const go = (key: string) => { setSheetOpen(false); onNavigate(key); };
  // On phones the Home header lies over the banner until the page is scrolled (see phone.css).
  const headRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const head = headRef.current;
    if (!head || view !== "home") return;
    const update = () => {
      head.dataset.over = window.scrollY < 24 ? "yes" : "no";
      document.documentElement.style.setProperty("--k-head-h", `${head.offsetHeight}px`);
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => { window.removeEventListener("scroll", update); window.removeEventListener("resize", update); delete head.dataset.over; };
  }, [view]);
  return <header ref={headRef} className="sh k-head" data-page={current} data-view={view} data-area={PHONE_AREA_PAGES.includes(current) ? "yes" : "no"} data-map={current === "Maps" ? "yes" : "no"}>
    <div className="k-top">
      <button type="button" className="k-back" onClick={onBack} aria-label="Back"><ArrowLeft className="size-6" /></button>
      <b className="k-title">{PHONE_TITLES[current] ?? current}</b>
      <button type="button" className="k-logo" onClick={() => onNavigate("Marketplace")} aria-label="Sheplates home"><img src="/design/logo-sheplates.svg" alt="" width={159} height={35} /></button>
      <button
        type="button"
        data-tour="location"
        onClick={onLocation}
        className={`k-loc ${!locationConfirmed ? "bg-amber-50 text-amber-900 ring-1 ring-amber-300" : ""}`}
        aria-label={`Delivery area: ${locationConfirmed ? area : "Confirm your delivery location"}`}
      >
        {locationConfirmed ? (
          <MapPin className="size-5 shrink-0 text-[var(--s-a33f27,#174C3C)]" />
        ) : (
          <LocateFixed className="size-5 shrink-0 text-amber-700" />
        )}
        <span className="k-loc-k">Deliver to</span>
        <span className="k-loc-t">{locationConfirmed ? area : "Confirm delivery location"}</span>
        <DesignIcon name="dropdownarrow" className="k-caret" />
      </button>

      <CustomerSearchBar
        className="k-search-wrap"
        query={searchQuery}
        onQueryChange={onSearchQueryChange ?? (() => undefined)}
        onNavigateToSearch={onNavigateToSearch ?? (() => onNavigate("Search"))}
        onOpenProduct={onOpenProduct ?? (() => undefined)}
        onOpenVendor={onOpenVendor ?? (() => undefined)}
        onSelectCategory={onSelectCategory ?? (() => undefined)}
        onToggleFilters={onToggleFilters ?? (() => onNavigate("Search"))}
        activeFilterCount={activeFilterCount}
        products={products}
        vendors={vendors}
        profile={profile}
        markups={markups}
      />

      <div className="k-actions">
        <button type="button" onClick={() => onNavigate("Search")} className="k-ib k-find" aria-label="Search"><DesignIcon name="search" className="k-ico" /></button>
        <button type="button" data-tour="agent" onClick={onAgent} className="k-agent" aria-label="Open She Agent"><DesignIcon name="sheagent" className="k-ico" /><span>She Agent</span></button>
        <span className="k-div" aria-hidden="true" />
        <button type="button" onClick={() => onNavigate("Wishlist")} className="k-ib k-wish" aria-label="Wishlist"><DesignIcon name="wishlists" className="k-ico" /></button>
        <button type="button" onClick={onNotifications} className="k-ib k-bell" aria-label="Notifications" style={{ position: "relative" }}><DesignIcon name="notification" className="k-ico" />{unread > 0 && <span className="cnt k-cnt">{unread}</span>}</button>
        <button type="button" data-tour="cart" onClick={() => onNavigate("Cart")} className="k-ib k-cart" aria-label={`Cart, ${cartCount} items`} title="Cart" style={{ position: "relative" }}><DesignIcon name="viewcart" className="k-ico" />{cartCount > 0 && <span className="cnt k-cnt">{cartCount}</span>}</button>
        <div className="k-acct">
          <button type="button" data-tour="account" onClick={onToggleAccount} aria-label="Account menu" aria-expanded={accountOpen} className="k-av"><DesignIcon name="userprofile" className="k-ico" /></button>
          {accountOpen && <div className="k-menu">
            <div className="k-menu-id"><b>{name}</b><span className="s m">{email}</span></div>
            {ACCOUNT_LINKS.map(([label, Icon]) => <button key={label} type="button" onClick={() => onNavigate(label)}><Icon className="size-5" />{label}</button>)}
            <button type="button" onClick={onReplayTour}><HelpCircle className="size-5" />Help · Product tour</button>
            <button type="button" onClick={onSignOut} className="k-out"><LogOut className="size-5" />Sign out</button>
          </div>}
        </div>
      </div>
      <button type="button" className="k-burger" data-tour="account-mobile" onClick={() => setSheetOpen(true)} aria-label="Menu" aria-expanded={sheetOpen}><Menu className="size-7" /></button>
    </div>
    {sheetOpen && <PhoneMenu name={name} email={email} unread={unread} cartCount={cartCount} pastOrders={pastOrders} onClose={() => setSheetOpen(false)} go={go}
      onAgent={() => { setSheetOpen(false); onAgent(); }}
      onNotifications={() => { setSheetOpen(false); onNotifications(); }}
      onReplayTour={() => { setSheetOpen(false); onReplayTour(); }}
      onSignOut={onSignOut}
      onRate={(id) => { setSheetOpen(false); onRateOrder?.(id); }} />}
    <nav data-tour="nav-tabs" aria-label="Primary" className="k-menurow">
      {CUSTOMER_MENU.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-current={current === key ? "page" : undefined} onClick={() => onNavigate(key)} className={current === key ? "on" : ""}><Icon className="k-ico" />{label}</button>)}
    </nav>
  </header>;
}

function PhoneMenu({ name, email, unread, cartCount, pastOrders, onClose, go, onAgent, onNotifications, onReplayTour, onSignOut, onRate }: {
  name: string; email: string; unread: number; cartCount: number; pastOrders: PastOrder[];
  onClose: () => void; go: (key: string) => void; onAgent: () => void; onNotifications: () => void; onReplayTour: () => void; onSignOut: () => void; onRate: (orderId: string) => void;
}) {
  const row = (label: string, Icon: Icon, onClick: () => void, count = 0) => <button type="button" className="k-row" onClick={onClick}><Icon className="size-6" /><span className="k-row-t">{label}</span>{count > 0 && <i>{count}</i>}</button>;
  return <section className="k-sheet" role="dialog" aria-modal="true" aria-label="Menu">
    <button type="button" className="k-sheet-x" onClick={onClose} aria-label="Close menu"><ArrowLeft className="size-6" /></button>
    <button type="button" className="k-row k-row-me" onClick={() => go("Profile")}><span className="k-ini" aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span><span className="k-row-t">Profile<small>{name} · {email}</small></span></button>
    {row("She Agent", designIcon("sheagent"), onAgent)}
    {row("Quotations", designIcon("quotation"), () => go("My quotations"))}
    {row("Orders", designIcon("orders"), () => go("Orders"))}
    {row("Ticket centre", TicketCheck, () => go("Ticket centre"))}
    {row("Marketplace", Storefront, () => go("Search"))}
    {row("Cart", ShoppingCart, () => go("Cart"), cartCount)}
    {row("Notifications", Bell, onNotifications, unread)}
    {row("Wishlist", Heart, () => go("Wishlist"))}
    {row("Profile & food", HeartPulse, () => go("Profile & food"))}
    {row("Help · Product tour", HelpCircle, onReplayTour)}
    {row("Sign out", LogOut, onSignOut)}
    <p className="k-legal"><a href="mailto:support@sheplates.com">Help &amp; Support</a><a href="/terms" target="_blank" rel="noopener noreferrer">Terms &amp; Conditions</a><a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a></p>
    {pastOrders.length > 0 && <section className="k-past">
      <h4>Past orders</h4>
      {pastOrders.map((order) => <article key={order.id}>
        {order.image ? <img src={order.image} alt="" /> : <span className="k-past-ph" aria-hidden="true"><Package className="size-7" /></span>}
        <div><b>{order.name}</b><span className="k-past-s">{order.status} <CheckCircle2 className="size-4" /></span></div>
        <div className="k-past-r"><span>Food rating</span><span>{[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" onClick={() => onRate(order.id)} aria-label={`Rate ${order.name} ${n} of 5`}><Star className={`size-5 ${n <= order.rating ? "on" : ""}`} /></button>)}</span></div>
      </article>)}
    </section>}
  </section>;
}

export function CustomerBottomNav({ active, onNavigate, onAgent }: { active: string; onNavigate: (key: string) => void; onAgent: () => void }) {
  const current = tabOf(active);
  return <>
    <button type="button" data-tour="agent-mobile" onClick={onAgent} aria-label="Open She Agent" className="k-fab"><DesignIcon name="sheagent" className="size-6" /></button>
    <nav data-tour="nav-tabs-mobile" aria-label="Primary" className="sh k-pill">
      {CUSTOMER_PHONE_TABS.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-label={label} title={label} aria-current={current === key ? "page" : undefined} onClick={() => onNavigate(key)} className={current === key ? "it on" : "it"}><Icon className="k-ico" /></button>)}
    </nav>
  </>;
}

export function CustomerFooter(): ReactNode {
  // Pages that are not built yet say "coming soon" instead of linking to nothing.
  const later = (label: string) => <button type="button" onClick={() => soon(label)}>{label}</button>;
  const page = (href: string, label: string) => <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>;
  return <footer className="sh k-foot">
    <div className="kf-in">
      <div className="kf-brand"><Wordmark height={80} /><p>Home meals, made simple</p></div>
      <div className="kf-col"><h4>Company</h4>{page("/about", "About Us")}{later("Careers")}{page("/about#team", "Team")}</div>
      <div className="kf-col"><h4>Contact us</h4>
        <a href="mailto:support@sheplates.com">Help &amp; Support</a>
        <a href="tel:+919600037836">96000 37836</a>
        {page("/contact", "Partner with us")}
        {later("Ride with us")}
      </div>
      <div className="kf-col"><h4>Life at Sheplates</h4>{page("/blog", "Blog")}{later("News")}</div>
      <div className="kf-col"><h4>Legal</h4>{page("/terms", "Terms & Conditions")}{later("Cookie Policy")}{page("/privacy", "Privacy Policy")}</div>
      <div className="kf-social"><h4>Social Media</h4>
        <div>{SOCIAL.map(([label, icon, href]) => <a key={icon} href={href} target="_blank" rel="noopener noreferrer" aria-label={`Sheplates on ${label}`}><img src={`${ART}/${icon}.svg`} alt="" /></a>)}</div>
      </div>
      <div className="kf-apps"><h4>Download the app now</h4>
        <div>
          <button type="button" onClick={() => soon("The Android app")}><img src={`${ART}/badge-play-sm.webp`} alt="Get it on Google Play" /></button>
          <button type="button" onClick={() => soon("The iPhone app")}><img src={`${ART}/badge-apple-sm.webp`} alt="Download on the App Store" /></button>
        </div>
      </div>
    </div>
  </footer>;
}
