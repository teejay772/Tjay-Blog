import {
  getPostBySlug,
  getPublishedIssue,
  listPublishedIssues,
} from "@/lib/store";
import { journalPdf } from "@/lib/journal-pdf";
import { slugify } from "@/lib/site";
import { storedPdfKey, storedPdfResponse } from "@/lib/pdf-storage";
function externalPdf(url: string) {
  try {
    if (new URL(url).protocol === "https:") return Response.redirect(url, 307);
  } catch {}
  return new Response("Invalid PDF address", { status: 400 });
}
export async function downloadResponse(kind: string, id: string) {
  if (!["article", "issue", "contents"].includes(kind))
    return new Response("Not found", { status: 404 });
  let filename: string, source: unknown, build: () => Promise<Buffer>;
  if (kind === "article") {
    const original = await getPostBySlug(id);
    if (!original || original.status !== "published" || !original.publishedAt)
      return new Response("Not found", { status: 404 });
    if (original.articlePdf) return externalPdf(original.articlePdf);
    const issues = await listPublishedIssues();
    const issue = issues.find((issue) =>
      issue.posts.some((post) => post.id === original.id),
    );
    const post =
      issue?.posts.find((post) => post.id === original.id) || original;
    // Every article uses the same single-column print template, built from the published article.
    // An individual article has its issue context, without the issue front matter.
    build = () => journalPdf([post], issue || undefined, false, true);
    source = { post, issue };
    filename = `${post.articleCode || "The-Abyss"}-${slugify(post.title)}.pdf`;
  } else {
    const issue = await getPublishedIssue(id);
    if (!issue) return new Response("Not found", { status: 404 });
    if (kind === "issue" && issue.fullIssuePdf)
      return externalPdf(issue.fullIssuePdf);
    build = () => journalPdf(issue.posts, issue, kind === "contents");
    source = issue;
    filename = `The-Abyss-Vol-${issue.volume}-No-${issue.number}-${issue.label.replace(/ /g, "-")}${kind === "contents" ? "-Contents" : ""}.pdf`;
  }
  filename = filename.replace(/[^a-zA-Z0-9_.-]/g, "-");
  return storedPdfResponse(storedPdfKey(kind, id, filename, source), filename, build);
}
