import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArticleBody } from "@/components/article/ArticleBody";
import { ArticleAtAGlance } from "@/components/article/ArticleFeatures";
import { ArticleDiscussion } from "@/components/article/ArticleDiscussion";
import { articleFeatures } from "@/lib/article-features";
import { ArticleNavigation } from "@/components/article/ArticleNavigation";
import { SourceList } from "@/components/article/SourceList";
import { Container, Kicker } from "@/components/site/layout";
import { ShareActions } from "@/components/site/ShareActions";
import { SubscribeForm } from "@/components/site/SubscribeForm";
import { CITATIONS_BY_SLUG } from "@/lib/citations";
import { extractHeadings } from "@/lib/headings";
import { ARTICLE_CARD_SIZE } from "@/lib/article-card";
import { FEED_PATH, authorJsonLd, publicationUrl, site } from "@/lib/site";
import { getPostBySlug, listPostMeta, listPublishedIssues, listTopics } from "@/lib/store";
import { articlePicture, shortAnswer } from "@/lib/article-summary";
import { FigureViewer } from "@/components/article/FigureViewer";
import { ContentsTracker } from "@/components/article/ContentsTracker";
import { issuePath } from "@/lib/issues";

type Props = { params: Promise<{ slug: string }> };

function shortDate(iso: string | null) {
  if (!iso) return "Unpublished";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}

// An empty list means no page is built ahead of time: each one is built on its first
// visit, then kept and refreshed like the rest of the site (see app/(site)/layout.tsx).
export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPostBySlug(slug);
  if (!post || post.status !== "published" || !post.publishedAt) return {};
  const title = post.seoTitle || post.title;
  const description = post.seoDescription || post.excerpt;
  // Each article has its own link-preview image, drawn from its title.
  const card = { url: `/api/article-card/${post.slug}`, ...ARTICLE_CARD_SIZE, alt: post.title };
  return {
    title,
    description,
    authors: [{ name: post.author }],
    alternates: {
      canonical: `/articles/${post.slug}`,
      types: { "application/rss+xml": FEED_PATH },
    },
    openGraph: {
      type: "article",
      siteName: site.name,
      title,
      description,
      url: `/articles/${post.slug}`,
      publishedTime: post.publishedAt || undefined,
      modifiedTime: post.updatedAt,
      authors: [post.author],
      images: [card],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [card],
    },
  };
}

