import type { Metadata } from "next";
import { ContactPage } from "@/components/landing/contact-page";

export const metadata: Metadata = { title: "Contact us | Sheplates", description: "Talk to the Sheplates team." };

export default function Page() {
  return <ContactPage />;
}
