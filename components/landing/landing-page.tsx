"use client";
/* eslint-disable @next/next/no-img-element */

/*
 * Signed-out home page, drawn to the design team's 1920px "Sheplates home" frame.
 * On screens 1024px and wider every item sits at its design position and the whole page scales with the
 * window width (app/landing.css). Each element with data-t="..." has its position and type size there.
 * Narrower screens get the same content in one column.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";

const ART = "/design/landing";
const SITE = "https://sheplates.com";

const TICKER = ["DISCOVER FOOD", "PRE-ORDER MEALS", "SUBSCRIBE & SAVE", "CONNECT", "SUPPORT LOCAL", "SHOP LOCAL", "EXPLORE PRODUCTS", "SUPPORT VENDORS"];

const CATEGORIES = [
  { key: "homechefs", first: "HOME CHEFS", second: "& HOME BAKERS" },
  { key: "grocers", first: "GROCERS", second: "& RICE MANDIS" },
  { key: "meat", first: "MEAT", second: "&  FISH SHOPS" },
  { key: "fruits", first: "FRUITS", second: "& VEGETABLES" },
  { key: "dairy", first: "LOCAL", second: "DAIRIES" },
  { key: "specialty", first: "SPECIALTY", second: "FOOD BUSINESSES" },
];

const STEPS = [
  { key: "discover", title: "DISCOVER", lines: ["Find trusted food businesses", "and products near you."] },
  { key: "preorder", title: "PRE-ORDER", lines: ["Plan ahead and place orders in", "advance for available products."] },
  { key: "subscribe", title: "SUBSCRIBE", lines: ["Choose recurring meal plans and", "food subscriptions that suit your routine."] },
  { key: "enjoy", title: "ENJOY", lines: ["Complete your order and enjoy", "local food delivered to your doorstep."] },
];

const PRODUCTS = [
  { key: "idli", name: "Homemade Idli Sambar", price: "₹60.00", facts: "220 kcal · 7g protein", veg: true, lines: ["Soft, fluffy idlis served with", "flavourful homemade sambar and", "chutney."] },
  { key: "grocery", name: "Fresh Grocery Combo", price: "₹120.00", facts: "520 kcal · 20g protein", veg: true, lines: ["Everyday kitchen essentials", "carefully selected for your daily", "needs."] },
  { key: "rice", name: "Premium Raw Rice – 1 kg", price: "₹75.00", facts: "3,650 kcal · 79g protein", veg: true, lines: ["Quality raw rice, perfect for", "everyday home-cooked meals."] },
  { key: "paneer", name: "Homemade Paneer", price: "₹90.00", facts: "530 kcal · 36g protein", veg: true, lines: ["Soft and fresh homemade paneer,", "perfect for curries and everyday", "cooking."] },
  { key: "fruits", name: "Seasonal Fresh Fruits", price: "₹150.00", facts: "550 kcal · 8g protein", veg: true, lines: ["A handpicked selection of fresh,", "juicy seasonal fruits for everyday", "goodness."] },
  { key: "samosa", name: "Chicken Samosa – 2", price: "₹50.00", facts: "290 kcal · 12g protein", veg: false, lines: ["Crispy golden samosas filled with", "flavourful, seasoned chicken."] },
];

const BENEFITS = [
  { icon: "b-reach", title: [["t1", "Reach More Nearby Customers"]], body: [["a1", "Get discovered by customers in"], ["a2", "your neighbourhood through our"], ["a3", "location-based map."]] },
  { icon: "b-showcase", title: [["t2", "Showcase Everything on the"], ["t3", "Marketplace"]], body: [["a4", "List your complete menu, products,"], ["a5", "daily specials and offerings on your"], ["a6", "digital storefront."]] },
  { icon: "b-shorts", title: [["t4", "Market Your Shop with Food"], ["t5", "Shorts"]], body: [["a7", "Share engaging short videos of your"], ["a8", "food, products and shop to attract"], ["a9", "more customers."]] },
  { icon: "b-drops", title: [["t6", "Create Flash Sales with Food"], ["t7", "Drops"]], body: [["a10", "Launch time-limited offers and"], ["a11", "discounted deals to drive quick"], ["a12", "orders and increase sales."]] },
];

const PILLS = [["visibility", "p1", "More Visibility"], ["orders", "p2", "More Orders"], ["repeat", "p3", "Repeat Customers"], ["growth", "p4", "Business Growth"]];

const REVIEWS = [
  ["The food was very tasty and the best", "thing is that it had the flavour of home", "cooked food. Hygienically packed. We all", "relished the food."],
  ["It was excellent. I enjoyed the variety", "of the menu. Quantity was sufficient.", "Taste was always good. Very satisfied", "overall."],
  ["Food was very good. Thank you for your", "service. … I have already recommended", "Sheplates to my friends in the", "apartment."],
];

const SOCIAL = [
  ["facebook", "icon_facebook", "https://www.facebook.com/sheplates/"],
  ["Instagram", "icon-instagram", "https://www.instagram.com/sheplates_india/"],
  ["LinkedIn", "icon-linkedin", "https://in.linkedin.com/company/sheplates-private-limited"],
  ["YouTube", "icon-youtube", "https://www.youtube.com/channel/UC3H-ooU1jHohPNgO-hsQTlg"],
  ["X", "icon-x", "https://twitter.com/sheplates"],
];

const soon = (what: string) => toast(`${what} is coming soon.`);
const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
const Arrow = () => <svg className="lp-arr" viewBox="0 0 25 14" aria-hidden="true"><path d="M0 7h23M17 1l7 6-7 6" /></svg>;

function Ticker({ tone }: { tone: "orange" | "dark" }) {
  return (
    <div className={`lp-ticker ${tone}`} aria-hidden="true">
      <div className="lp-ticker-run">
        {[0, 1].map((copy) => <div key={copy} className="lp-ticker-set">{TICKER.map((word) => <span key={word}>{word}<i /></span>)}</div>)}
      </div>
    </div>
  );
}

function Hero({ onLogin, onVendor }: { onLogin: () => void; onVendor: () => void }) {
  const [slide, setSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setSlide((current) => (current + 1) % 2), 6000);
    return () => window.clearInterval(timer);
  }, [paused]);
  return (
    <section className="lp-hero" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className={`lp-slide s-orange ${slide === 0 ? "on" : ""}`} inert={slide !== 0}>
        <h1 className="lp-hero-title">
          <span data-t="h1">SHEPLATES</span> <span data-t="h2">YOUR</span> <span data-t="h3" className="lp-hero-it">NEIGHBOURHOOD&apos;S</span> <span data-t="h4">LOCAL FOOD MARKETPLACE</span>
        </h1>
        <div className="lp-stores">
          <button type="button" className="lp-play" onClick={() => soon("The Android app")}><img src={`${ART}/badge-play.webp`} alt="Get it on Google Play" /></button>
          <button type="button" className="lp-apple" onClick={() => soon("The iPhone app")}><img src={`${ART}/badge-apple.webp`} alt="Download on the App Store" /></button>
        </div>
      </div>
      <div className={`lp-slide s-yellow ${slide === 1 ? "on" : ""}`} inert={slide !== 1}>
        <p className="lp-y-eyebrow" data-t="y0">YOUR NEIGHBOURHOOD FOOD MARKETPLACE</p>
        <h2 className="lp-y-title">
          <span className="l1" data-t="y1">GOOD F<em>OO</em>D.</span> <span className="l2"><b data-t="y2a">GOOD</b> <i data-t="y2b">MOOD.</i></span> <span className="l3" data-t="y3">RIGHT AROUND <b>YOU.</b></span>
        </h2>
        <p className="lp-y-text"><span data-t="yp1">From homemade meals and fresh groceries to fruits, vegetables and everyday</span> <span data-t="yp2">essentials, discover trusted local food businesses around your neighbourhood.</span></p>
        <button type="button" className="lp-btn dark lp-y-explore" onClick={onLogin}><span data-t="yx">EXPLORE THE APP</span><Arrow /></button>
        <button type="button" className="lp-link lp-y-join" onClick={onVendor}><span data-t="yj">JOIN AS VENDOR</span></button>
        <img className="lp-y-art" src={`${ART}/hero-collage.webp`} alt="" />
      </div>
      <div className="lp-slide-dots">
        {["Sheplates, your neighbourhood marketplace", "Good food, good mood"].map((label, index) => (
          <button key={label} type="button" aria-label={label} aria-pressed={slide === index} onClick={() => setSlide(index)} />
        ))}
      </div>
    </section>
  );
}

export function LandingPage({ onLogin, onVendor }: { onLogin: () => void; onVendor: () => void }) {
  const [review, setReview] = useState(0);
  return (
    <div className="lp">
      <header className="lp-head">
        <button type="button" className="lp-logo" aria-label="Sheplates home" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}><img src="/design/logo-sheplates.svg" alt="Sheplates" /></button>
        <nav className="lp-nav" aria-label="Site">
          <button type="button" className="on" data-t="nav1" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>HOME</button>
          <a data-t="nav2" href={`${SITE}/about-us/`}>ABOUT US</a>
          <button type="button" data-t="nav3" onClick={() => soon("The blog")}>BLOG</button>
          <a data-t="nav4" href={`${SITE}/#contact`}>CONTACT</a>
        </nav>
        <button type="button" className="lp-btn lp-login-btn" onClick={onLogin}><span data-t="login">USER LOGIN</span><Arrow /></button>
        <button type="button" className="lp-btn lp-vendor-btn" onClick={onVendor}><span data-t="vend">VENDOR ONBOARD</span><Arrow /></button>
      </header>

      <main>
        <Hero onLogin={onLogin} onVendor={onVendor} />

        <section className="lp-discover" id="categories">
          <Ticker tone="orange" />
          <p className="lp-eyebrow" data-t="e1">(01 — DISCOVER LOCAL)</p>
          <h2 className="lp-h2"><span data-t="d1">THERE’S</span> <span data-t="d2">MORE</span> <span data-t="d3">TO YOUR</span> <span data-t="d4" className="lp-it red">NEIGHBOURHOOD.</span></h2>
          <p className="lp-text"><span data-t="dp1">Discover the people and businesses behind the food you love. Explore local</span> <span data-t="dp2">favourites, fresh essentials and homemade goodness, all in one place.</span></p>
          <ul className="lp-rows">
            {CATEGORIES.map((category, index) => (
              <li key={category.key}>
                <button type="button" className={`lp-row r${index}`} onClick={onLogin}>
                  <span className="lp-row-num" data-t={`c${index}n`}>{String(index + 1).padStart(2, "0")}</span>
                  <span className="lp-row-name"><span data-t={`c${index}a`}>{category.first}</span> <span data-t={`c${index}b`} className="lp-it red">{category.second}</span></span>
                  <img src={`${ART}/cat-${category.key}.webp`} alt="" loading="lazy" />
                  <span className="lp-row-go" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 12h18M14 5l7 7-7 7" /></svg></span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="lp-how" id="how">
          <p className="lp-eyebrow" data-t="e2">(02 — HOW IT WORKS)</p>
          <img className="lp-phones" src={`${ART}/phones.webp`} alt="The Sheplates app showing nearby kitchens and picks for you" loading="lazy" />
          <h2 className="lp-h2"><span data-t="g1">GOOD FOOD</span> <span data-t="g2" className="lp-it yellow">JUST A</span> <span data-t="g3">FEW STEPS</span> <span data-t="g4">AWAY.</span></h2>
          <div className="lp-dash" aria-hidden="true" />
          <ol className="lp-steps">
            {STEPS.map((step, index) => (
              <li key={step.key}>
                <img className={`lp-step-icon i${index}`} src={`${ART}/step-${step.key}.webp`} alt="" loading="lazy" />
                <h3 data-t={`s${index}t`}>{step.title}</h3>
                <p><span data-t={`s${index}a`}>{step.lines[0]}</span> <span data-t={`s${index}b`}>{step.lines[1]}</span></p>
              </li>
            ))}
          </ol>
          <div className="lp-plan pre">
            <img src={`${ART}/preorders.webp`} alt="Groceries and fresh food packed for pre-orders" loading="lazy" />
            <h3 data-t="pt">PLAN AHEAD WITH PRE-ORDERS</h3>
            <p><span data-t="pa">Order in advance and plan your food purchases around available</span> <span data-t="pb">ordering and delivery schedules.</span></p>
          </div>
          <div className="lp-plan sub">
            <img src={`${ART}/subscriptions.webp`} alt="Meal boxes for a food subscription" loading="lazy" />
            <h3 data-t="qt">MAKE IT A SUBSCRIPTION</h3>
            <p><span data-t="qa">Choose suitable meal plans and enjoy a convenient recurring food</span> <span data-t="qb">routine.</span></p>
          </div>
        </section>

        <section className="lp-market" id="marketplace">
          <p className="lp-eyebrow" data-t="e3">(03 — EXPLORE THE MARKETPLACE)</p>
          <h2 className="lp-h2"><span data-t="f1">FRESH FINDS FROM</span> <span data-t="f2" className="lp-it green">YOUR NEIGHBOURHOOD.</span></h2>
          <p className="lp-text"><span data-t="fp1">From everyday essentials to homemade favourites, discover what&apos;s fresh</span> <span data-t="fp2">and available from local businesses around you.</span></p>
          <ul className="lp-cards">
            {PRODUCTS.map((product, index) => (
              <li key={product.key} className={`lp-card c${index}`}>
                <img src={`${ART}/food-${product.key}.webp`} alt="" loading="lazy" />
                <button type="button" className="lp-heart" aria-label={`Save ${product.name}`} onClick={onLogin}><svg viewBox="0 0 24 24"><path d="M12 20.5C5 15.8 3 12.4 3 9a4.8 4.8 0 0 1 9-2.4A4.8 4.8 0 0 1 21 9c0 3.4-2 6.800-9 11.5Z" /></svg></button>
                <div className="lp-card-body">
                  <span className={`lp-veg ${product.veg ? "" : "non"}`}><i />{product.veg ? "VEG" : "NON-VEG"}</span>
                  <span className="lp-fresh">MADE FRESH</span>
                  <h3><button type="button" onClick={onLogin}>{product.name}</button></h3>
                  <span className="lp-price">{product.price}</span>
                  <span className="lp-facts">{product.facts}</span>
                  <p>{product.lines.map((line) => <span key={line}>{line} </span>)}</p>
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="lp-btn dark lp-all" onClick={onLogin}><span data-t="xp">EXPLORE ALL PRODUCTS</span><Arrow /></button>
        </section>

        <section className="lp-vendors" id="vendors">
          <img className="lp-vendor-photo" src={`${ART}/vendor-photo.webp`} alt="A home chef cooking in their kitchen" loading="lazy" />
          <p className="lp-tag"><span>REAL PEOPLE.</span> <span>REAL FOOD.</span></p>
          <p className="lp-eyebrow" data-t="e4">(04 — FOR LOCAL FOOD BUSINESSES)</p>
          <h2 className="lp-h2"><span data-t="v1">SMALL</span> <span data-t="v2">BUSINESS.</span> <span data-t="v3" className="lp-it yellow">BIGGER REACH.</span> <span data-t="v4">MORE</span> <span data-t="v5">ORDERS.</span></h2>
          <h3 className="lp-v-sub" data-t="vh">YOUR FOOD DESERVES TO BE DISCOVERED.</h3>
          <p className="lp-v-text"><span data-t="vp0">Bring your food business online with Sheplates. Reach more</span> <span data-t="vp1">customers in your neighbourhood,  showcase your products, promote</span> <span data-t="vp2">your shop through Food Shorts, and drive quick sales with Food Drops</span> <span data-t="vp3">— all in one place.</span></p>
          <button type="button" className="lp-btn light lp-sell" onClick={onVendor}><span data-t="vs">START SELLING WITH SHEPLATES</span><Arrow /></button>
          <div className="lp-benefits">
            <h3 data-t="bh">VENDOR BENEFITS:</h3>
            <ul>
              {BENEFITS.map((benefit, index) => (
                <li key={benefit.icon} className={`b${index}`}>
                  <img src={`${ART}/${benefit.icon}.png`} alt="" />
                  <h4>{benefit.title.map(([id, line]) => <span key={id} data-t={id}>{line} </span>)}</h4>
                  <p>{benefit.body.map(([id, line]) => <span key={id} data-t={id}>{line} </span>)}</p>
                </li>
              ))}
            </ul>
          </div>
          <ul className="lp-pills">
            {PILLS.map(([icon, id, label], index) => <li key={icon} className={`p${index}`}><img src={`${ART}/p-${icon}.png`} alt="" /><span data-t={id}>{label}</span></li>)}
          </ul>
        </section>

        <section className="lp-stories">
          <Ticker tone="dark" />
          <div className="lp-rating">
            <span className="lp-stars" aria-hidden="true">★★★★<i>★</i></span>
            <strong data-t="r47">4.7</strong><span data-t="r5">/ 5</span>
            <p data-t="rl">LOVED BY OUR COMMUNITY</p>
          </div>
          <p className="lp-eyebrow" data-t="e5">(05 — REAL STORIES · REAL PEOPLE)</p>
          <h2 className="lp-h2"><span data-t="w1">GOOD FOOD.</span> <span data-t="w2">REAL PEOPLE.</span> <span data-t="w3" className="lp-it red">HAPPY MEMORIES.</span></h2>
          <span className="lp-quote-mark" aria-hidden="true">“</span>
          <blockquote aria-live="polite">{REVIEWS[review].map((line, index) => <span key={line} data-t={`qu${index}`}>{line} </span>)}</blockquote>
          <p className="lp-who" data-t="who">— SHEPLATES CUSTOMER</p>
          <div className="lp-review-dots">
            {REVIEWS.map((lines, index) => <button key={lines[0]} type="button" aria-label={`Review ${index + 1}`} aria-pressed={review === index} onClick={() => setReview(index)} />)}
          </div>
        </section>

        <section className="lp-closing">
          <img className="lp-collage" src={`${ART}/collage-close.webp`} alt="" loading="lazy" />
          <p className="lp-eyebrow" data-t="e6">(06 — GOOD FOOD IS CLOSER THAN YOU THINK)</p>
          <h2 className="lp-h2"><span data-t="l1">LET’S MAKE</span> <span data-t="l2">OUR</span> <span data-t="l3">NEIGHBOURHOODS</span> <span data-t="l4" className="lp-it red">TASTE BETTER.</span></h2>
          <p className="lp-text"><span data-t="lp1">Discover local food, support neighbourhood businesses and</span> <span data-t="lp2">bring more goodness to your everyday life with Sheplates.</span></p>
          <button type="button" className="lp-btn dark lp-explore" onClick={onLogin}><span data-t="ex">EXPLORE LOCAL FOOD</span><Arrow /></button>
          <button type="button" className="lp-link lp-join" onClick={onVendor}><span data-t="jn">JOIN AS A BUSINESS</span></button>
        </section>
      </main>

      <footer className="lp-foot">
        <img className="lp-foot-logo" src="/design/logo-sheplates.svg" alt="Sheplates" />
        <div className="lp-foot-col c1">
          <h4 data-t="fh1">Explore</h4>
          <button type="button" data-t="f11" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>Home</button>
          <button type="button" data-t="f12" onClick={onLogin}>Marketplace</button>
          <button type="button" data-t="f13" onClick={() => scrollTo("categories")}>Categories</button>
          <button type="button" data-t="f14" onClick={() => scrollTo("how")}>How It Works</button>
        </div>
        <div className="lp-foot-col c2">
          <h4 data-t="fh2">For Businesses</h4>
          <button type="button" data-t="f21" onClick={onVendor}>Become a Vendor</button>
          <button type="button" data-t="f22" onClick={() => scrollTo("vendors")}>Vendor Benefits</button>
        </div>
        <div className="lp-foot-col c3">
          <h4 data-t="fh3">Company</h4>
          <a data-t="f31" href={`${SITE}/about-us/`}>About Us</a>
          <a data-t="f32" href={`${SITE}/about-us/`}>Our Story</a>
          <button type="button" data-t="f33" onClick={() => soon("The blog")}>Blog</button>
          <a data-t="f34" href={`${SITE}/#contact`}>Contact Us</a>
        </div>
        <div className="lp-foot-col c4">
          <h4 data-t="fh4">Support</h4>
          <a data-t="f41" href={`${SITE}/#contact`}>Help Centre</a>
          <button type="button" data-t="f42" onClick={() => soon("The FAQ page")}>FAQs</button>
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
    </div>
  );
}
