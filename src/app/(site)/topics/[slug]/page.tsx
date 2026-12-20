import { permanentRedirect } from "next/navigation";

/**
 * Topics are a filter on the Articles page, not pages of their own. Old links
 * and search results for /topics/peptides land on /articles?topic=peptides.
 */
// An empty list means no page is built ahead of time: each one is built on its first
// visit, then kept and refreshed like the rest of the site (see app/(site)/layout.tsx).
export async function generateStaticParams() {
  return [];
}

export default async function TopicPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  permanentRedirect(`/articles?topic=${encodeURIComponent(slug)}`);
}
