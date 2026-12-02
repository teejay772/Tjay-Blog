import { Button } from "@/components/ui/button";

/** Downloads the article's print edition: the single-column A4 PDF made from the published article. */
export function ArticlePdfButton({ slug }: { slug: string }) {
  return (
    <Button asChild variant="outline" size="sm" className="print:hidden">
      <a href={`/articles/${slug}/download`} download>
        Download PDF
      </a>
    </Button>
  );
}
