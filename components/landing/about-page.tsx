"use client";

import { Arrow, SiteFooter, SiteHeader, signInCustomer, signInVendor } from "./site-chrome";
import { Deco, Pic, T } from "./page-parts";

const VALUES = [0, 1, 2, 3] as const;
const STEPS = [0, 1, 2] as const;
const STATS = [1, 2, 3, 4] as const;

export function AboutPage() {
  return (
    <div className="lp pg">
      <SiteHeader active="about" />
      <main>
        <section data-s="ab-hero" className="pg-yellow">
          <Deco id="ab-dash1" />
          <p className="pg-eye pg-rust"><T id="ab-eyebrow" /></p>
          <h1 className="pg-h"><T id="ab-h1" /> <em><T id="ab-h1it" /></em></h1>
          <p className="pg-p"><T id="ab-lead" /></p>
          <button type="button" data-p="ab-story" className="lp-btn dark" onClick={() => document.getElementById("story")?.scrollIntoView({ behavior: "smooth" })}><T id="ab-story-t" /><Arrow /></button>
          <Pic id="ab-hero-photo" className="pg-photo" alt="A home cook serving a meal on banana leaves. Made with care, locally." />
          <p className="pg-cap"><T id="ab-cap" /></p>
        </section>

        <section data-s="ab-who" id="story" className="pg-cream">
          <Pic id="ab-who-photo" className="pg-photo pg-tall" alt="A baker at their shop counter. Real people, real passion." />
          <Deco id="ab-dash2" />
          <p className="pg-eye pg-orange"><T id="ab-who-ey" /></p>
          <h2 className="pg-h"><T id="ab-who-h" /> <em><T id="ab-who-it" /></em> <T id="ab-who-h2" /></h2>
          <p className="pg-p"><T id="ab-who-p1" /></p>
          <p className="pg-p"><T id="ab-who-p2" /></p>
          <Deco id="ab-goalbar" />
          <p className="pg-strong"><T id="ab-goal" /></p>
        </section>

        <section data-s="ab-journey" className="pg-green">
          <Deco id="ab-dash3" />
          <p className="pg-eye"><T id="ab-j-ey" /></p>
          <h2 className="pg-h"><T id="ab-j-h1" /> <T id="ab-j-h2" /> <b><T id="ab-j-h2y" /> <T id="ab-j-h3" /></b> <em><T id="ab-j-it" /></em></h2>
          <p className="pg-p"><T id="ab-j-p" /></p>
          <Deco id="ab-rail" />
          <ol className="pg-list">
            {STEPS.map((step) => (
              <li key={step}>
                <Pic id={`ab-dot${step}`} className="pg-dot" />
                <h3 className="pg-h3"><T id={`ab-s${step}t`} /></h3>
                <p className="pg-sub"><T id={`ab-s${step}s`} /></p>
                <p className="pg-p"><T id={`ab-s${step}b`} /></p>
              </li>
            ))}
          </ol>
          <ul className="pg-stats">
            {STATS.map((stat) => (
              <li key={stat} className={`c${stat}`}>
                <Deco id={`ab-c${stat}`} />
                <strong><T id={`ab-n${stat}`} /><T id={`ab-n${stat}p`} /></strong>
                <span><T id={`ab-n${stat}l`} /></span>
              </li>
            ))}
          </ul>
          <Deco id="ab-jrule" />
          <p className="pg-strong pg-center"><T id="ab-q1" /> <T id="ab-q2" /> <em><T id="ab-q2y" /> <T id="ab-q3y" /></em></p>
        </section>

        <section data-s="ab-values" className="pg-cream pg-center">
          <Deco id="ab-dash4" />
          <p className="pg-eye pg-rust"><T id="ab-v-ey" /></p>
          <h2 className="pg-h"><T id="ab-v-h" /> <em><T id="ab-v-it" /></em></h2>
          <p className="pg-p"><T id="ab-v-p" /></p>
          <Pic id="ab-30" className="pg-badge" alt="30 years of founder experience" />
          <ul className="pg-grid">
            {VALUES.map((value) => (
              <li key={value}>
                <Deco id={`ab-vr${value}`} />
                <Pic id={`ab-ico${value}`} className="pg-icon" />
                <h3 className="pg-h3"><T id={`ab-v${value}t`} /></h3>
                <p className="pg-p"><T id={`ab-v${value}b`} /></p>
              </li>
            ))}
          </ul>
        </section>

        <section data-s="ab-split" className="pg-split">
          <Pic id="ab-table" className="pg-bleed" alt="Friends sharing a South Indian meal. One table, many stories." />
          <div className="pg-half pg-red">
            <Deco id="ab-red" /><Deco id="ab-dash5" />
            <p className="pg-eye"><T id="ab-vis-ey" /></p>
            <h2 className="pg-h2"><T id="ab-vis1" /> <em><T id="ab-vis2" /></em> <T id="ab-vis3" /></h2>
          </div>
          <div className="pg-half pg-yellow">
            <Deco id="ab-yel" /><Deco id="ab-dash6" />
            <p className="pg-eye pg-rust"><T id="ab-mis-ey" /></p>
            <h2 className="pg-h2"><T id="ab-mis" /> <T id="ab-mis3" /> <em><T id="ab-mis3o" /> <T id="ab-mis4o" /></em> <T id="ab-mis4" /></h2>
          </div>
        </section>

        <section data-s="ab-founders" id="team" className="pg-cream">
          <Deco id="ab-dash7" />
          <p className="pg-eye pg-rust"><T id="ab-f-ey" /></p>
          <h2 className="pg-h"><T id="ab-f-h" /> <em className="pg-rust"><T id="ab-f-it" /></em></h2>
          <p className="pg-p"><T id="ab-f-p" /></p>
          <Deco id="ab-fr0" />
          <article className="pg-person">
            <Pic id="ab-vetri" className="pg-portrait" alt="Vetri" />
            <h3 className="pg-h2"><T id="ab-vn" /></h3>
            <p className="pg-sub pg-rust"><T id="ab-vr" /></p>
            <Deco id="ab-fr1" />
            <p className="pg-strong"><T id="ab-vb" /></p>
            <ul className="pg-bullets">
              {([0, 1, 2, 3] as const).map((row) => <li key={row}><Pic id={`ab-va${row}`} className="pg-tick" /><T id={`ab-vl${row}`} /><Deco id={`ab-vs${row}`} /></li>)}
            </ul>
            <p className="pg-p"><T id="ab-vp" /></p>
          </article>
          <article className="pg-person">
            <Pic id="ab-ashwin" className="pg-portrait" alt="Ashwin" />
            <h3 className="pg-h2"><T id="ab-an" /></h3>
            <p className="pg-sub pg-rust"><T id="ab-ar" /></p>
            <Deco id="ab-fr2" />
            <p className="pg-strong"><T id="ab-ab" /></p>
            <ul className="pg-bullets">
              {STEPS.map((row) => <li key={row}><Pic id={`ab-aa${row}`} className="pg-tick" /><T id={`ab-al${row}`} /><Deco id={`ab-as${row}`} /></li>)}
            </ul>
            <p className="pg-p"><T id="ab-ap" /></p>
          </article>
        </section>

        <section data-s="ab-impact" className="pg-yellow">
          <Pic id="ab-market" className="pg-photo pg-tall" alt="A vendor handing greens to a customer. Growing together." />
          <Deco id="ab-dash8" />
          <p className="pg-eye pg-rust"><T id="ab-i-ey" /></p>
          <h2 className="pg-h2"><T id="ab-i-h" /> <em><T id="ab-i-it" /></em></h2>
          <p className="pg-p"><T id="ab-i-p" /></p>
          <Pic id="ab-star" className="pg-tick" />
          <p className="pg-p">
            <span data-t="ab-i-s1-0">Sheplates’ pilot success earned a place in the <b>StartUpTN Social Impact Accelerator</b> </span>
            <span data-t="ab-i-s2-0"><b>Program</b>—an important milestone in our journey. </span>
          </p>
        </section>

        <section data-s="ab-cta" className="pg-cream pg-center">
          <Deco id="ab-dash9" />
          <p className="pg-eye"><T id="ab-c-ey" /></p>
          <h2 className="pg-h"><T id="ab-c-h1" /> <T id="ab-c-h2" /> <em className="pg-gold"><T id="ab-c-it" /></em></h2>
          <p className="pg-p"><T id="ab-c-p" /></p>
          <button type="button" data-p="ab-explore" className="lp-btn dark" onClick={signInCustomer}><T id="ab-explore-t" /><Arrow /></button>
          <button type="button" data-p="ab-join" className="lp-link" onClick={signInVendor}><T id="ab-join-t" /></button>
        </section>
      </main>
      <SiteFooter active="about" />
    </div>
  );
}
