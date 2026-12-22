"use client";
// Navigation chrome for the customer portal, built from the approved boards (W07 website, C07 phone):
// a top bar (logo, delivery area, search, She Agent, wishlist, alerts, cart, account), a menu row on
// desktop/tablet, a floating bottom pill on phones, and a footer with the legal and support details.
import { Wordmark } from "@/components/brand";
import { toast } from "sonner";
import { Heart, Bell, ShoppingBag, MapPin, ChevronDown, Search, Sparkles, SlidersHorizontal, Home, Zap, Play, ReceiptText, UserRound, CalendarDays, ClipboardCheck, ListChecks, TicketCheck, HelpCircle, LogOut, Package, HeartPulse, MapPinned, Storefront, LocateFixed } from "@/components/icons";
import type { ComponentType, ReactNode } from "react";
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

/** Bottom pill (phones): the five places used every day. */
export const CUSTOMER_PHONE_TABS: { key: string; label: string; icon: Icon }[] = [
  { key: "Marketplace", label: "Home", icon: Home },
  { key: "Maps", label: "Maps", icon: MapPinned },
  { key: "Stories", label: "Stories", icon: Play },
  { key: "Orders", label: "Orders", icon: ReceiptText },
  { key: "Profile", label: "Profile", icon: UserRound },
];

const PROFILE_PAGES = ["Profile", "Profile & food", "Wishlist", "Ticket centre"];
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
}) {
  const current = tabOf(active);
  return <header className="sh k-head">
    <div className="k-top">
      <button type="button" className="k-logo" onClick={() => onNavigate("Marketplace")} aria-label="Sheplates home"><img src="/design/logo-sheplates.svg" alt="" width={159} height={35} /></button>
      <button
        type="button"
        data-tour="location"
        onClick={onLocation}
        className={`k-loc ${!locationConfirmed ? "bg-amber-50 text-amber-900 ring-1 ring-amber-300" : ""}`}
        aria-label={`Delivery area: ${locationConfirmed ? area : "Confirm your delivery location"}`}
      >
        {locationConfirmed ? (
          <MapPin className="size-5 shrink-0 text-[#A33F27]" />
        ) : (
          <LocateFixed className="size-5 shrink-0 text-amber-700" />
        )}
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
        <button type="button" data-tour="agent" onClick={onAgent} className="k-agent" aria-label="Open She Agent"><DesignIcon name="sheagent" className="k-ico" /><span>She Agent</span></button>
        <span className="k-div" aria-hidden="true" />
        <button type="button" onClick={() => onNavigate("Wishlist")} className="k-ib k-wish" aria-label="Wishlist"><DesignIcon name="wishlists" className="k-ico" /></button>
        <button type="button" onClick={onNotifications} className="k-ib" aria-label="Notifications" style={{ position: "relative" }}><DesignIcon name="notification" className="k-ico" />{unread > 0 && <span className="cnt k-cnt">{unread}</span>}</button>
        <button type="button" data-tour="cart" onClick={() => onNavigate("Cart")} className="k-ib" aria-label={`Cart, ${cartCount} items`} title="Cart" style={{ position: "relative" }}><DesignIcon name="viewcart" className="k-ico" />{cartCount > 0 && <span className="cnt k-cnt">{cartCount}</span>}</button>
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
    </div>
    <nav data-tour="nav-tabs" aria-label="Primary" className="k-menurow">
      {CUSTOMER_MENU.map(({ key, label, icon: Icon }) => <button key={key} type="button" aria-current={current === key ? "page" : undefined} onClick={() => onNavigate(key)} className={current === key ? "on" : ""}><Icon className="k-ico" />{label}</button>)}
    </nav>
  </header>;
}

export function CustomerBottomNav({ active, onNavigate, onAgent }: { active: string; onNavigate: (key: string) => void; onAgent: () => void }) {
  const current = tabOf(active);
  const onProfile = PROFILE_PAGES.includes(current);
  return <>
    <button type="button" data-tour="agent-mobile" onClick={onAgent} aria-label="Open She Agent" className="k-fab"><DesignIcon name="sheagent" className="size-6" /></button>
    <nav data-tour="nav-tabs-mobile" aria-label="Primary" className="sh k-pill">
      {CUSTOMER_PHONE_TABS.map(({ key, label, icon: Icon }) => {
        const on = key === "Profile" ? onProfile : current === key;
        return <button key={key} type="button" aria-label={label} data-tour={key === "Profile" ? "account-mobile" : undefined} aria-current={on ? "page" : undefined} onClick={() => onNavigate(key)} className={on ? "it on" : "it"}><Icon className="size-7" />{on && <span>{label}</span>}</button>;
      })}
    </nav>
  </>;
}

const CUSTOMER_SOCIAL = [
  ["Facebook", "icon_facebook", "https://www.facebook.com/sheplates/"],
  ["Instagram", "icon-instagram", "https://www.instagram.com/sheplates_india/"],
  ["LinkedIn", "icon-linkedin", "https://in.linkedin.com/company/sheplates-private-limited"],
  ["YouTube", "icon-youtube", "https://www.youtube.com/channel/UC3H-ooU1jHohPNgO-hsQTlg"],
  ["X", "icon-x", "https://twitter.com/sheplates"],
];

export function CustomerFooter(): ReactNode {
  return <footer className="sh k-foot">
    <div className="kf-in">
      <div className="kf-brand"><Wordmark height={52} /><p>Home meals, made simple</p></div>
      <div className="kf-col"><h4>Company</h4>
        <a href="/about">About Us</a>
        <button type="button" onClick={() => toast("Careers page is coming soon.")}>Careers</button>
        <a href="/about#story">Team</a>
      </div>
      <div className="kf-col"><h4>Contact us</h4>
        <a href="/contact">Help &amp; Support</a>
        <a href="/about">Partner with us</a>
        <a href="/contact">Ride with us</a>
      </div>
      <div className="kf-col"><h4>Life at Sheplates</h4>
        <a href="/blog">Blog</a>
        <a href="/blog">News</a>
      </div>
      <div className="kf-col"><h4>Legal</h4>
        <a href="/terms" target="_blank" rel="noopener noreferrer">Terms &amp; Conditions</a>
        <a href="/privacy" target="_blank" rel="noopener noreferrer">Cookie Policy</a>
        <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>
      </div>
      <div className="kf-social">
        <h4>Social Media</h4>
        <div className="kf-social-row">
          {CUSTOMER_SOCIAL.map(([label, icon, href]) => (
            <a key={icon} href={href} target="_blank" rel="noreferrer" aria-label={`Sheplates on ${label}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/design/landing/${icon}.svg`} alt="" />
            </a>
          ))}
        </div>
      </div>
      <div className="kf-app">
        <h4>Download the app now</h4>
        <div className="kf-badges">
          <button type="button" onClick={() => toast("The Android app is coming soon.")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/design/landing/badge-play-sm.webp" alt="Get it on Google Play" />
          </button>
          <button type="button" onClick={() => toast("The iPhone app is coming soon.")}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/design/landing/badge-apple-sm.webp" alt="Download on the App Store" />
          </button>
        </div>
      </div>
    </div>
  </footer>;
}
