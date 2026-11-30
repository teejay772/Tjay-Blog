import Link from "next/link";
import { Container } from "@/components/site/layout";
import { site } from "@/lib/site";

const readLinks = [
  { href: "/current-issue", label: "Current issue" },
  { href: "/articles", label: "Articles" },
  { href: "/issues", label: "Archive" },
  { href: "/newsletter", label: "Newsletter" },
];

const journalLinks = [
  { href: "/about", label: "About" },
  { href: "/editorial-standards", label: "Editorial standards" },
  { href: "/corrections", label: "Corrections" },
  { href: "/contact", label: "Contact" },
];

function InstagramIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

function TikTokIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 12a4 4 0 1 0 4 4V4a5 5 0 0 0 5 5" />
    </svg>
  );
}

/** Navy footer: the name and tagline, the journal's pages, the about pages, and the social accounts. */
export function SiteFooter() {
  return (
    <footer className="site-footer print:hidden">
      <Container className="site-footer-inner">
        <div className="site-footer-grid">
          <div className="site-footer-brand">
            <Link href="/" className="site-footer-name">
              <i>The</i> Abyss
            </Link>
            <p className="site-footer-tagline">{site.tagline}</p>
          </div>
          <nav aria-label="Read" className="site-footer-col">
            <h2>Read</h2>
            {readLinks.map((link) => (
              <Link key={link.href} href={link.href}>
                {link.label}
              </Link>
            ))}
          </nav>
          <nav aria-label="The journal" className="site-footer-col">
            <h2>The journal</h2>
            {journalLinks.map((link) => (
              <Link key={link.href} href={link.href}>
                {link.label}
              </Link>
            ))}
          </nav>
          <div className="site-footer-col">
            <h2>Follow</h2>
            <a
              href="https://www.instagram.com/theabyss.os?obrf=dnhucjNlOWEyYnY%3D&utm_source=qr"
              target="_blank"
              rel="noopener noreferrer"
            >
              <InstagramIcon />
              Instagram
            </a>
            <a href="https://www.tiktok.com/@theabyssos" target="_blank" rel="noopener noreferrer">
              <TikTokIcon />
              TikTok
            </a>
          </div>
        </div>
        <div className="site-footer-base">
          <span>
            &copy; {new Date().getFullYear()} {site.name} · {site.supportingDescription}
          </span>
          <span>
            Found an error?{" "}
            <a href={`mailto:${site.correctionsEmail}`}>{site.correctionsEmail}</a>
          </span>
        </div>
      </Container>
    </footer>
  );
}
