import Image from "next/image";
import type { JournalIssue } from "@/lib/issues";
import { issueCoverImage, issueCoverDescription, issueCoverCredit, issueCoverAlign } from "@/lib/issue-cover";

/**
 * The issue cover, drawn like page 1 of the full issue PDF: the photo fills the top of a navy
 * A4 page under the masthead, then the credit, the cover lines and the foot. Every size is a
 * share of the cover's width (cqw), so the archive tile, the issue page and the full-size
 * cover are the same page at different scales. Keep it in step with issuePrintPdf().
 */
export function IssueCover({ issue, variant = "standard", current = false }: {
  issue: JournalIssue;
  variant?: "standard" | "archive" | "full";
  current?: boolean;
}) {
  const image = issueCoverImage(issue);
  const credit = issueCoverCredit(issue);
  const coverTitle = issue.coverTitle?.trim();
  const lines = [
    ...issue.posts.map((post) => ({ key: post.id, type: post.articleType, title: post.title })),
    ...(issue.upcomingArticles ?? []).map((post) => ({ key: post.articleCode, type: post.articleType, title: post.title })),
  ];
  const sizes = variant === "full" ? "(max-width: 700px) 100vw, 680px"
    : variant === "archive" ? "(max-width: 767px) 50vw, 280px" : "(max-width: 767px) 90vw, 360px";
  return (
    <div className={`issue-cover issue-cover-${variant}`}>
      <div className="ic-photo">
        {image ? (
          <Image
            src={image}
            alt={issueCoverDescription(issue)}
            fill
            sizes={sizes}
            priority={variant !== "archive"}
            unoptimized={image.endsWith(".svg") || image.startsWith("/uploads/") || image.startsWith("/api/uploads/")}
            style={{ objectFit: "cover", objectPosition: issueCoverAlign(issue) === "right" ? "right center" : "center" }}
          />
        ) : <div className="ic-abstract" />}
        <div className="ic-wash" />
      </div>
      <div className="ic-topline">
        <span>A science journal for everyone</span>
        <span>Vol. {issue.volume} · No. {issue.number} · {issue.label}</span>
      </div>
      <p className="ic-name"><i>The</i> Abyss</p>
      <p className="ic-tagline">Below the headlines, into the evidence.</p>
      {credit && <p className="ic-credit">{credit}</p>}
      <div className="ic-lines">
        {coverTitle && <p className="ic-cover-title">{coverTitle}</p>}
        <div className="ic-articles">
          {lines.map((line) => <div key={line.key}>
            <span className="ic-type">{line.type || "Research article"}</span>
            <p>{line.title}</p>
          </div>)}
        </div>
      </div>
      <div className="ic-foot">
        <span><Image src="/brand/abyss-logo.png" alt="" width={30} height={30} />theabyssos.com</span>
        <span>Free to read</span>
      </div>
      {variant === "archive" && current && <span className="archive-current-label">Current issue</span>}
    </div>
  );
}
