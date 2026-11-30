import type { Metadata } from "next";
import Link from "next/link";
import { Container, Kicker } from "@/components/site/layout";
import { CITATIONS_BY_SLUG } from "@/lib/citations";
import { issueCoverImage } from "@/lib/issue-cover";
import { listPublishedIssues, listPublishedPosts, listTopics, searchPosts } from "@/lib/store";
import type { Post } from "@/lib/types";

type PublishedIssue = Awaited<ReturnType<typeof listPublishedIssues>>[number];

export const metadata: Metadata = {
  title: "Articles",
  description: "Every published piece from The Abyss, newest first, each with its short answer.",
};

function shortDate(iso: string | null) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}

/**
 * The article's short answer: the one written for this page in the admin, or
 * else the first two sentences of "What this means for you" in At a glance.
 */
function shortAnswer(post: Post) {
  if (post.shortAnswer?.trim()) return post.shortAnswer.trim();
  const section = post.abstract?.find((item) => /means for you/i.test(item.label));
  const text = section?.text?.trim();
  if (!text) return null;
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s+|$)/g) ?? [text];
  return sentences.slice(0, 2).join("").trim();
}

/**
 * The picture beside an article: its own cover image when one is set in the
 * admin page, otherwise the issue cover, but only for the issue's lead article,
 * because the cover photo is chosen for that article.
 */
function pictureFor(post: Post, issues: PublishedIssue[]) {
  if (post.coverImage) return post.coverImage;
  const issue = issues.find((item) => item.posts.some((member) => member.id === post.id));
  if (!issue) return null;
  const lead = [...issue.posts].sort(
    (a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER),
  )[0];
  return lead?.id === post.id ? issueCoverImage(issue) : null;
}

export default async function ArticlesPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string | string[]; q?: string | string[] }>;
}) {
  const { topic: requestedTopic, q } = await searchParams;
  const query = (typeof q === "string" ? q : "").trim();
  const [unsorted, topics, issues, matches] = await Promise.all([
    listPublishedPosts(),
    listTopics(),
    listPublishedIssues(),
    // Same full-text search the old Search page used: titles, excerpts, tags and the article text.
    query ? searchPosts(query) : Promise.resolve(null),
  ]);
  // Newest first, whatever order the store returns and whichever piece is featured.
  const posts = [...unsorted].sort(
    (a, b) => Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? ""),
  );
  const topicName = Object.fromEntries(topics.map((topic) => [topic.slug, topic.name]));
  // Only topics that have at least one published article, so no link leads to an empty page.
  const usedTopics = topics
    .map((topic) => ({
      ...topic,
      count: posts.filter((post) => post.topic === topic.slug).length,
    }))
    .filter((topic) => topic.count > 0);
  // A topic chip filters this same list (/articles?topic=peptides); an unknown topic shows everything.
  const activeTopic = usedTopics.find((topic) => topic.slug === requestedTopic);
  // The search box filters the same list too, within the chosen topic if there is one.
  const matchIds = matches ? new Set(matches.map((post) => post.id)) : null;
  const shown = posts.filter(
    (post) =>
      (!activeTopic || post.topic === activeTopic.slug) && (!matchIds || matchIds.has(post.id)),
  );

  return (
    <Container className="articles-index py-12 sm:py-16">
      <Kicker>The journal</Kicker>
      <h1 className="mt-3 font-serif text-4xl tracking-tight text-[var(--navy)] sm:text-6xl">
        Articles
      </h1>

      <div className="articles-toolbar">
        <nav aria-label="Topics" className="articles-chips">
          <Link href="/articles" scroll={false} aria-current={activeTopic ? undefined : "page"}>
            All <span>{posts.length}</span>
          </Link>
          {usedTopics.map((topic) => (
            <Link
              key={topic.slug}
              href={`/articles?topic=${topic.slug}`}
              scroll={false}
              aria-current={activeTopic?.slug === topic.slug ? "page" : undefined}
            >
              {topic.name} <span>{topic.count}</span>
            </Link>
          ))}
        </nav>
        <form action="/articles" role="search" className="articles-search">
          {activeTopic ? <input type="hidden" name="topic" value={activeTopic.slug} /> : null}
          <label htmlFor="articles-q" className="sr-only">
            Search articles
          </label>
          <input
            id="articles-q"
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search articles"
          />
          <button type="submit">Search</button>
        </form>
      </div>

      <div className="articles-rule" />

      {query ? (
        <p className="articles-results">
          {shown.length} {shown.length === 1 ? "article" : "articles"} for “{query}”
          {activeTopic ? ` in ${activeTopic.name}` : ""}
          <Link href={activeTopic ? `/articles?topic=${activeTopic.slug}` : "/articles"} scroll={false}>
            Clear search
          </Link>
        </p>
      ) : null}

      {shown.length === 0 ? (
        <p className="mt-12 text-muted-foreground">
          {query ? "No article matches that search." : "No published pieces yet."}
        </p>
      ) : (
        <ol className="articles-answers">
          {shown.map((post) => {
            const answer = shortAnswer(post);
            const picture = pictureFor(post, issues);
            const referenceCount =
              post.references?.length || CITATIONS_BY_SLUG[post.slug]?.length || 0;
            const href = `/articles/${post.slug}`;
            return (
              <li key={post.id} className={picture ? "has-picture" : undefined}>
                <Kicker className="articles-answers-kicker">
                  {[post.articleType, topicName[post.topic] ?? post.topic, post.articleCode]
                    .filter(Boolean)
                    .join(" · ")}
                </Kicker>
                {/* The title sits outside the answer column, so a long title stays on one line; the picture spans from the title to the answer box. */}
                <h2 className="articles-answers-heading">
                  <Link href={href} className="articles-answers-title">
                    {post.title}
                  </Link>
                </h2>
                <div className="articles-answers-main">
                  {answer ? (
                    <div className="articles-answers-box">
                      <p className="articles-answers-label">The short answer</p>
                      <p>{answer}</p>
                    </div>
                  ) : (
                    <p className="articles-answers-excerpt">{post.excerpt}</p>
                  )}
                </div>
                <div className="articles-answers-meta">
                    <span>
                      {[
                        shortDate(post.publishedAt),
                        `${post.readingTime} min read`,
                        referenceCount ? `${referenceCount} references` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <Link href={href} className="articles-answers-read" aria-label={`Read the full article: ${post.title}`}>
                      Read the full article ›
                    </Link>
                </div>
                {picture ? (
                  <Link href={href} className="articles-answers-picture" aria-hidden="true" tabIndex={-1}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={picture} alt="" loading="lazy" decoding="async" />
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </Container>
  );
}
