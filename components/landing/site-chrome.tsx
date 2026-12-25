"use client";
/* eslint-disable @next/next/no-img-element */

/* Header and footer shared by the public pages: home, about, blog and contact. */
import Link from "next/link";
import { toast } from "sonner";

export const ART = "/design/landing";

export const SOCIAL = [
  ["facebook", "icon_facebook", "https://www.facebook.com/sheplates/"],
  ["Instagram", "icon-instagram", "https://www.instagram.com/sheplates_india/"],
  ["LinkedIn", "icon-linkedin", "https://in.linkedin.com/company/sheplates-private-limited"],
  ["YouTube", "icon-youtube", "https://www.youtube.com/channel/UC3H-ooU1jHohPNgO-hsQTlg"],
  ["X", "icon-x", "https://twitter.com/sheplates"],
];

export const soon = (what: string) => toast(`${what} is coming soon.`);
export const Arrow = () => <svg className="lp-arr" viewBox="0 0 25 14" aria-hidden="true"><path d="M0 7h23M17 1l7 6-7 6" /></svg>;

const toTop = () => window.scrollTo({ top: 0, behavior: "smooth" });
const openSignIn = (who: "customer" | "team") => window.location.assign(`/?login=${who}`);
export const signInCustomer = () => openSignIn("customer");
export const signInVendor = () => openSignIn("team");

export type SitePage = "home" | "about" | "blog" | "contact";
type ChromeProps = { active: SitePage; onLogin?: () => void; onVendor?: () => void };

export function SiteHeader({ active, onLogin = signInCustomer, onVendor = signInVendor }: ChromeProps) {
  const on = (page: SitePage) => (active === page ? "on" : undefined);
  return (
    <header className="lp-head">
      {active === "home"
        ? <button type="button" className="lp-logo" aria-label="Sheplates home" onClick={toTop}><img src="/design/logo-sheplates.svg" alt="Sheplates" /></button>
        : <Link className="lp-logo" href="/" aria-label="Sheplates home"><img src="/design/logo-sheplates.svg" alt="Sheplates" /></Link>}
      <nav className="lp-nav" aria-label="Site">
        {active === "home"
          ? <button type="button" className="on" data-t="nav1" onClick={toTop}>HOME</button>
          : <Link data-t="nav1" href="/">HOME</Link>}
        <a data-t="nav2" className={on("about")} href="/about">ABOUT US</a>
        <a data-t="nav3" className={on("blog")} href="/blog">BLOG</a>
        <a data-t="nav4" className={on("contact")} href="/contact">CONTACT</a>
      </nav>
      <button type="button" className="lp-btn lp-login-btn" onClick={onLogin}><span data-t="login">USER LOGIN</span><Arrow /></button>
      <button type="button" className="lp-btn lp-vendor-btn" onClick={onVendor}><span data-t="vend">VENDOR ONBOARD</span><Arrow /></button>
    </header>
  );
}

export function SiteFooter({ active, onLogin = signInCustomer, onVendor = signInVendor }: ChromeProps) {
  return (
      <footer className="lp-foot">
      <img className="lp-foot-logo" src="/design/logo-sheplates.svg" alt="Sheplates" />
      <div className="lp-foot-col c1">
        <h4 data-t="fh1">Explore</h4>
        {active === "home" ? <button type="button" data-t="f11" onClick={toTop}>Home</button> : <Link data-t="f11" href="/">Home</Link>}
        <button type="button" data-t="f12" onClick={onLogin}>Marketplace</button>
        <Link data-t="f13" href="/#categories">Categories</Link>
        <Link data-t="f14" href="/#how">How It Works</Link>
      </div>
      <div className="lp-foot-col c2">
        <h4 data-t="fh2">For Businesses</h4>
        <button type="button" data-t="f21" onClick={onVendor}>Become a Vendor</button>
        <Link data-t="f22" href="/#vendors">Vendor Benefits</Link>
      </div>
      <div className="lp-foot-col c3">
        <h4 data-t="fh3">Company</h4>
        <a data-t="f31" href="/about">About Us</a>
        <a data-t="f32" href="/about#story">Our Story</a>
        <a data-t="f33" href="/blog">Blog</a>
        <a data-t="f34" href="/contact">Contact Us</a>
      </div>
      <div className="lp-foot-col c4">
        <h4 data-t="fh4">Support</h4>
        <a data-t="f41" href="/contact">Help Centre</a>
        <a data-t="f42" href="/blog#faqs">FAQs</a>
        <a data-t="f43" href="/privacy">Privacy Policy</a>
        <a data-t="f44" href="/terms">Terms &amp; Conditions</a>
      </div>
      <div className="lp-social">
        <h4 data-t="so">Social Media</h4>
        {SOCIAL.map(([label, icon, href], index) => <a key={icon} className={`s${index}`} href={href} target="_blank" rel="noreferrer" aria-label={`Sheplates on ${label}`}><img src={`${ART}/${icon}.svg`} alt="" /></a>)}
      </div>
      <div className="lp-get">
        <h4 data-t="da">Download the app now</h4>
        <button type="button" className="lp-play" onClick={() => soon("The Android app")}><img src={`${ART}/badge-play-sm.webp`} alt="Get it on Google Play" /></button>
        <button type="button" className="lp-apple" onClick={() => soon("The iPhone app")}><img src={`${ART}/badge-apple-sm.webp`} alt="Download on the App Store" /></button>
      </div>
      <p className="lp-copy" data-t="cr">© 2026 Sheplates. All rights reserved.</p>
      <img className="lp-agency" src={`${ART}/signatures.webp`} alt="Designed by Signatures" />
    </footer>
  );
}
