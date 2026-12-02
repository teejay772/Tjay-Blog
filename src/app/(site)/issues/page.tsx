import Link from "next/link";
import { Container, Kicker } from "@/components/site/layout";
import { IssueCover } from "@/components/site/IssueCover";
import { issuePath, type JournalIssue } from "@/lib/issues";
import { archiveCoverText } from "@/lib/issue-cover";
import { listPublishedIssues } from "@/lib/store";

export const metadata = { title: "Archive", alternates: { canonical: "/issues" } };

/** A volume runs across two calendar years from its first issue, e.g. "2026–27", as before. */
function volumeYears(issues: JournalIssue[]) {
  const first = Math.min(...issues.map((issue) => issue.year));
  return `${first}–${String(first + 1).slice(-2)}`;
}

/**
 * The Archive, set out like a journal's volume pages: one section per volume, and for every
 * issue its cover, number and month, the cover title and the text about the cover.
 */
export default async function ArchivePage() {
  const issues = await listPublishedIssues();
  const current = issues[0];
  const volumes = [...new Set(issues.map((issue) => issue.volume))]
    .sort((a, b) => b - a)
    .map((volume) => ({ volume, issues: issues.filter((issue) => issue.volume === volume) }));

  return (
    <Container className="py-14">
      <Kicker>The journal</Kicker>
      <h1 className="mt-4 mb-12 font-serif text-5xl">Archive</h1>
      {volumes.map(({ volume, issues: volumeIssues }) => (
        <section key={volume} className="journal-volume" aria-labelledby={`volume-${volume}`}>
          <div className="volume-heading">
            <h2 id={`volume-${volume}`}>Volume {volume}</h2>
            <span>
              {volumeYears(volumeIssues)} · {volumeIssues.length}{" "}
              {volumeIssues.length === 1 ? "issue" : "issues"}
            </span>
          </div>
          <ol className="volume-grid">
            {volumeIssues.map((issue) => {
              const { title, text } = archiveCoverText(issue);
              return (
                <li key={issue.id} className="volume-issue">
                  <Link href={issuePath(issue)} aria-label={`${issue.label}, No. ${issue.number}`}>
                    <IssueCover issue={issue} variant="archive" current={issue.id === current?.id} />
                  </Link>
                  <p className="volume-issue-line">
                    <Link href={issuePath(issue)}>No. {issue.number}</Link>
                    <span>{issue.label}</span>
                  </p>
                  {title ? <h3>{title}</h3> : null}
                  {text ? <p className="volume-issue-text">{text}</p> : null}
                  <a className="volume-issue-pdf" href={`${issuePath(issue)}/download`} download>
                    Download PDF
                  </a>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      {!issues.length && <p>No issues published yet.</p>}
    </Container>
  );
}
