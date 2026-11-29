import type { MetadataRoute } from "next";
import { articleIssueId, issuePath } from "@/lib/issues";
import type { Issue, PostMeta } from "@/lib/types";

/** Fixed public pages. Redirects, forms and the editor desk are left out. */
export const STATIC_SITEMAP_PATHS = [
  "/",
  "/issues",
  "/articles",
  "/about",
  "/newsletter",
  "/editorial-standards",
  "/corrections",
  "/contact",
];

export function staticSitemapEntries(base: string): MetadataRoute.Sitemap {
  return STATIC_SITEMAP_PATHS.map((path) => ({
    url: `${base}${path === "/" ? "" : path}`,
  }));
}

/**
 * Published articles and published issues. Topics are a filter on the
 * Articles page (/articles?topic=…), so they have no sitemap entries.
 */
export function contentSitemapEntries(
  base: string,
  posts: PostMeta[],
  issues: Issue[],
): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [];
  const published = posts.filter(
    (post) => post.status === "published" && post.publishedAt,
  );

  for (const post of published) {
    entries.push({
      url: `${base}/articles/${post.slug}`,
      lastModified: new Date(post.updatedAt || post.publishedAt!),
    });
  }

  for (const issue of issues.filter((item) => item.status === "published")) {
    const updated = published
      .filter((post) => articleIssueId(post) === issue.id)
      .map((post) => post.updatedAt)
      .sort()
      .at(-1);
    entries.push({
      url: `${base}${issuePath(issue)}`,
      ...(updated ? { lastModified: new Date(updated) } : {}),
    });
  }

  return entries;
}
