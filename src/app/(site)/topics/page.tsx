import { permanentRedirect } from "next/navigation";

/** The topic chips on the Articles page replace the old topics list. */
export default function TopicsPage() {
  permanentRedirect("/articles");
}
