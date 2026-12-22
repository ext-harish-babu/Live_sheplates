import type { Metadata } from "next";
import { AboutPage } from "@/components/landing/about-page";

export const metadata: Metadata = { title: "About us | Sheplates", description: "Who we are and how Sheplates began." };

export default function Page() {
  return <AboutPage />;
}
