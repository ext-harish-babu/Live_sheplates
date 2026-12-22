"use client";

import { useState } from "react";
import { Toaster, toast } from "sonner";
import { Arrow, SiteFooter, SiteHeader, signInCustomer, signInVendor } from "./site-chrome";
import { Deco, Pic, T } from "./page-parts";

const ADVANTAGES = [0, 1, 2] as const;
const CARDS = [["home", "01"], ["meat", "02"], ["grocery", "03"], ["dairy", "04"]] as const;
const ANSWERS = ["bl-f0a", "bl-f1a", "bl-f2a"] as const;

function allowLocation() {
  if (!navigator.geolocation) return signInCustomer();
  navigator.geolocation.getCurrentPosition(
    () => signInCustomer(),
    () => toast("Location was not shared. You can still sign in and choose your area."),
  );
}

export function BlogPage() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="lp pg">
      <Toaster position="top-center" />
      <SiteHeader active="blog" />
      <main>
        <section data-s="bl-hero" className="pg-yellow">
          <Deco id="bl-dash1" />
          <p className="pg-eye"><T id="bl-ey" /></p>
          <h1 className="pg-h"><T id="bl-h1a" /> <T id="bl-h1b" /> <em><T id="bl-h1v" /></em> <T id="bl-h1c" /> <T id="bl-h1d" /></h1>
          <p className="pg-p"><T id="bl-lead" /></p>
          <button type="button" data-p="bl-explore" className="lp-btn dark" onClick={signInCustomer}><T id="bl-explore-t" /><Arrow /></button>
          <button type="button" data-p="bl-join" className="lp-link" onClick={signInVendor}><T id="bl-join-t" /></button>
          <Deco id="bl-hr" /><Deco id="bl-hr2" />
          <Pic id="bl-pin" className="pg-icon" />
          <p className="pg-h3"><T id="bl-live" /></p>
          <p className="pg-p"><T id="bl-livep" /></p>
          <div className="pg-stack left">
            <Pic id="bl-photo" className="pg-photo" alt="A home cook garnishing a meal. 12 vendors active near you." />
            <Pic id="bl-badge" className="pg-badge" alt="Local goodness" />
          </div>
        </section>

        <section data-s="bl-near" className="pg-cream">
          <Pic id="bl-map" className="pg-photo" alt="Map showing Meena's Home Kitchen 1.2 km away" />
          <Deco id="bl-dash2" />
          <p className="pg-eye pg-orange"><T id="bl-n-ey" /></p>
          <h2 className="pg-h2"><T id="bl-n-h" /> <em><T id="bl-n-it" /></em></h2>
          <p className="pg-p"><T id="bl-n-p" /></p>
          <Deco id="bl-r1" />
          <Pic id="bl-pin2" className="pg-tick" />
          <p className="pg-h3"><T id="bl-loc" /></p>
          <p className="pg-p"><T id="bl-locp" /></p>
          <Deco id="bl-r2" />
          <button type="button" data-p="bl-allow" className="lp-btn dark" onClick={allowLocation}><T id="bl-allow-t" /><Arrow /></button>
        </section>

        <section data-s="bl-adv" className="pg-green pg-center">
          <Deco id="bl-dash3" />
          <p className="pg-eye pg-gold"><T id="bl-a-ey" /></p>
          <h2 className="pg-h2"><T id="bl-a-h1" /> <T id="bl-a-h2" /> <em><T id="bl-a-it" /></em></h2>
          <p className="pg-p"><T id="bl-a-p" /></p>
          <Deco id="bl-v1" /><Deco id="bl-v2" />
          <ul className="pg-grid">
            {ADVANTAGES.map((item) => (
              <li key={item}>
                <Pic id={`bl-ai${item}`} className="pg-icon" />
                <span className="pg-num" aria-hidden="true"><T id={`bl-an${item}`} /></span>
                <h3 className="pg-h3"><T id={`bl-at${item}`} /></h3>
                <p className="pg-p"><T id={`bl-ab${item}`} /></p>
              </li>
            ))}
          </ul>
        </section>

        <section data-s="bl-kit" className="pg-cream">
          <Deco id="bl-dash4" />
          <p className="pg-eye pg-orange"><T id="bl-k-ey" /></p>
          <h2 className="pg-h2"><T id="bl-k-h" /> <T id="bl-k-to" /> <em><T id="bl-k-it" /></em></h2>
          <p className="pg-p"><T id="bl-k-p" /></p>
          <ul className="pg-cards">
            {CARDS.map(([card, number]) => (
              <li key={card}>
                <Pic id={`bl-${card}`} className="pg-photo" alt={number} />
                <h3 className="pg-h3"><T id={`bl-${card}-t`} /></h3>
                <p className="pg-p"><T id={`bl-${card}-b`} /></p>
                <button type="button" data-p={`bl-${card}-go`} className="pg-go" aria-label="Sign in to explore" onClick={signInCustomer}><img src={`/design/site/bl-${card}-go.webp`} alt="" /></button>
              </li>
            ))}
          </ul>
        </section>

        <section data-s="bl-steps" id="steps" className="pg-yellow pg-center">
          <Deco id="bl-dash5" />
          <p className="pg-eye pg-orange"><T id="bl-s-ey" /></p>
          <h2 className="pg-h2"><T id="bl-s-h" /> <em><T id="bl-s-it" /></em></h2>
          <p className="pg-p"><T id="bl-s-p" /></p>
          <Pic id="bl-phones" className="pg-photo" alt="Allow location, browse vendors nearby, order confirmed" />
          <ol className="pg-grid">
            {ADVANTAGES.map((step) => (
              <li key={step}><h3 className="pg-h3"><T id={`bl-s${step}t`} /></h3><p className="pg-p"><T id={`bl-s${step}b`} /></p></li>
            ))}
          </ol>
        </section>

        <section data-s="bl-love" className="pg-red">
          <div className="pg-stack right">
            <Pic id="bl-cook" className="pg-photo" alt="A home chef cooking" />
            <Pic id="bl-love-badge" className="pg-badge" alt="Made with love" />
          </div>
          <Deco id="bl-dash6" />
          <p className="pg-eye pg-gold"><T id="bl-l-ey" /></p>
          <h2 className="pg-h2"><T id="bl-l-h" /> <em><T id="bl-l-it" /></em></h2>
          <Pic id="bl-quote" className="pg-tick" />
          <blockquote className="pg-quote"><T id="bl-l-q" /> <em><T id="bl-l-q4" /></em></blockquote>
          <Pic id="bl-avatar" className="pg-icon" />
          <p className="pg-h3"><T id="bl-l-n" /></p>
          <p className="pg-p"><T id="bl-l-r" /></p>
          <Pic id="bl-pager" className="pg-pager" />
        </section>

        <section data-s="bl-faq" id="faqs" className="pg-cream">
          <Deco id="bl-dash7" />
          <p className="pg-eye pg-orange"><T id="bl-q-ey" /></p>
          <h2 className="pg-h2"><T id="bl-q-h" /> <em><T id="bl-q-it" /></em></h2>
          <p className="pg-p"><T id="bl-q-p" /></p>
          <Pic id="bl-salad" className="pg-photo" alt="A fresh salad bowl. Fresh answers." />
          <ul className="pg-faq">
            {ANSWERS.map((answer, index) => (
              <li key={answer} className={open === index ? "open" : ""}>
                <button type="button" aria-expanded={open === index} onClick={() => setOpen(open === index ? null : index)}>
                  <span className="pg-faq-n"><T id={`bl-f${index as 0 | 1 | 2}n`} /></span>
                  <span className="pg-faq-q"><T id={`bl-f${index as 0 | 1 | 2}q`} /></span>
                  <span className="pg-faq-mark" aria-hidden="true">{open === index ? "−" : "+"}</span>
                </button>
                {open === index && <p className="pg-p"><T id={answer} as="bl-f0a" /></p>}
              </li>
            ))}
          </ul>
        </section>

        <section data-s="bl-cta" className="pg-glow pg-center">
          <Pic id="bl-plate" className="pg-side" />
          <Pic id="bl-shelf" className="pg-side" />
          <Deco id="bl-dash8" />
          <p className="pg-eye"><T id="bl-c-ey" /></p>
          <h2 className="pg-h2"><T id="bl-c-h1" /> <T id="bl-c-h2" /> <em><T id="bl-c-it" /></em> <T id="bl-c-h3" /></h2>
          <p className="pg-p"><T id="bl-c-p" /></p>
          <button type="button" data-p="bl-food" className="lp-btn dark" onClick={signInCustomer}><T id="bl-food-t" /><Arrow /></button>
          <button type="button" data-p="bl-join2" className="lp-link" onClick={signInVendor}><T id="bl-join2-t" /></button>
        </section>
      </main>
      <SiteFooter active="blog" />
    </div>
  );
}
