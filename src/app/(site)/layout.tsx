import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";

// Public pages are built once and kept for up to a day; saving anything in the editing
// desk refreshes them right away (see revalidatePath in app/admin/actions.ts). A longer
// time means fewer background rebuilds, which count toward Vercel's Fast Origin Transfer.
export const revalidate = 86400;

export default async function SiteLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="journal-site flex min-h-full flex-1 flex-col">
      <a href="#main-content" className="skip-link">Skip to content</a>
      <SiteHeader />
      <main id="main-content" tabIndex={-1} className="flex-1">{children}</main>
      <SiteFooter />
    </div>
  );
}
