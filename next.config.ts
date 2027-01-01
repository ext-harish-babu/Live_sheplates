import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Form uploads (vendor documents, signed agreements, certificates) pass through this limit. The default is 1 MB,
    // which rejected ordinary documents with "Payload Too Large". 50 MB matches what the web server in front allows.
    serverActions: { bodySizeLimit: "50mb" },
  },
};

export default nextConfig;