export default async function ArticlePage({ params }: Props) {
  const { slug } = await params;
  const original = await getPostBySlug(slug);
  if (!original || original.status !== "published" || !original.publishedAt) notFound();

  const [issues, allPosts, topics] = await Promise.all([
    listPublishedIssues(),
    listPostMeta(),
    listTopics(),
  ]);
  const issue = issues.find((item) =>
    item.posts.some((post) => post.id === original.id),
  );
  // "Keep reading": the newest article on the same topic first, then the newest other
  // article, so a reader stays on the subject they chose. Each card says why it is there.
  const others = allPosts
    .filter((item) => item.status === "published" && item.publishedAt && item.id !== original.id)
    .sort((a, b) => Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? ""));
  const sameTopic = others.find((item) => item.topic === original.topic);
  const topicName = topics.find((topic) => topic.slug === original.topic)?.name;
  const picked = sameTopic ? [sameTopic, ...others.filter((item) => item !== sameTopic)] : others;
  const readNext = picked.slice(0, 2).map((post) => ({
    post,
    reason:
      post === sameTopic
        ? `Also in ${topicName ?? "this topic"}`
        : post === others[0]
          ? "Newest article"
          : "More from the journal",
    picture: articlePicture(post, issues),
    answer: shortAnswer(post),
  }));
  const post = issue?.posts.find((item) => item.id === original.id) || original;
  const references = post.references ?? CITATIONS_BY_SLUG[slug] ?? [];
  const features = articleFeatures(post);
  const headings = extractHeadings(post.content);

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: post.title,
    description: post.excerpt,
    identifier: post.articleCode,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    image: `${publicationUrl()}/api/article-card/${slug}`,
    author: authorJsonLd(post.author),
    publisher: {
      "@type": "Organization",
      name: site.name,
      url: publicationUrl(),
      logo: { "@type": "ImageObject", url: `${publicationUrl()}/brand/abyss-logo.png` },
    },
    mainEntityOfPage: `${publicationUrl()}/articles/${slug}`,
    isPartOf: issue
      ? {
          "@type": "PublicationIssue",
          issueNumber: issue.number,
          isPartOf: {
            "@type": "PublicationVolume",
            volumeNumber: issue.volume,
          },
        }
      : undefined,
    citation: references.map((ref) => ref.url).filter(Boolean),
  };

  return (
    <article className="journal-article">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />
      <Container className="article-container">
        {issue ? (
          <p className="article-breadcrumb">
            <Link href={issuePath(issue)}>
              Vol. {issue.volume} | No. {issue.number} · {issue.label}
            </Link>
          </p>
        ) : null}

        <header className="journal-article-heading">
          <Kicker>{post.articleType || "Research Article"}</Kicker>
          <h1>{post.title}</h1>
          <p className="article-deck">{post.excerpt}</p>
          <div className="article-meta-row">
            <div className="article-byline">
              <p className="article-author">{post.author}</p>
              <p>
                Published{" "}
                <time dateTime={post.publishedAt || undefined}>
                  {shortDate(post.publishedAt)}
                </time>
                {post.articleCode ? ` · ${post.articleCode}` : ""} · {post.readingTime} min read
              </p>
            </div>
            <ShareActions slug={post.slug} />
          </div>
        </header>

        <div className="journal-article-grid">
          <div className="article-reading-column">
            <details className="article-mobile-contents print:hidden">
              <summary>
                <span className="article-mobile-contents-label">
                  In this article · {headings.length}{" "}
                  {headings.length === 1 ? "section" : "sections"}
                </span>
              </summary>
              <ArticleNavigation headings={headings} hasSources={references.length > 0} />
            </details>

            <ArticleAtAGlance summary={features.atAGlance} abstract={post.abstract} />

            <ArticleBody
              content={post.content}
              citationIds={references.map((reference) => reference.id)}
              evidenceLadder={features.evidenceLadder}
            />
            <SourceList citations={references} />

            {readNext.length > 0 && (
              <section className="article-read-next print:hidden" aria-labelledby="read-next">
                <div className="article-read-next-head">
                  <h2 id="read-next">Keep reading</h2>
                  <Link href="/articles" className="article-read-next-all">
                    All articles ›
                  </Link>
                </div>
                <ol>
                  {readNext.map(({ post: item, reason, picture, answer }) => {
                    const href = `/articles/${item.slug}`;
                    return (
                      <li key={item.id}>
                        {/* Always present, navy when there is no picture, so both cards keep the same rows. */}
                        <Link href={href} className="article-read-next-picture" aria-hidden="true" tabIndex={-1}>
                          {picture ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={picture} alt="" loading="lazy" decoding="async" />
                          ) : null}
                        </Link>
                        <p className="article-read-next-why">{reason}</p>
                        <Kicker>{[item.articleType, item.articleCode].filter(Boolean).join(" · ")}</Kicker>
                        <h3>
                          <Link href={href}>{item.title}</Link>
                        </h3>
                        {answer ? (
                          <div className="article-read-next-answer">
                            <p className="article-read-next-label">The short answer</p>
                            <p>{answer}</p>
                          </div>
                        ) : (
                          <p className="article-read-next-excerpt">{item.excerpt}</p>
                        )}
                        <Link href={href} className="article-read-next-read" aria-label={`Read the full article: ${item.title}`}>
                          Read the full article ›
                        </Link>
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}

            <section className="article-end-newsletter print:hidden" aria-labelledby="end-newsletter">
              <h2 id="end-newsletter">Get the next article the day it is published.</h2>
              <p>One issue a month. Two articles. Free. Unsubscribe anytime.</p>
              <SubscribeForm showLabel inverse />
            </section>

            <ArticleDiscussion articleId={post.id} />
          </div>

          <aside className="journal-article-aside print:hidden">
            <div className="article-aside-sticky flex flex-col gap-6">
              <div
                className="article-desktop-contents"
                style={{
                  maxHeight: "none",
                  overflow: "visible",
                  borderTopWidth: "4px",
                  padding: "22px 24px",
                }}
              >
                <ArticleNavigation
                  headings={headings}
                  hasSources={references.length > 0}
                  title={post.title}
                />
              </div>

              {!!issue?.upcomingArticles?.length && (
                <section className="article-coming-up px-1">
                  <Kicker>Coming up</Kicker>
                  <ul>
                    {issue.upcomingArticles.map((item) => (
                      <li key={item.articleCode}>{item.title}</li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="article-newsletter article-aside-newsletter" style={{ padding: "22px 24px" }}>
                <p className="mb-5 font-serif text-xl leading-[1.3] text-white">
                  Get each article the day it&apos;s published.
                </p>
                <SubscribeForm showLabel buttonLabel="Subscribe free" inverse />
              </section>
            </div>
          </aside>
        </div>
      </Container>
      <FigureViewer />
      <ContentsTracker />
    </article>
  );
}
