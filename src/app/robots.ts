import type { MetadataRoute } from "next";
import { publicationUrl } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // The editor desk, internal endpoints, pages with nothing to index, and the PDF
      // downloads, which crawlers would otherwise fetch again and again.
      disallow: [
        "/admin",
        "/api/cron",
        "/api/upload",
        "/api/download/",
        "/articles/*/download",
        "/issues/*/download",
        "/search",
        "/unsubscribe",
      ],
    },
    sitemap: `${publicationUrl()}/sitemap.xml`,
  };
}
