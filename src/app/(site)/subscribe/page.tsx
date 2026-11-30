import type { Metadata } from "next";
import Link from "next/link";
import { Container, Kicker } from "@/components/site/layout";
import { SubscribeForm } from "@/components/site/SubscribeForm";
import { articlePicture, shortAnswer } from "@/lib/article-summary";
import { listPublishedIssues, listPublishedPosts } from "@/lib/store";

export const metadata: Metadata = {
  title: "Newsletter",
  alternates: { canonical: "/newsletter" },
  description:
    "One issue a month. Two articles. Free. Get The Abyss in your inbox when each article is published.",
};

export default async function SubscribePage() {
  const [posts, issues] = await Promise.all([listPublishedPosts(), listPublishedIssues()]);
  // The example email shows the newest article, as a subscriber would have received it.
  const newest = [...posts].sort(
    (a, b) => Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? ""),
  )[0];
  const picture = newest ? articlePicture(newest, issues) : null;
  const answer = newest ? shortAnswer(newest) : null;

  return (
    <Container className="py-12 sm:py-16">
      <div className="newsletter-page">
        <div>
          <Kicker>Newsletter</Kicker>
          <h1>The evidence, in your inbox.</h1>
          <p className="newsletter-page-lede">
            Each new article arrives the day it is published, with its short answer and a link to
            the sources.
          </p>
          <div className="newsletter-page-form">
            <SubscribeForm compact showLabel buttonLabel="Subscribe free" />
          </div>
        </div>

        {newest ? (
          <figure className="newsletter-mail" aria-label="An example of the email subscribers receive">
            <div className="newsletter-mail-top">
              <span>From: The Abyss</span>
              <span>New: {newest.title}</span>
            </div>
            <div className="newsletter-mail-body">
              {picture ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={picture} alt="" loading="lazy" decoding="async" />
              ) : null}
              <Kicker>{[newest.articleType, newest.articleCode].filter(Boolean).join(" · ")}</Kicker>
              <h2>{newest.title}</h2>
              {answer ? (
                <div className="newsletter-mail-answer">
                  <p>The short answer</p>
                  <p>{answer}</p>
                </div>
              ) : (
                <p className="text-muted-foreground">{newest.excerpt}</p>
              )}
              <Link href={`/articles/${newest.slug}`} className="newsletter-mail-button">
                Read the full article
              </Link>
            </div>
          </figure>
        ) : null}
      </div>
    </Container>
  );
}
