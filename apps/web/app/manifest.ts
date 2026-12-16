import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/studio",
    name: "ALICE Recap Studio",
    short_name: "ALICE Recap",
    description: "Burmese and English video recap, subtitles, and creator tools.",
    start_url: "/studio",
    scope: "/",
    display: "standalone",
    background_color: "#0b0d12",
    theme_color: "#e11d48",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
