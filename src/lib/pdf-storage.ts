import "server-only";

import { createHash } from "node:crypto";
import { neonObjectUrl, putNeonObject } from "@/lib/neon-storage";

// Each deploy builds its PDFs afresh, so a change to the PDF layout always shows.
const BUILD = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || "local";

// The address of one PDF in Neon Object Storage. The hash covers everything the PDF is
// built from, so an edit to an article or issue gives a new address and a fresh PDF.
// Timestamps are left out: an edit already changes the content, and a missing date is
// filled with the current time on each read, which would give a new address every visit.
const SKIPPED = new Set(["createdAt", "updatedAt"]);

export function storedPdfKey(kind: string, id: string, filename: string, source: unknown) {
  const hash = createHash("sha256")
    .update(BUILD)
    .update(JSON.stringify(source, (key, value) => (SKIPPED.has(key) ? undefined : value)))
    .digest("hex")
    .slice(0, 16);
  return `pdfs/${kind}/${id}/${hash}/${filename}`;
}

async function isStored(url: string) {
  try {
    const response = await fetch(url, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

// Sends the reader to the stored copy. The PDF is built and stored only when no copy
// exists yet, so a download costs a quick check and a redirect, not a 10 second build
// and 6 MB sent from the server. If storing fails, the PDF is sent directly as before.
export async function storedPdfResponse(
  key: string,
  filename: string,
  build: () => Promise<Buffer>,
) {
  const url = neonObjectUrl(key);
  if (await isStored(url)) return redirectTo(url);

  const pdf = await build();
  try {
    const stored = putNeonObject(key, new Uint8Array(pdf), "application/pdf");
    return redirectTo(await withTimeout(stored, 20_000));
  } catch (error) {
    console.error("Could not store the PDF, sending it directly.", error);
    return new Response(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
}

function redirectTo(url: string) {
  return new Response(null, {
    status: 307,
    headers: {
      Location: url,
      // The redirect is a few bytes, so Vercel's CDN can keep it for a while. After an
      // edit it may point to the previous copy for up to 10 minutes, which still exists.
      "Cache-Control": "public, max-age=0, s-maxage=600, stale-while-revalidate=600",
    },
  });
}

// A slow store must not keep the reader waiting: after the limit the PDF is sent directly.
function withTimeout<T>(promise: Promise<T>, ms: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
