import { permanentRedirect } from "next/navigation";

/**
 * Search lives in the Articles page now: its search box filters that list.
 * Old links such as /search?q=creatine land on /articles?q=creatine.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  const query = (typeof q === "string" ? q : "").trim();
  permanentRedirect(query ? `/articles?q=${encodeURIComponent(query)}` : "/articles");
}
