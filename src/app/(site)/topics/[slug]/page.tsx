import { permanentRedirect } from "next/navigation";

/**
 * Topics are a filter on the Articles page, not pages of their own. Old links
 * and search results for /topics/peptides land on /articles?topic=peptides.
 */
export default async function TopicPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  permanentRedirect(`/articles?topic=${encodeURIComponent(slug)}`);
}
