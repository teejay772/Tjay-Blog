import { issueCoverImage } from "@/lib/issue-cover";
import type { Issue, PostMeta } from "@/lib/types";

/** A published issue with the articles in it, as listPublishedIssues returns it. */
type IssueWithPosts = Issue & { posts: Pick<PostMeta, "id" | "sequence">[] };

/**
 * The article's short answer: the one written for it in the admin page, or
 * else the first two sentences of "What this means for you" in At a glance.
 * Used on the Articles page, in Read next and on the Newsletter page.
 */
export function shortAnswer(post: Pick<PostMeta, "shortAnswer" | "abstract">) {
  if (post.shortAnswer?.trim()) return post.shortAnswer.trim();
  const section = post.abstract?.find((item) => /means for you/i.test(item.label));
  const text = section?.text?.trim();
  if (!text) return null;
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s+|$)/g) ?? [text];
  return sentences.slice(0, 2).join("").trim();
}

/**
 * The picture shown with an article: its own cover image when one is set in
 * the admin page, otherwise the issue cover, but only for the issue's lead
 * article, because the cover photo is chosen for that article.
 */
export function articlePicture(post: Pick<PostMeta, "id" | "coverImage">, issues: IssueWithPosts[]) {
  if (post.coverImage) return post.coverImage;
  const issue = issues.find((item) => item.posts.some((member) => member.id === post.id));
  if (!issue) return null;
  const lead = [...issue.posts].sort(
    (a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER),
  )[0];
  return lead?.id === post.id ? issueCoverImage(issue) : null;
}
