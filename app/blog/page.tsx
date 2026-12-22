import type { Metadata } from "next";
import { BlogPage } from "@/components/landing/blog-page";

export const metadata: Metadata = { title: "Blog | Sheplates", description: "Find local food vendors and homemade meals near you." };

export default function Page() {
  return <BlogPage />;
}
