"use client";

import type { FormEvent } from "react";
import { Toaster, toast } from "sonner";
import { Arrow, SiteFooter, SiteHeader, signInCustomer, signInVendor } from "./site-chrome";
import { Deco, Pic, T } from "./page-parts";

const EMAIL = "contact@sheplates.com";
const PHONE = "+919600037836";
const MAP = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent("273/1 Main Road, Moongilpatti, Dindigul, Tamil Nadu 624802");

// There is no server inbox for visitors who are not signed in, so the form opens their own email app.
function send(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const value = (name: string) => String(data.get(name) ?? "").trim();
  const body = [value("message"), "", value("name"), value("email"), value("phone")].join("\n").trim();
  window.location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(value("subject"))}&body=${encodeURIComponent(body)}`;
  toast(`Your email app should open with the message ready. If it does not, write to ${EMAIL}.`, { duration: 9000 });
}

export function ContactPage() {
  return (
    <div className="lp pg">
      <Toaster position="top-center" />
      <SiteHeader active="contact" />
      <main>
        <section data-s="ct-hero" className="pg-sun">
          <Deco id="ct-dash1" />
          <p className="pg-eye"><T id="ct-ey1" /><T id="ct-slash" /><T id="ct-ey2" /></p>
          <h1 className="pg-h pg-manrope"><T id="ct-h1" /> <em className="pg-brick"><T id="ct-h1it" /></em></h1>
          <p className="pg-p"><T id="ct-lead" /></p>
          <Pic id="ct-collage" className="pg-photo" alt="Fresh ingredients and South Indian dishes" />
        </section>

        <section data-s="ct-touch" className="pg-cream">
          <Deco id="ct-dash2" />
          <p className="pg-eye"><T id="ct-t-ey" /></p>
          <h2 className="pg-h2 pg-manrope"><T id="ct-t-h" /> <em className="pg-brick"><T id="ct-t-it" /></em></h2>
          <p className="pg-p"><T id="ct-t-p" /></p>
          <form className="pg-form" onSubmit={send}>
            <label htmlFor="ct-name"><T id="ct-l-name" /></label>
            <input id="ct-name" name="name" data-p="ct-name" autoComplete="name" placeholder="Your full name" required />
            <label htmlFor="ct-email"><T id="ct-l-email" /></label>
            <input id="ct-email" name="email" type="email" data-p="ct-email" autoComplete="email" placeholder="you@example.com" required />
            <label htmlFor="ct-phone"><T id="ct-l-phone" /><T id="ct-l-opt" /></label>
            <input id="ct-phone" name="phone" type="tel" data-p="ct-phone" autoComplete="tel" placeholder="Your phone number" />
            <label htmlFor="ct-subject"><T id="ct-l-subject" /></label>
            <input id="ct-subject" name="subject" data-p="ct-subject" placeholder="What’s it about?" required />
            <label htmlFor="ct-message"><T id="ct-l-message" /></label>
            <textarea id="ct-message" name="message" data-p="ct-message" placeholder="Tell us what's on your mind..." required />
            <button type="submit" data-p="ct-send" className="lp-btn dark"><T id="ct-send-t" /><Arrow /></button>
          </form>
          <Deco id="ct-vr" />
          <Deco id="ct-dash3" />
          <p className="pg-eye"><T id="ct-c-ey" /></p>
          <h2 className="pg-h2 pg-manrope"><T id="ct-c-h" /> <em className="pg-brick"><T id="ct-c-it" /></em></h2>
          <p className="pg-p"><T id="ct-c-p" /></p>
          <Deco id="ct-r0" /><Deco id="ct-r1" /><Deco id="ct-r2" /><Deco id="ct-r3" />
          <address className="pg-contacts">
            <div><Pic id="ct-i-loc" className="pg-tick" /><h3 className="pg-h3"><T id="ct-loc-t" /></h3><p className="pg-p"><T id="ct-loc-p" /></p></div>
            <div><Pic id="ct-i-mail" className="pg-tick" /><h3 className="pg-h3"><T id="ct-mail-t" /></h3><p className="pg-p"><a href={`mailto:${EMAIL}`}><T id="ct-mail-p" /></a></p></div>
            <div><Pic id="ct-i-tel" className="pg-tick" /><h3 className="pg-h3"><T id="ct-tel-t" /></h3><p className="pg-p"><a href={`tel:${PHONE}`}><T id="ct-tel-p" /></a></p></div>
          </address>
          <Deco id="ct-mid" />
          <Deco id="ct-dash4" />
          <p className="pg-eye"><T id="ct-f-ey" /></p>
          <h2 className="pg-h2 pg-manrope"><T id="ct-f-h" /> <em className="pg-brick"><T id="ct-f-it" /></em></h2>
          <p className="pg-p"><T id="ct-f-p" /></p>
          <a data-p="ct-maps" className="lp-link" href={MAP} target="_blank" rel="noreferrer"><T id="ct-maps-t" /></a>
          <a className="pg-map" href={MAP} target="_blank" rel="noreferrer" aria-label="Open our location in Google Maps"><Pic id="ct-map" className="pg-photo" alt="Map of our location near Dindigul" /></a>
        </section>

        <section data-s="ct-stay" className="pg-sun2">
          <Deco id="ct-dash5" />
          <p className="pg-eye"><T id="ct-s-ey" /></p>
          <h2 className="pg-h2 pg-manrope"><T id="ct-s-h" /> <em className="pg-brick"><T id="ct-s-it" /></em></h2>
          <p className="pg-p"><T id="ct-s-p" /></p>
          <button type="button" data-p="ct-food-btn" className="lp-btn dark" onClick={signInCustomer}><T id="ct-food-btn-t" /><Arrow /></button>
          <button type="button" data-p="ct-join" className="lp-link" onClick={signInVendor}><T id="ct-join-t" /></button>
          <Pic id="ct-food" className="pg-photo" />
        </section>
      </main>
      <SiteFooter active="contact" />
    </div>
  );
}
