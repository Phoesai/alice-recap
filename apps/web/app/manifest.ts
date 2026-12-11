import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "ALICE Recap",
    short_name: "ALICE",
    description: "Burmese and English video recap, voiceover and creator tools.",
    start_url: "/hub",
    scope: "/",
    display: "standalone",
    background_color: "#1A1A1A",
    theme_color: "#0248C1",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
  };
}
