import PDFDocument from "pdfkit";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import sharp from "sharp";
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { upfFigureSvg } from "@/lib/upf-figures";
import { splitContent } from "@/lib/content";
import { articleFeatures, evidencePlacement } from "@/lib/article-features";
import { extractHeadings } from "@/lib/headings";
import { CITATIONS_BY_SLUG } from "@/lib/citations";
import { formatDate, publicationUrl, site } from "@/lib/site";
import { issuePath, type JournalIssue } from "@/lib/issues";
import { issueCoverImage, issueCoverDescription } from "@/lib/issue-cover";
import { EVIDENCE_STAGES, type EvidenceLadder, type Post } from "@/lib/types";

type Node = {
  type: string;
  value?: string;
  depth?: number;
  url?: string;
  alt?: string;
  title?: string;
  ordered?: boolean;
  start?: number;
  identifier?: string;
  children?: Node[];
};

const parse = (source: string) =>
  unified().use(remarkParse).use(remarkGfm).parse(source) as Node;

const INK = "#141A2E",
  NAVY = "#0E1C3B",
  TEAL = "#1C6670",
  PAPER = "#F5F1E8",
  MUTED = "#4B5365",
  BORDER = "#D8D2C5";

const MAX_IMAGE_BYTES = 15_000_000;

const clean = (value: string) =>
  value.replace(/\[\^(\d+)\]/g, "[$1]").replace(/[\u200b-\u200d\ufeff]/g, "");

function inline(node: Node): string {
  const value = node.value ?? node.children?.map(inline).join("") ?? "";
  if (node.type === "break") return "\n";
  if (node.type === "image" || node.type === "imageReference") return "";
  if (node.type === "link" && node.url && !node.url.startsWith("#"))
    return `${value} (${node.url})`;
  if (node.type === "footnoteReference") return `[${node.identifier}]`;
  return clean(value);
}

function imagesIn(node: Node): Node[] {
  return [
    ...(node.type === "image" ? [node] : []),
    ...(node.children?.flatMap(imagesIn) ?? []),
  ];
}

/** Resolve any root-relative asset that is actually inside /public. */
function publicFile(source: string) {
  if (!source.startsWith("/") || source.startsWith("//")) return null;
  const rawPath = source.split(/[?#]/, 1)[0];
  const root = path.resolve(process.cwd(), "public");
  const file = path.resolve(root, `.${decodeURIComponent(rawPath)}`);
  if (file === root || !file.startsWith(`${root}${path.sep}`)) return null;
  return file;
}

function trustedRemoteImage(url: URL) {
  const host = url.hostname.toLowerCase();
  const vercelBlob = host.endsWith(".public.blob.vercel-storage.com");
  const neonStorage = host.endsWith(".aws.neon.tech") && host.includes(".storage.");
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (vercelBlob || neonStorage)
  );
}

/**
 * Live articles can point at hashed Neon object-storage URLs while the same
 * publication figure is also committed under public/articles/<topic>.
 * Prefer that local canonical copy when available so generated PDFs remain
 * reproducible even if the image CDN is temporarily unavailable.
 */
async function localArticleFigureMirror(source: string): Promise<Buffer | null> {
  try {
    const url = new URL(source);
    const segments = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    const articlesIndex = segments.lastIndexOf("articles");
    const topic = segments[articlesIndex + 1];
    const filename = segments.at(-1) ?? "";
    if (
      articlesIndex < 0 ||
      !topic ||
      !/^[a-z0-9][a-z0-9-]*$/i.test(topic)
    )
      return null;

    const match = filename.match(
      /^(figure-\d+)(?:-[a-f0-9]+)?\.(?:png|jpe?g|webp|avif)$/i,
    );
    if (!match) return null;

    const root = path.resolve(process.cwd(), "public");
    const articleDir = path.resolve(root, "articles", topic);
    if (!articleDir.startsWith(`${root}${path.sep}`)) return null;

    // The SVG master comes first: it prints sharp at any size, where an exported PNG is fixed.
    for (const extension of ["svg", "png", "jpg", "jpeg", "webp", "avif"]) {
      try {
        const candidate = path.resolve(articleDir, `${match[1]}.${extension}`);
        if (!candidate.startsWith(`${articleDir}${path.sep}`)) continue;
        const data = await readFile(candidate);
        if (data.length <= MAX_IMAGE_BYTES) return data;
      } catch {
        // Try the next supported local representation.
      }
    }
  } catch {
    // Not a valid remote URL or no local mirror exists.
  }
  return null;
}

async function remoteImageBytes(source: string): Promise<Buffer | null> {
  try {
    const url = new URL(source);
    if (!trustedRemoteImage(url)) return null;

    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
      headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8" },
    });
    if (!response.ok) return null;

    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_IMAGE_BYTES) return null;

    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } catch {
    return null;
  }
}

/**
 * sharp draws the text inside SVG figures through fontconfig on Linux. A Vercel function has
 * almost no system fonts, so without this every figure label prints as empty boxes. Point
 * fontconfig at the fonts bundled for the PDF (IBM Plex Sans is the figures' own font) before
 * the first SVG is rasterized; fontconfig reads the setting once per process.
 */
let figureFontsReady: Promise<void> | null = null;
function loadBundledFigureFonts(): Promise<void> {
  figureFontsReady ??= (async () => {
    if (process.platform !== "linux" || process.env.FONTCONFIG_FILE) return;
    const conf = path.join(os.tmpdir(), "abyss-fonts.conf");
    await writeFile(
      conf,
      `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${path.join(process.cwd(), "public/fonts/pdf")}</dir>
  <cachedir>${path.join(os.tmpdir(), "fontconfig-cache")}</cachedir>
</fontconfig>
`,
    );
    process.env.FONTCONFIG_FILE = conf;
  })().catch(() => undefined);
  return figureFontsReady;
}

/** A full-width figure is 499 pt (6.9 in) wide on A4; 2100 px gives about 300 dpi. */
const SVG_PRINT_WIDTH = 2100;

function isSvg(data: Buffer) {
  const head = data.subarray(0, 1024).toString("utf8").trimStart();
  return head.includes("<svg");
}

async function imageBuffer(source: string): Promise<Buffer | null> {
  try {
    await loadBundledFigureFonts();
    let data: Buffer | null = null;
    const embedded = source.match(/^\/api\/article-figures\/(upf-[1-6])$/);
    if (embedded) {
      data = upfFigureSvg(embedded[1]);
    } else {
      const local = publicFile(source);
      if (local) {
        data = await readFile(local);
      } else {
        data = await localArticleFigureMirror(source);
        if (!data) data = await remoteImageBytes(source);
      }
    }

    if (!data || data.length > MAX_IMAGE_BYTES) return null;
    if (isSvg(data)) {
      // sharp reads an SVG's canvas as pixels at 72 dpi, so a 760-wide figure came out 760 px
      // across. Draw the vectors straight at SVG_PRINT_WIDTH instead, about 300 dpi across the page.
      const { width } = await sharp(data).metadata();
      const density = Math.min(1200, (72 * SVG_PRINT_WIDTH) / Math.max(width || SVG_PRINT_WIDTH, 1));
      return await sharp(data, { density, limitInputPixels: 40000000 })
        .resize({ width: SVG_PRINT_WIDTH, withoutEnlargement: true })
        .png()
        .toBuffer();
    }
    return await sharp(data, { limitInputPixels: 40000000 })
      .rotate()
      .resize({ width: 1600, withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

export async function journalPdf(
  posts: Post[],
  issue?: JournalIssue,
  contentsOnly = false,
  articleOnly = false,
): Promise<Buffer> {
  if (articleOnly) return articlePrintPdf(posts[0], issue);
  // The full issue is set as a printed journal; the contents-only download keeps the older layout.
  if (issue && !contentsOnly) return issuePrintPdf(issue, posts);
  const sources = new Set<string>();
  const coverImage = issue ? issueCoverImage(issue) : null;
  if (coverImage) sources.add(coverImage);
  if (!contentsOnly)
    for (const post of posts) {
      if (post.coverImage) sources.add(post.coverImage);
      for (const block of splitContent(post.content))
        if (block.type === "markdown")
          for (const image of imagesIn(parse(block.content)))
            if (image.url) sources.add(image.url);
    }

  const images = new Map<string, Buffer | null>();
  await Promise.all(
    [...sources].map(async (source) =>
      images.set(source, await imageBuffer(source)),
    ),
  );

  const doc = new PDFDocument({
    size: "A4",
    margin: 54,
    bufferPages: true,
    info: {
      Title:
        issue && !articleOnly
          ? `${site.name} — ${issue.label}`
          : posts[0].title,
      Author: site.name,
      Subject: site.supportingDescription,
    },
  });

  const chunks: Buffer[] = [];
  for (const [name, file] of Object.entries({
    "Journal-Serif": "newsreader-400.ttf",
    "Journal-Serif-Medium": "newsreader-500.ttf",
    "Journal-Serif-Italic": "newsreader-italic-400.ttf",
    "Journal-Sans": "ibm-plex-sans-400.ttf",
    "Journal-Sans-Medium": "ibm-plex-sans-500.ttf",
    "Journal-Sans-Semibold": "ibm-plex-sans-600.ttf",
  }))
    doc.registerFont(
      name,
      await readFile(path.join(process.cwd(), "public/fonts/pdf", file)),
    );

  const completed = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const width = doc.page.width - 108;

  function background() {
    const { x, y } = doc;
    doc
      .save()
      .rect(0, 0, doc.page.width, doc.page.height)
      .fill(PAPER)
      .restore();
    doc.x = x;
    doc.y = y;
  }

  background();
  doc.on("pageAdded", background);

  function room(height: number) {
    if (doc.y + height > doc.page.height - 70) doc.addPage();
  }

  function text(value: string, size = 11, heading = false, font?: string) {
    if (!value.trim()) return;
    doc
      .font(
        font ||
          (size <= 10
            ? heading
              ? "Journal-Sans-Semibold"
              : "Journal-Sans"
            : heading
              ? "Journal-Serif-Medium"
              : "Journal-Serif"),
      )
      .fontSize(size)
      .fillColor(heading ? NAVY : INK)
      .text(clean(value), 54, doc.y, { width, lineGap: 4 });
    doc.moveDown(0.6);
  }

  function heading(value: string, size = 19) {
    room(70);
    doc.moveDown(0.4);
    text(value, size, true);
  }

  async function image(source: string, alt = "", title = "") {
    const data = images.get(source);
    const label = clean(alt.trim());
    const detail = clean(title.trim());
    const caption = [label, detail && detail !== label ? detail : ""]
      .filter(Boolean)
      .join(" ");

    if (!data) {
      text(
        `[Figure unavailable in this PDF: ${caption || source}. View the online article: ${source}]`,
        9,
      );
      return;
    }

    const metadata = await sharp(data).metadata();
    const naturalHeight =
      (width * (metadata.height ?? 1)) / (metadata.width ?? 1);
    const height = Math.min(315, naturalHeight);

    doc.font("Journal-Sans").fontSize(9);
    const captionHeight = caption
      ? doc.heightOfString(caption, { width, lineGap: 2 }) + 18
      : 8;
    room(height + captionHeight + 18);

    const y = doc.y;
    doc
      .save()
      .rect(54, y, width, height)
      .fill("#FBF9F4")
      .restore();
    doc.image(data, 54, y, {
      fit: [width, height],
      align: "center",
      valign: "center",
    });
    doc.x = 54;
    doc.y = y + height + 10;

    if (label) {
      doc
        .font("Journal-Sans-Semibold")
        .fontSize(9)
        .fillColor(NAVY)
        .text(label, 54, doc.y, {
          width,
          lineGap: 2,
          continued: Boolean(detail && detail !== label),
        });
      if (detail && detail !== label) {
        doc
          .font("Journal-Sans")
          .fillColor(MUTED)
          .text(` ${detail}`, { width, lineGap: 2 });
      }
    } else if (detail) {
      doc
        .font("Journal-Sans")
        .fontSize(9)
        .fillColor(MUTED)
        .text(detail, 54, doc.y, { width, lineGap: 2 });
    }
    doc.moveDown(0.9);
  }

  function table(rows: string[][]) {
    doc.font("Journal-Sans").fontSize(9).fillColor(INK);
    doc.table({
      data: rows,
      maxWidth: width,
      columnStyles: Array.from(
        { length: Math.max(...rows.map((row) => row.length)) },
        () => "*",
      ),
      defaultStyle: {
        border: 0.5,
        borderColor: BORDER,
        padding: 6,
        textColor: INK,
      },
      rowStyles: (index) =>
        index === 0 ? { backgroundColor: "#F5F0E6" } : undefined,
    });
    doc.x = 54;
    doc.moveDown();
  }

  let beforeSection = () => {};

  async function render(node: Node, indent = "") {
    switch (node.type) {
      case "heading":
        if (node.depth === 2) beforeSection();
        heading(
          inline(node),
          node.depth === 1 ? 23 : node.depth === 2 ? 19 : 14,
        );
        break;
      case "paragraph":
        text(indent + inline(node));
        for (const img of imagesIn(node))
          if (img.url)
            await image(img.url, img.alt || "", img.title || "");
        break;
      case "list":
        for (const [index, child] of (node.children || []).entries()) {
          const prefix = node.ordered
            ? `${(node.start || 1) + index}. `
            : "• ";
          for (const part of child.children || [])
            await render(part, indent + prefix);
        }
        break;
      case "blockquote":
        room(60);
        doc
          .save()
          .moveTo(54, doc.y)
          .lineTo(54, doc.y + 36)
          .lineWidth(2)
          .strokeColor(TEAL)
          .stroke()
          .restore();
        doc.x = 68;
        doc
          .font("Journal-Serif-Italic")
          .fontSize(13)
          .fillColor(INK)
          .text(`“${inline(node)}”`, 68, doc.y, {
            width: width - 14,
            lineGap: 4,
          });
        doc.x = 54;
        doc.moveDown(0.8);
        break;
      case "table":
        table(
          (node.children || []).map((row) =>
            (row.children || []).map(inline),
          ),
        );
        break;
      case "code":
        text(node.value || "", 9);
        break;
      case "thematicBreak":
        room(25);
        doc
          .moveTo(54, doc.y)
          .lineTo(54 + width, doc.y)
          .strokeColor(BORDER)
          .stroke();
        doc.moveDown();
        break;
      case "image":
        if (node.url)
          await image(node.url, node.alt || "", node.title || "");
        break;
      case "html":
        text((node.value || "").replace(/<[^>]+>/g, ""));
        break;
      case "definition":
        break;
      case "footnoteDefinition":
        text(`[${node.identifier}] ${inline(node)}`, 9);
        break;
      default:
        for (const child of node.children || []) await render(child, indent);
    }
  }

  function renderLadder(ladder: EvidenceLadder) {
    room(290);
    heading("The evidence ladder", 16);
    text(ladder.subject, 11, true);
    const top = doc.y + 8;
    const stepWidth = width / EVIDENCE_STAGES.length;
    EVIDENCE_STAGES.forEach((stage, index) => {
      const height = 30 + index * 16;
      const x = 54 + stepWidth * index;
      const selected = stage === ladder.stage;
      doc
        .rect(x, top + 94 - height, stepWidth - 4, height)
        .fill(selected ? TEAL : "#D8E5EB");
      doc
        .font("Journal-Sans-Semibold")
        .fontSize(8)
        .fillColor(INK)
        .text(stage, x, top + 102, { width: stepWidth - 6 });
      if (selected)
        doc
          .fontSize(8)
          .fillColor(TEAL)
          .text("Main evidence", x, top + 137, { width: stepWidth - 6 });
    });
    doc.x = 54;
    doc.y = top + 163;
    text(ladder.caption, 10);
    text(
      "Study design and quality matter at every stage. Regulatory approval is a separate assessment for a specific use.",
      9,
    );
  }

  if (issue && !contentsOnly && !articleOnly) {
    doc
      .font("Journal-Sans")
      .fontSize(10)
      .fillColor(TEAL)
      .text("A SCIENCE JOURNAL FOR EVERYONE", 54, 60, {
        width,
        align: "center",
      });
    doc.y = 100;
    text(site.name, 54, true);
    text(site.tagline, 16);
    text(
      `Volume ${issue.volume}, Number ${issue.number} · ${issue.label}`,
      12,
    );
    const y = doc.y + 14;
    if (coverImage && images.get(coverImage)) {
      doc.save().rect(54, y, width * 0.2, 190).fill("#1B2A55");
      doc
        .rect(54 + width * 0.2, y, width * 0.8, 190)
        .clip();
      doc.image(images.get(coverImage)!, 54 + width * 0.2, y, {
        cover: [width * 0.8, 190],
      });
      doc.restore();
    } else {
      doc
        .save()
        .rect(54, y, width, 190)
        .fill("#08152E")
        .rect(54, y, width * 0.22, 190)
        .fill(NAVY);
      for (const scale of [1, 0.8, 0.6, 0.4])
        doc
          .ellipse(54 + width * 0.76, y + 135, 90 * scale, 28 * scale)
          .strokeColor(TEAL)
          .stroke();
      doc.restore();
    }
    doc.y = y + 210;
    for (const post of posts)
      text(`${post.articleCode || ""}   ${post.title}`, 12, true);
    for (const post of issue.upcomingArticles || [])
      text(`${post.articleCode}   ${post.title} · Upcoming`, 12, true);
    doc.addPage();
    heading("From the Editor", 24);
    text(
      issue.editorLetter ||
        "Below the headlines, into the evidence. This issue brings together published articles and their sources. Read the research, consider its limits, and follow the evidence at your own pace.",
      12,
    );
    text(
      `${issue.editorName === site.name ? "TJ" : issue.editorName}, Editor`,
      11,
    );
    heading("About the cover", 16);
    text(issueCoverDescription(issue), 10);
    doc.addPage();
  }

  if (issue && !articleOnly) {
    heading("Table of Contents", 26);
    text(
      `${site.name} · ${issue.label} · Vol. ${issue.volume}, No. ${issue.number}`,
      12,
    );
    for (const post of posts) {
      text(post.articleType || "Research Article", 9, true);
      text(post.title, 15, true);
      text(
        `${post.author} · ${post.articleCode || ""} · ${formatDate(post.publishedAt)}`,
        10,
      );
      text(`${publicationUrl()}/articles/${post.slug}`, 9);
    }
  }

  if (!contentsOnly)
    for (const post of posts) {
      if ((issue && !articleOnly) || post !== posts[0]) doc.addPage();
      text(site.name, 14, true);
      if (issue)
        text(
          `Vol. ${issue.volume} | No. ${issue.number} · ${issue.label}`,
          10,
        );
      text((post.articleType || "Research Article").toUpperCase(), 10, true);
      heading(post.title, 28);
      text(post.excerpt, 13, false, "Journal-Serif-Italic");
      text(
        `${post.author} · Published ${formatDate(post.publishedAt)}${post.articleCode ? ` · ${post.articleCode}` : ""} · ${post.readingTime} min read`,
        10,
      );

      const features = articleFeatures(post);
      if (post.abstract?.length) {
        heading("At a glance", 16);
        for (const section of post.abstract) {
          text(section.label, 10, true);
          text(section.text, 10);
        }
      } else if (features.atAGlance) {
        heading("At a glance", 16);
        for (const [label, body] of [
          ["What we know", features.atAGlance.known],
          ["What we don’t know", features.atAGlance.unknown],
          ["What to watch", features.atAGlance.watch],
        ]) {
          text(label, 10, true);
          text(body, 10);
        }
      }

      if (post.coverImage) await image(post.coverImage);

      const placement = evidencePlacement(
        post.content,
        features.evidenceLadder,
      );
      const headingIds = extractHeadings(post.content).map(
        (heading) => heading.id,
      );
      let headingIndex = 0;
      beforeSection = () => {
        const id = headingIds[headingIndex++];
        if (features.evidenceLadder && placement.before === id)
          renderLadder(features.evidenceLadder);
      };
      if (features.evidenceLadder && placement.start)
        renderLadder(features.evidenceLadder);

      for (const block of splitContent(post.content)) {
        if (block.type === "markdown") {
          for (const node of parse(block.content).children || [])
            await render(node);
        } else {
          heading(block.spec.title, 17);
          if (block.spec.description) text(block.spec.description);
          const labels = block.spec.seriesLabels || [
            "Value",
            "Value 2",
            "Value 3",
          ];
          const count = Math.max(
            1,
            ...block.spec.data.map((row) =>
              row.value3 !== undefined ? 3 : row.value2 !== undefined ? 2 : 1,
            ),
          );
          text(
            `Figure data${block.spec.unit ? ` (${block.spec.unit})` : ""}`,
            9,
            true,
          );
          table([
            ["Category", ...labels.slice(0, count)],
            ...block.spec.data.map((row) => [
              row.name,
              ...[row.value, row.value2, row.value3]
                .slice(0, count)
                .map((value) =>
                  value === undefined ? "" : String(value),
                ),
            ]),
          ]);
        }
      }

      if (features.evidenceLadder && placement.end)
        renderLadder(features.evidenceLadder);

      const references = post.references ?? CITATIONS_BY_SLUG[post.slug] ?? [];
      if (references.length) {
        heading("References", 21);
        for (const citation of references)
          text(
            `${citation.id}. ${citation.title}. ${citation.detail}\n${citation.url}`,
            10,
          );
      }

      room(70);
      doc
        .moveTo(54, doc.y)
        .lineTo(54 + width, doc.y)
        .strokeColor(BORDER)
        .stroke();
      doc.moveDown(0.8);
      text(
        "This article explains published research for a general audience. It is not medical advice.",
        9,
      );
      text(
        `Corrections and updates: ${publicationUrl()}/corrections`,
        9,
      );
    }

  if (issue && !contentsOnly && !articleOnly) {
    doc.addPage();
    heading("Publication information", 24);
    text(site.name, 20, true);
    text(site.supportingDescription);
    text(site.tagline);
    text(`Volume ${issue.volume}, Number ${issue.number} · ${issue.label}`);
    text(
      "The website and generated PDFs share one article source. Subsequent downloads reflect editorial corrections. References are provided alongside each article.",
      10,
    );
    text(
      `${publicationUrl()}/editorial-standards\n${publicationUrl()}/corrections`,
      10,
    );
  }

  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page++) {
    doc.switchToPage(page);
    doc
      .font("Journal-Sans")
      .fontSize(9)
      .fillColor(MUTED)
      .text(
        `${site.name} · ${page + 1} / ${range.count}`,
        54,
        doc.page.height - 35,
        { lineBreak: false },
      );
  }

  doc.end();
  return completed;
}



// ---------- Print edition: shared page geometry, type and text layout ----------
// The single-article PDF and the full-issue PDF are set with the same kit, so an
// article looks the same on its own and inside the issue.
type PrintDoc = InstanceType<typeof PDFDocument>;
// Geometry in points. A4 is 595.28 x 841.89.
const PAGE_W = 595.28, PAGE_H = 841.89, M = 48, W = PAGE_W - 2 * M;
const RAIL = 86, RAIL_GAP = 18, TX = M + RAIL + RAIL_GAP, TW = W - RAIL - RAIL_GAP;
const FIRST_TOP = 40, TOP = 72, BOTTOM = 792, FOOT_RULE = 802;
const C = {
  ink: "#14203A", navy: "#0E1C3B", teal: "#2C797C", muted: "#596276",
  line: "#C9CCD3", tint: "#EEF4F3",
};
const BODY_SIZE = 11.6, BODY_LEAD = 18, PARA_GAP = 8;
// An article's closing disclaimer, left out of the PDF because the NOTE at the end repeats it.
const PRINT_NOTE_REPEATS = /^this article is for information only and is not medical advice\.?$/i;

type Run = { text: string; face: string; color?: string; link?: string };
// A glued word follows the previous one with no space (a comma after a link).
type Word = { text: string; face: string; color: string; width: number; link?: string; glue?: boolean };
type Lines = Word[][];

/** A new A4 print document with the journal's faces registered, and a promise of its bytes. */
async function printDocument(info: PDFKit.DocumentInfo) {
  const doc: PrintDoc = new PDFDocument({ size: "A4", margin: 0, bufferPages: true, autoFirstPage: false, info });
  const chunks: Buffer[] = [];
  const complete = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const faces: Record<string, string> = {
    Serif: "newsreader-400.ttf", SerifMedium: "newsreader-500.ttf",
    SerifItalic: "newsreader-italic-400.ttf",
    Sans: "ibm-plex-sans-400.ttf", SansMedium: "ibm-plex-sans-500.ttf",
    SansBold: "ibm-plex-sans-600.ttf",
  };
  for (const [name, file] of Object.entries(faces)) {
    doc.registerFont(name, await readFile(path.join(process.cwd(), "public/fonts/pdf", file)));
  }
  return { doc, complete };
}

type PrintKit = ReturnType<typeof printKit>;

/** Text layout for one document: words are measured and placed one line at a time. */
function printKit(doc: PrintDoc) {
  const host = publicationUrl().replace(/^https?:\/\//, "");
  const spaceWidth = (face: string, size: number) => doc.font(face).fontSize(size).widthOfString(" ");
  // A word wider than the column (a long web address) breaks after "/" or "-" where it can.
  const breakWord = (word: Word, size: number, width: number): Word[] => {
    doc.font(word.face).fontSize(size);
    if (word.width <= width) return [word];
    const parts: Word[] = [];
    let rest = word.text;
    while (rest) {
      let end = rest.length;
      while (end > 1 && doc.widthOfString(rest.slice(0, end)) > width) end--;
      if (end < rest.length) {
        const soft = Math.max(rest.lastIndexOf("/", end - 1), rest.lastIndexOf("-", end - 1));
        if (soft > end * 0.4) end = soft + 1;
      }
      const text = rest.slice(0, end);
      parts.push({ ...word, text, width: doc.widthOfString(text), glue: parts.length ? false : word.glue });
      rest = rest.slice(end);
    }
    return parts;
  };
  const layout = (runs: Run[], size: number, width: number, color = C.ink): Lines => {
    const words: (Word | "break")[] = [];
    let endsInSpace = true;
    for (const run of runs) {
      doc.font(run.face).fontSize(size);
      run.text.split(/(\n)/).forEach((part, partIndex) => {
        if (part === "\n") { words.push("break"); return; }
        const previous = words.at(-1);
        const glued = partIndex === 0 && !endsInSpace && !/^\s/.test(part) && previous !== undefined && previous !== "break";
        part.split(/\s+/).filter(Boolean).forEach((text, index) => {
          doc.font(run.face).fontSize(size);
          const word = { text, face: run.face, color: run.color ?? color, width: doc.widthOfString(text), link: run.link, glue: index === 0 && glued };
          words.push(...breakWord(word, size, width));
        });
      });
      if (run.text) endsInSpace = /\s$/.test(run.text);
    }
    const measure = (line: Word[]) => line.reduce((sum, word, index) =>
      sum + word.width + (index && !word.glue ? spaceWidth(word.face, size) : 0), 0);
    const lines: Lines = [];
    let current: Word[] = [], used = 0;
    for (const word of words) {
      if (word === "break") { lines.push(current); current = []; used = 0; continue; }
      const add = current.length ? (word.glue ? 0 : spaceWidth(word.face, size)) + word.width : word.width;
      if (current.length && used + add > width) {
        // Glued words travel to the next line together with the word they follow.
        const carried = [word];
        while (current.length > 1 && carried[0].glue) carried.unshift(current.pop()!);
        lines.push(current);
        current = carried;
        used = measure(carried);
      } else {
        current.push(word);
        used += add;
      }
    }
    if (current.length) lines.push(current);
    return lines;
  };
  const drawLine = (line: Word[], x: number, yy: number, size: number) => {
    let cx = x;
    line.forEach((word, index) => {
      if (index && !word.glue) cx += spaceWidth(word.face, size);
      doc.font(word.face).fontSize(size).fillColor(word.color)
        .text(word.text, cx, yy, { lineBreak: false });
      if (word.link) doc.link(cx, yy, word.width, size * 1.25, word.link);
      cx += word.width;
    });
  };
  const drawLines = (lines: Lines, x: number, yy: number, size: number, lead: number) => {
    lines.forEach((line, index) => drawLine(line, x, yy + index * lead, size));
    return yy + lines.length * lead;
  };
  const label = (value: string, x: number, yy: number, size: number,
    options: { face?: string; color?: string; spacing?: number; width?: number; align?: "left" | "right" | "center" } = {}) => {
    doc.font(options.face ?? "SansBold").fontSize(size).fillColor(options.color ?? C.muted)
      .text(value, x, yy, {
        width: options.width, align: options.align ?? "left",
        characterSpacing: options.spacing ?? 0, lineBreak: false,
      });
  };
  const rule = (yy: number, weight = 0.6, color = C.line, x = M, width = W) => {
    doc.save().rect(x, yy, width, weight).fill(color).restore();
  };
  const tidy = (value: string) => clean(value).replace(/\s+([.,;:)])/g, "$1").replace(/\s+/g, " ").trim();
  // Watermark: a line of small type running up the outer margin of every page,
  // clear of the text and figures. Drawn first, so it sits behind everything.
  const drawWatermark = () => {
    doc.save();
    doc.rotate(-90, { origin: [PAGE_W - 22, PAGE_H / 2] });
    doc.font("SansMedium").fontSize(6.8).fillColor(C.muted).fillOpacity(0.75)
      .text(`${site.name.toUpperCase()}  ·  ${site.supportingDescription.toUpperCase()}  ·  ${host.toUpperCase()}`,
        PAGE_W - 22 - 300, PAGE_H / 2 - 3, { width: 600, align: "center", characterSpacing: 1.2, lineBreak: false });
    doc.restore();
  };
  // Running head (left text, right code) at the top and imprint plus folio at the foot of the current page.
  const furniture = (options: { head?: string; code?: string; imprint: string; folio: string }) => {
    if (options.head) {
      const code = options.code || "";
      doc.font("SansMedium").fontSize(7.2);
      const room = W - (code ? doc.widthOfString(code, { characterSpacing: 0.58 }) + 24 : 0);
      let head = options.head.toUpperCase();
      while (head.length > 8 && doc.widthOfString(head, { characterSpacing: 0.58 }) > room) head = head.slice(0, -2).trimEnd() + "…";
      label(head, M, 40, 7.2, { face: "SansMedium", spacing: 0.58 });
      if (code) label(code, M, 40, 7.2, { face: "SansMedium", spacing: 0.58, width: W, align: "right" });
      rule(54.2);
    }
    rule(FOOT_RULE);
    label(options.imprint, M, FOOT_RULE + 7, 7.2, { face: "Sans", spacing: 0.43 });
    label(options.folio, M, FOOT_RULE + 7, 7.2, { face: "Sans", spacing: 0.43, width: W, align: "right" });
  };
  return { host, layout, drawLine, drawLines, label, rule, tidy, drawWatermark, furniture };
}

const issueImprint = (host: string, issue?: JournalIssue) =>
  issue ? `${site.name} · Vol. ${issue.volume} · No. ${issue.number} · ${host}` : `${site.name} · ${host}`;

/**
 * Print-edition article renderer: an A4 research-article layout in ONE reading
 * column, set large for a general audience. A narrow left rail carries the
 * section numbers and figure labels; At a glance, figures, charts, tables and
 * references run the full width of the page.
 */
async function articlePrintPdf(post: Post, issue?: JournalIssue): Promise<Buffer> {
  const { doc, complete } = await printDocument({
    Title: post.title, Author: post.author || site.name, Subject: post.excerpt || site.supportingDescription,
  });
  const kit = printKit(doc);
  const { first, last } = await drawArticle(doc, kit, post, issue);
  const imprint = issueImprint(kit.host, issue);
  for (let page = first; page <= last; page++) {
    doc.switchToPage(page);
    kit.furniture({
      head: page > first ? post.title : undefined, code: post.articleCode,
      imprint, folio: `${page - first + 1} / ${last - first + 1}`,
    });
  }
  doc.end();
  return complete;
}

/**
 * Sets one article from a new page onwards, in the single-article layout, and returns the
 * indexes of its first and last pages. Running heads and folios are left to the caller,
 * which knows whether the article stands alone or sits inside an issue.
 */
async function drawArticle(doc: PrintDoc, kit: PrintKit, post: Post, issue?: JournalIssue): Promise<{ first: number; last: number }> {
  const { host, layout, drawLine, drawLines, label, rule, tidy, drawWatermark } = kit;
  // ---------- Article content as a list of pieces ----------
  type Chart = { title: string; description?: string; unit?: string; yMax?: number; data: { name: string; value: number }[] };
  type Piece =
    | { kind: "heading"; text: string; depth: number }
    | { kind: "text" | "quote"; runs: Run[] }
    | { kind: "item"; runs: Run[]; marker: string }
    | { kind: "figure"; source: string; alt: string; title: string }
    | { kind: "table"; rows: string[][] }
    | { kind: "chart"; spec: Chart };
  const asText = (node: Node) => inline(node).replace(/\s+/g, " ").trim();
  // Running text keeps its links: the linked words are teal and clickable, the address is not printed.
  const runsOf = (node: Node, face: string): Run[] => {
    const runs: Run[] = [];
    const walk = (child: Node, link?: string) => {
      if (child.type === "image" || child.type === "imageReference") return;
      if (child.type === "link" && child.url && /^https?:/i.test(child.url)) {
        (child.children || []).forEach((grandchild) => walk(grandchild, child.url));
        return;
      }
      if (child.type === "break") { runs.push({ text: "\n", face }); return; }
      if (child.type === "footnoteReference") { runs.push({ text: `[${child.identifier}]`, face }); return; }
      if (child.value !== undefined && !child.children) {
        const value = child.type === "html" ? child.value.replace(/<[^>]+>/g, "") : child.value;
        runs.push({ text: clean(value).replace(/\s+/g, " "), face, color: link ? C.teal : undefined, link });
        return;
      }
      (child.children || []).forEach((grandchild) => walk(grandchild, link));
    };
    walk(node);
    return runs;
  };
  const hasText = (runs: Run[]) => runs.some((run) => run.text.trim());
  const pieces: Piece[] = [];
  for (const block of splitContent(post.content)) {
    if (block.type === "chart") {
      pieces.push({ kind: "chart", spec: block.spec });
      continue;
    }
    for (const node of parse(block.content).children || []) {
      if (node.type === "heading") {
        const text = asText(node);
        // The reference list is printed from the article's reference data below.
        if (text && !/^(references|sources)$/i.test(text)) pieces.push({ kind: "heading", text, depth: node.depth ?? 2 });
      } else if (node.type === "paragraph") {
        const runs = runsOf(node, "Serif");
        // The web article ends with this line; the PDF says it in the NOTE under the references.
        if (PRINT_NOTE_REPEATS.test(asText(node))) continue;
        if (hasText(runs)) pieces.push({ kind: "text", runs });
        for (const fig of imagesIn(node)) {
          if (fig.url) pieces.push({ kind: "figure", source: fig.url, alt: fig.alt || "", title: fig.title || "" });
        }
      } else if (node.type === "image" && node.url) {
        pieces.push({ kind: "figure", source: node.url, alt: node.alt || "", title: node.title || "" });
      } else if (node.type === "blockquote") {
        const runs = runsOf(node, "SerifItalic");
        if (hasText(runs)) pieces.push({ kind: "quote", runs });
      } else if (node.type === "list") {
        for (const [index, item] of (node.children || []).entries()) {
          const runs = runsOf(item, "Serif");
          if (hasText(runs)) pieces.push({ kind: "item", runs, marker: node.ordered ? `${(node.start || 1) + index}.` : "•" });
        }
      } else if (node.type === "table") {
        pieces.push({ kind: "table", rows: (node.children || []).map((row) => (row.children || []).map(asText)) });
      } else if (node.type === "html" && node.value) {
        const text = node.value.replace(/<[^>]+>/g, "").trim();
        if (text) pieces.push({ kind: "text", runs: [{ text, face: "Serif" }] });
      }
    }
  }

  // ---------- Pages ----------
  let y = FIRST_TOP, pageTop = FIRST_TOP;
  const logo = await imageBuffer("/brand/abyss-logo.png").catch(() => null);
  const newPage = () => { doc.addPage(); drawWatermark(); y = TOP; pageTop = TOP; };
  const atTop = () => y <= pageTop + 0.5;

  // Figures and charts never split. One that does not fit waits for the next
  // page while the text carries on, so pages do not end in large gaps.
  type Float = { height: number; draw: () => void };
  const waiting: Float[] = [];
  const placeWaiting = () => {
    while (waiting.length && y + waiting[0].height <= BOTTOM) waiting.shift()!.draw();
  };
  const breakPage = () => { newPage(); placeWaiting(); };
  const flushWaiting = () => { while (waiting.length) breakPage(); };
  const placeFloat = (float: Float) => {
    if (!waiting.length && y + float.height <= BOTTOM) float.draw();
    else waiting.push(float);
  };

  // Running text splits between pages, keeping at least two lines on each side.
  const placeText = (lines: Lines, x: number, size: number, lead: number, after: number) => {
    let index = 0;
    while (index < lines.length) {
      const left = lines.length - index;
      let take = Math.min(left, Math.floor((BOTTOM - y) / lead));
      if (take < left) {
        if (left - take < 2) take = left - 2;
        if (take < 2) { breakPage(); continue; }
      }
      for (let k = 0; k < take; k++) drawLine(lines[index + k], x, y + k * lead, size);
      y += take * lead;
      index += take;
      if (index < lines.length) breakPage();
    }
    y += after;
  };

  // Page one: masthead, title, article facts.
  const first = doc.bufferedPageRange().start + doc.bufferedPageRange().count;
  newPage();
  y = pageTop = FIRST_TOP;
  // The name remains as a text masthead if the logo is absent.
  if (logo) doc.image(logo, M, y, { fit: [22, 22] });
  label(site.name, M + 29, y + 4, 15, { face: "SerifItalic", color: C.navy });
  const issueLine = issue ? `Vol. ${issue.volume} · No. ${issue.number} · ${issue.label}` : site.name;
  label(issueLine.toUpperCase(), M, y + 1, 7.4, { face: "Sans", spacing: 0.37, width: W, align: "right" });
  label(site.supportingDescription.toUpperCase(), M, y + 12, 7.4, { face: "Sans", spacing: 0.37, width: W, align: "right" });
  y += 31;
  rule(y, 2, C.navy);
  y += 22;
  label((post.articleType || "Research article").toUpperCase(), M, y, 8.2, { color: C.teal, spacing: 1.15 });
  y += 17;
  y = drawLines(layout([{ text: post.title, face: "SerifMedium" }], 29, W, C.navy), M, y, 29, 31.3);
  if (post.excerpt) {
    y += 8;
    y = drawLines(layout([{ text: post.excerpt, face: "SerifItalic" }], 13.5, 430, C.muted), M, y, 13.5, 18.2);
  }
  y += 16;
  rule(y);
  y += 8;
  const published = post.publishedAt
    ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(post.publishedAt))
    : "Unpublished";
  const articleUrl = `${publicationUrl()}/articles/${post.slug}`;
  const facts: { term: string; value: string; link?: string }[] = [
    { term: "Author", value: post.author || site.name },
    { term: "Published", value: published },
    { term: "Article", value: [post.articleCode, post.readingTime ? `${post.readingTime} min read` : ""].filter(Boolean).join(" · ") },
    { term: "Read online", value: `${host}/articles/${post.slug}`, link: articleUrl },
  ];
  const shares = [0.7, 1, 1, 1.6], factGap = 14;
  const unit = (W - factGap * (shares.length - 1)) / shares.reduce((a, b) => a + b, 0);
  let factX = M, factBottom = y;
  facts.forEach((fact, index) => {
    const width = shares[index] * unit;
    label(fact.term.toUpperCase(), factX, y, 7, { spacing: 0.7 });
    const lines = layout([{ text: fact.value, face: "SansMedium", link: fact.link }], 8.8, width, C.ink);
    factBottom = Math.max(factBottom, drawLines(lines, factX, y + 12, 8.8, 11.9));
    factX += width + factGap;
  });
  y = factBottom + 16;

  // At a glance: the article's abstract, in a full-width box.
  const feature = articleFeatures(post);
  const abstract = (post.abstract?.length
    ? post.abstract
    : feature.atAGlance
      ? [{ label: "What we know", text: feature.atAGlance.known },
        { label: "What we don't know", text: feature.atAGlance.unknown },
        { label: "What to watch", text: feature.atAGlance.watch }]
      : []).filter((item) => item.text?.trim() && item.label !== "Short answer");
  if (abstract.length) {
    const VERDICTS = /(Shown|Promising but small|Tested, no clear benefit|Not shown)\.(?=\s|$)/g;
    const verdictRuns = (text: string): Run[] => {
      const runs: Run[] = [];
      let last = 0;
      for (const match of text.matchAll(VERDICTS)) {
        const at = match.index ?? 0;
        // Only a verdict that opens a sentence is set in bold.
        if (at > 0 && !/[.!?]\s+$/.test(text.slice(0, at))) continue;
        runs.push({ text: text.slice(last, at), face: "Sans" }, { text: match[0], face: "SansBold", color: C.teal });
        last = at + match[0].length;
      }
      runs.push({ text: text.slice(last), face: "Sans" });
      return runs.filter((run) => run.text.trim());
    };
    const PAD_X = 14, LABEL_W = 100, COL_GAP = 12, SIZE = 9, LEAD = 12.8, ROW_GAP = 8;
    const textW = W - 2 * PAD_X - LABEL_W - COL_GAP;
    const rows = abstract.map((item) => {
      const answer = /what this means/i.test(item.label);
      const term = layout([{ text: item.label, face: "SansBold" }], SIZE, LABEL_W, C.navy);
      const text = layout(answer ? [{ text: item.text, face: "SansBold", color: C.navy }] : verdictRuns(item.text), SIZE, textW, C.ink);
      return { term, text, height: Math.max(term.length, text.length) * LEAD };
    });
    const boxH = 3 + 12 + 8.2 + 10 + rows.reduce((sum, row) => sum + row.height, 0) + ROW_GAP * (rows.length - 1) + 13;
    if (y + boxH > BOTTOM) newPage();
    doc.save().rect(M, y, W, boxH).fill(C.tint).restore();
    rule(y, 3, C.navy);
    label("AT A GLANCE", M + PAD_X, y + 15, 8.2, { color: C.navy, spacing: 1.15 });
    let rowY = y + 15 + 8.2 + 10;
    for (const row of rows) {
      drawLines(row.term, M + PAD_X, rowY, SIZE, LEAD);
      drawLines(row.text, M + PAD_X + LABEL_W + COL_GAP, rowY, SIZE, LEAD);
      rowY += row.height + ROW_GAP;
    }
    y += boxH;
  }
  y += 20;
  pageTop = y;

  // ---------- Body ----------
  let sectionNumber = 0, figureNumber = 0;

  const placeHeading = (text: string, depth: number) => {
    flushWaiting();
    const numbered = depth <= 2;
    const size = numbered ? 13.4 : 11.8, lead = size * 1.25;
    const lines = layout([{ text, face: "SansBold" }], size, TW, C.navy);
    const above = atTop() ? 0 : numbered ? 14 : 8;
    if (y + above + 4 + lines.length * lead + 8 + 3 * BODY_LEAD > BOTTOM) breakPage();
    else y += above;
    if (numbered) {
      sectionNumber++;
      label(String(sectionNumber), M, y - 2, 23, { face: "SerifMedium", color: C.teal, width: RAIL, align: "right" });
    }
    y = drawLines(lines, TX, y + 4, size, lead) + 8;
  };

  const figureFloat = async (piece: Extract<Piece, { kind: "figure" }>): Promise<Float> => {
    const img = await imageBuffer(piece.source);
    // Do not publish a download with a missing figure.
    if (!img) throw new Error("Unable to load the published article figure: " + piece.source);
    const meta = await sharp(img).metadata();
    const ratio = (meta.height || 1) / (meta.width || 1);
    const numbered = tidy(piece.alt).match(/^Figure\s+(\d+)[.:]?\s*/i);
    figureNumber = numbered ? Number(numbered[1]) : figureNumber + 1;
    const number = figureNumber;
    let heading = numbered ? tidy(piece.alt).slice(numbered[0].length) : tidy(piece.alt);
    // The description may repeat the "Figure N." label and the title; print them once.
    let body = tidy(piece.title).replace(/^Figure\s+\d+[.:]?\s*/i, "");
    const bare = heading.replace(/[.?!]+$/, "");
    if (body && bare && body.toLowerCase().startsWith(bare.toLowerCase())) body = body.slice(bare.length).replace(/^[.?!:]*\s*/, "");
    if (heading && !/[.?!]$/.test(heading)) heading += ".";
    const caption = layout([
      ...(heading ? [{ text: heading + " ", face: "SansBold", color: C.navy }] : []),
      ...(body ? [{ text: body, face: "Sans" }] : []),
    ], 9.2, TW, C.ink);
    const captionH = Math.max(caption.length * 13.3, 12);
    const frame = 6 + 1.4 + 8 + 8 + captionH + 14;
    const imageH = Math.min(W * ratio, BOTTOM - TOP - frame);
    return {
      height: frame + imageH,
      draw: () => {
        if (!atTop()) y += 6;
        rule(y, 1.4, C.navy);
        y += 1.4 + 8;
        doc.image(img, M, y, { fit: [W, imageH], align: "center", valign: "center" });
        y += imageH + 8;
        label(`FIGURE ${number}`, M, y + 1, 7.8, { color: C.teal, spacing: 0.94 });
        drawLines(caption, TX, y, 9.2, 13.3);
        y += captionH + 14;
      },
    };
  };

  const chartFloat = (spec: Chart): Float | null => {
    const rows = spec.data || [];
    if (!rows.length) return null;
    const title = layout([{ text: spec.title, face: "SansBold" }], 11.6, W, C.navy);
    const description = spec.description ? layout([{ text: spec.description, face: "Sans" }], 9.2, W, C.muted) : [];
    const LABEL_W = 170, VALUE_W = 64, BAR_X = M + LABEL_W, BAR_W = W - LABEL_W - VALUE_W - 8;
    const bars = rows.map((row) => {
      const name = layout([{ text: row.name, face: "Sans" }], 9.2, LABEL_W - 10, C.ink);
      return { row, name, height: Math.max(22, name.length * 12.6 + 8) };
    });
    const maximum = Math.max(1, spec.yMax || 0, ...rows.map((row) => Number(row.value) || 0));
    const height = 6 + 1.4 + 10 + title.length * 15 + 4 + (description.length ? description.length * 13 + 8 : 0)
      + bars.reduce((sum, bar) => sum + bar.height, 0) + 16;
    return {
      height,
      draw: () => {
        if (!atTop()) y += 6;
        rule(y, 1.4, C.navy);
        y += 1.4 + 10;
        y = drawLines(title, M, y, 11.6, 15) + 4;
        if (description.length) y = drawLines(description, M, y, 9.2, 13) + 8;
        for (const bar of bars) {
          const value = Number(bar.row.value) || 0;
          drawLines(bar.name, M, y + 4, 9.2, 12.6);
          doc.save().rect(BAR_X, y + 6, BAR_W * Math.max(0, value / maximum), 10).fill(C.teal).restore();
          label(String(value) + (spec.unit ? (spec.unit === "%" ? "%" : " " + spec.unit) : ""), PAGE_W - M - VALUE_W, y + 4.5, 9.2,
            { face: "SansMedium", color: C.ink, width: VALUE_W, align: "right" });
          y += bar.height;
        }
        y += 16;
      },
    };
  };

  const placeTable = (rows: string[][]) => {
    if (!rows.length) return;
    flushWaiting();
    const count = Math.max(1, ...rows.map((row) => row.length));
    const widths = count === 5
      ? [0.24, 0.19, 0.19, 0.19, 0.19].map((share) => share * W)
      : Array.from({ length: count }, (_, i) => (i === 0 ? W * 0.3 : (W * 0.7) / (count - 1 || 1)));
    const cells = (row: string[], header: boolean) => widths.map((width, i) =>
      layout([{ text: header ? (row[i] || "").toUpperCase() : row[i] || "", face: header || i === 0 ? "SansBold" : "Sans" }],
        header ? 7.8 : 9, width - 10, header ? C.navy : C.ink));
    const rowHeight = (lines: Lines[], header: boolean) =>
      Math.max(...lines.map((cell) => cell.length)) * (header ? 11 : 12.6) + 10;
    const drawRow = (lines: Lines[], header: boolean) => {
      const h = rowHeight(lines, header);
      rule(y, header ? 1.4 : 0.6, header ? C.navy : C.line);
      let x = M;
      lines.forEach((cell, i) => {
        drawLines(cell, x + 4, y + 6, header ? 7.8 : 9, header ? 11 : 12.6);
        x += widths[i];
      });
      y += h;
    };
    const header = cells(rows[0], true);
    const body = rows.slice(1).map((row) => cells(row, false));
    if (!atTop()) y += 6;
    if (y + rowHeight(header, true) + (body[0] ? rowHeight(body[0], false) : 0) > BOTTOM) breakPage();
    drawRow(header, true);
    for (const row of body) {
      if (y + rowHeight(row, false) > BOTTOM) {
        rule(y);
        breakPage();
        drawRow(header, true); // The column names repeat on a new page.
      }
      drawRow(row, false);
    }
    rule(y);
    y += 16;
  };

  // Load every figure before laying out, so a missing one stops the download early.
  const floats = new Map<Piece, Float | null>();
  for (const piece of pieces) {
    if (piece.kind === "figure") floats.set(piece, await figureFloat(piece));
    if (piece.kind === "chart") floats.set(piece, chartFloat(piece.spec));
  }

  for (const piece of pieces) {
    if (piece.kind === "heading") placeHeading(piece.text, piece.depth);
    else if (piece.kind === "text") {
      placeText(layout(piece.runs, BODY_SIZE, TW), TX, BODY_SIZE, BODY_LEAD, PARA_GAP);
    } else if (piece.kind === "quote") {
      placeText(layout(piece.runs, BODY_SIZE, TW - 16, C.muted), TX + 16, BODY_SIZE, BODY_LEAD, PARA_GAP);
    } else if (piece.kind === "item") {
      const lines = layout(piece.runs, BODY_SIZE, TW - 16);
      if (y + 2 * BODY_LEAD > BOTTOM) breakPage();
      label(piece.marker, TX, y, BODY_SIZE, { face: "Serif", color: C.teal });
      placeText(lines, TX + 16, BODY_SIZE, BODY_LEAD, 6);
    } else if (piece.kind === "table") placeTable(piece.rows);
    else {
      const float = floats.get(piece);
      if (float) placeFloat(float);
    }
  }
  flushWaiting();

  // ---------- End matter: references in a full-width box, then the note ----------
  const refs = post.references ?? CITATIONS_BY_SLUG[post.slug] ?? [];
  if (refs.length) {
    const PAD_X = 14, NUM_W = 18, GAP = 10, SIZE = 8.8, LEAD = 12.5, ITEM_GAP = 5.2;
    const textW = W - 2 * PAD_X - NUM_W - GAP;
    const items = refs.map((ref) => {
      const text = tidy([ref.title, ref.detail].filter(Boolean).join(" "));
      const runs: Run[] = [{ text, face: "Sans" }];
      if (ref.url) runs.push({ text: " " + ref.url.replace(/^https?:\/\//, ""), face: "Sans", color: C.teal, link: ref.url });
      const lines = layout(runs, SIZE, textW, C.ink);
      return { id: String(ref.id), lines, height: lines.length * LEAD };
    });
    if (!atTop()) y += 18;
    let index = 0, first = true;
    while (index < items.length) {
      const top = y, head = 3 + 12 + 8.2 + 10;
      let used = head, end = index;
      while (end < items.length && top + used + items[end].height + 13 <= BOTTOM) {
        used += items[end].height + ITEM_GAP;
        end++;
      }
      if (end === index) { newPage(); continue; }
      used -= ITEM_GAP;
      doc.save().rect(M, top, W, used + 13).fill(C.tint).restore();
      rule(top, 3, C.navy);
      label(first ? "REFERENCES" : "REFERENCES, CONTINUED", M + PAD_X, top + 15, 8.2, { color: C.navy, spacing: 1.15 });
      let itemY = top + head;
      for (const item of items.slice(index, end)) {
        label(item.id, M + PAD_X, itemY, SIZE, { color: C.teal, width: NUM_W, align: "right" });
        drawLines(item.lines, M + PAD_X + NUM_W + GAP, itemY, SIZE, LEAD);
        itemY += item.height + ITEM_GAP;
      }
      y = top + used + 13;
      index = end;
      first = false;
      if (index < items.length) newPage();
    }
  }
  const note = layout([{
    text: "This article explains published research for a general audience. It is for information only and is not medical advice. © "
      + new Date().getUTCFullYear() + " " + site.name + ". Free to read.",
    face: "Sans",
  }], 9, W - 52, C.ink);
  if (y + 16 + 9 + note.length * 13 > BOTTOM) newPage();
  else y += 16;
  rule(y);
  y += 9;
  label("NOTE", M, y + 1, 7.2, { spacing: 0.86 });
  drawLines(note, M + 52, y, 9, 13);

  const range = doc.bufferedPageRange();
  return { first, last: range.start + range.count - 1 };
}

// ---------- Full issue: the journal as one printed volume ----------
// Type colors on the navy cover and back page.
const ON_NAVY = { text: "#FFFFFF", soft: "#C3CBDD", accent: "#8ED1CC" };
// A cover photo that carries a detail near one edge (a scale bar) is cropped from that side.
const COVER_ALIGN: Record<string, "center" | "right"> = {
  "/covers/creatine-crystals-urine-2019.jpg": "right",
};
// The short credit printed on the cover; the full text about the cover is on the inside cover.
const COVER_CREDIT: Record<string, string> = {
  "/covers/creatine-crystals-urine-2019.jpg": "On the cover · Creatine crystals in urine · © 2019 International Society of Nephrology",
  "/covers/insulin-crystals.webp": "On the cover · Crystals of insulin · Antonio Romero / Science Photo Library",
};
const STANDARDS_NOTE = "The Abyss explains published research to general readers. It does not conduct original research, and nothing it publishes is medical advice. Every factual claim in an article is tied to a published source, and each article closes with a numbered, linked reference list. Before publication, each article is checked line by line against its sources by a second reader. When we get something wrong, we correct it in place and add a dated note.";
const DEFAULT_EDITOR_LETTER = "Below the headlines, into the evidence. This issue brings together published articles and their sources. Read the research, consider its limits, and follow the evidence at your own pace.";

/**
 * The full issue, set like a printed journal: the white cover from the website, the inside cover
 * (about the cover and the journal), contents with page numbers, From the Editor, every
 * article in the single-article layout with page numbers running straight through, and
 * a back page about The Abyss.
 */
async function issuePrintPdf(issue: JournalIssue, posts: Post[]): Promise<Buffer> {
  const { doc, complete } = await printDocument({
    Title: `${site.name}, ${issue.label}`, Author: site.name,
    Subject: `Volume ${issue.volume}, Number ${issue.number}. ${site.supportingDescription}`,
  });
  const kit = printKit(doc);
  const { host, layout, drawLines, label, rule, drawWatermark } = kit;
  const issueLine = `Vol. ${issue.volume} · No. ${issue.number} · ${issue.label}`;
  const editor = issue.editorName === site.name ? "TJ" : issue.editorName;
  const pageIndex = () => doc.bufferedPageRange().start + doc.bufferedPageRange().count - 1;
  const paperPage = () => { doc.addPage(); drawWatermark(); return pageIndex(); };
  const navyPage = () => { doc.addPage(); doc.rect(0, 0, PAGE_W, PAGE_H).fill(C.navy); return pageIndex(); };
  // "The Abyss" as on the web cover: "The" in italic, "Abyss" upright.
  const masthead = (x: number, yy: number, size: number, color: string) => {
    label("The", x, yy, size, { face: "SerifItalic", color });
    const the = doc.font("SerifItalic").fontSize(size).widthOfString("The ");
    label("Abyss", x + the, yy, size, { face: "SerifMedium", color });
  };

  // ---------- Cover: the white cover from the website, set on the whole page ----------
  // The same parts in the same order as IssueCover: the brand and issue corners, the name,
  // the tagline, the photo band with its color stripe and credit, the issue number beside
  // the articles, and the footer line.
  doc.addPage();
  doc.rect(0, 0, PAGE_W, PAGE_H).fill("#FFFFFF");
  const CV = { stripe: "#1B2A55", purple: "#2B0E4C", muted: "#6B645D", border: "#D8D2C5" };
  const coverSource = issueCoverImage(issue);
  const isCreatinePhoto = coverSource === "/covers/creatine-crystals-urine-2019.jpg";
  const logo = await imageBuffer("/brand/abyss-logo.png").catch(() => null);

  // Top corners: two lines of small capitals on each side, the month first on the right.
  const CORNER = 9, CORNER_LEAD = 12.6, CORNER_SPACING = 0.72, LOGO = 34;
  let y = 52;
  if (logo) doc.image(logo, M, y, { fit: [LOGO, LOGO] });
  const brandX = logo ? M + LOGO + 9 : M, cornerY = y + LOGO / 2 - CORNER_LEAD + 1;
  label("A SCIENCE JOURNAL", brandX, cornerY, CORNER, { color: C.teal, spacing: CORNER_SPACING });
  label("FOR EVERYONE", brandX, cornerY + CORNER_LEAD, CORNER, { color: C.teal, spacing: CORNER_SPACING });
  label(issue.label.toUpperCase(), M, cornerY, CORNER, { color: C.navy, spacing: CORNER_SPACING, width: W, align: "right" });
  label(`VOL. ${issue.volume} · NO. ${issue.number}`, M, cornerY + CORNER_LEAD, CORNER,
    { color: CV.muted, spacing: CORNER_SPACING, width: W, align: "right" });

  // The name, centered: "The" in italic, "Abyss" upright, set a little tight as on the web.
  const NAME = 80, NAME_SPACING = -1.6;
  y += LOGO + 14;
  const nameWidth = (text: string, face: string) =>
    doc.font(face).fontSize(NAME).widthOfString(text, { characterSpacing: NAME_SPACING });
  const theWidth = nameWidth("The ", "SerifItalic");
  const nameX = (PAGE_W - theWidth - nameWidth("Abyss", "SerifMedium")) / 2;
  label("The", nameX, y, NAME, { face: "SerifItalic", color: C.navy, spacing: NAME_SPACING });
  label("Abyss", nameX + theWidth, y, NAME, { face: "SerifMedium", color: C.navy, spacing: NAME_SPACING });
  y += NAME + 8;
  label(site.tagline, M, y, 14, { face: "SerifItalic", color: CV.muted, width: W, align: "center" });

  // The photo band: a 16% color stripe, then the photo at 4:3.
  y += 14 + 38;
  const STRIPE_W = W * 0.16, PHOTO_X = M + STRIPE_W, PHOTO_W = W - STRIPE_W, PHOTO_H = Math.round(PHOTO_W * 0.75);
  const CAPTION_H = 26;
  // The credit shrinks to fit the photo width on one line.
  const captionSize = (text: string) => {
    let size = 6.6;
    while (size > 5 && doc.font("SansBold").fontSize(size).widthOfString(text, { characterSpacing: size * 0.1 }) > PHOTO_W - 24) size -= 0.2;
    return size;
  };
  const bandH = PHOTO_H + (isCreatinePhoto ? CAPTION_H : 0);
  doc.rect(M, y, STRIPE_W, bandH).fill(isCreatinePhoto ? CV.purple : CV.stripe);
  // A photo stays a JPEG in the PDF: as a PNG the cover alone would weigh several megabytes.
  const coverImage = coverSource ? await imageBuffer(coverSource) : null;
  const cover = coverImage ? await sharp(coverImage).flatten({ background: CV.purple }).jpeg({ quality: 88 }).toBuffer() : null;
  const firstCode = posts[0]?.articleCode;
  const caption = [coverSource ? COVER_CREDIT[coverSource] ?? "On the cover" : "", firstCode]
    .filter(Boolean).join(" · ").toUpperCase();
  if (cover && isCreatinePhoto) {
    // The whole micrograph, scale bar included, with the credit on a strip of the stripe's purple below it.
    doc.rect(PHOTO_X, y, PHOTO_W, bandH).fill(CV.purple);
    doc.image(cover, PHOTO_X, y, { fit: [PHOTO_W, PHOTO_H], align: "center", valign: "center" });
    const size = captionSize(caption);
    label(caption, PHOTO_X + 12, y + PHOTO_H + (CAPTION_H - size) / 2 - 1, size, { color: "#FFFFFF", spacing: size * 0.1 });
  } else {
    doc.save().rect(PHOTO_X, y, PHOTO_W, PHOTO_H).clip();
    if (cover) {
      doc.image(cover, PHOTO_X, y, { cover: [PHOTO_W, PHOTO_H], align: COVER_ALIGN[coverSource!] ?? "center", valign: "center" });
      // A light shade along the foot keeps the white credit readable on a bright photo.
      const shade = doc.linearGradient(0, y + PHOTO_H - 46, 0, y + PHOTO_H);
      shade.stop(0, "#000000", 0).stop(1, "#000000", 0.45);
      doc.rect(PHOTO_X, y + PHOTO_H - 46, PHOTO_W, 46).fill(shade);
    } else {
      doc.rect(PHOTO_X, y, PHOTO_W, PHOTO_H).fill(C.navy);
    }
    doc.restore();
    if (caption) label(caption, PHOTO_X + 12, y + PHOTO_H - 18, captionSize(caption), { color: "#FFFFFF", spacing: captionSize(caption) * 0.1 });
  }

  // The issue number beside the articles in the issue.
  y += bandH + 40;
  const NUMBER = 104, VOL_SIZE = 8.6;
  const volLine = `VOL. ${issue.volume} · ${issue.label}`.toUpperCase();
  const numberColumn = Math.max(
    doc.font("SerifItalic").fontSize(NUMBER).widthOfString(String(issue.number).padStart(2, "0")),
    doc.font("SansBold").fontSize(VOL_SIZE).widthOfString(volLine, { characterSpacing: 1 }),
  );
  label(String(issue.number).padStart(2, "0"), M - 3, y - 12, NUMBER, { face: "SerifItalic", color: C.navy });
  label(volLine, M, y + NUMBER * 0.74, VOL_SIZE, { color: CV.muted, spacing: 1 });
  const articleX = M + numberColumn + 28, articleW = M + W - articleX;
  let articleY = y + 2;
  for (const post of posts) {
    label((post.articleType || "Research article").toUpperCase(), articleX, articleY, VOL_SIZE, { color: C.teal, spacing: 1.2 });
    const title = layout([{ text: post.title, face: "Serif" }], 17, articleW, C.ink);
    articleY = drawLines(title, articleX, articleY + 15, 17, 22) + 20;
  }

  // The footer line, as on the web cover.
  const FOOT_Y = PAGE_H - 46;
  rule(FOOT_Y - 10, 0.75, CV.border);
  label("THE RESEARCH YOU NEED TO MAKE INFORMED DECISIONS", M, FOOT_Y, 7, { face: "Sans", color: CV.muted, spacing: 0.42 });
  label("SOURCED TO PEER-REVIEWED RESEARCH", M, FOOT_Y, 7, { face: "Sans", color: CV.muted, spacing: 0.42, width: W, align: "right" });

  // ---------- Inside cover: about the cover, then the journal's details ----------
  const insideCover = paperPage();
  y = TOP;
  label("ABOUT THE COVER", M, y, 8.2, { color: C.teal, spacing: 1.15 });
  y += 18;
  if (issue.coverTitle?.trim()) {
    y = drawLines(layout([{ text: issue.coverTitle.trim(), face: "SerifMedium" }], 22, W, C.navy), M, y, 22, 26) + 10;
  }
  y = drawLines(layout([{ text: issueCoverDescription(issue), face: "Serif" }], BODY_SIZE, W), M, y, BODY_SIZE, BODY_LEAD) + 30;
  rule(y, 2, C.navy);
  y += 16;
  masthead(M, y, 26, C.navy);
  y += 36;
  y = drawLines(layout([{ text: site.description, face: "Serif" }], 10.6, W, C.ink), M, y, 10.6, 15.5) + 16;
  const details: { term: string; value: string; link?: string }[] = [
    { term: "Issue", value: `Volume ${issue.volume}, Number ${issue.number} · ${issue.label}` },
    { term: "Editor", value: editor },
    { term: "Read online", value: `${host}${issuePath(issue)}`, link: `${publicationUrl()}${issuePath(issue)}` },
    { term: "Standards", value: `${host}/editorial-standards`, link: `${publicationUrl()}/editorial-standards` },
    { term: "Corrections", value: `${host}/corrections · ${site.correctionsEmail}`, link: `${publicationUrl()}/corrections` },
    { term: "Newsletter", value: `${host}/newsletter`, link: `${publicationUrl()}/newsletter` },
  ];
  for (const detail of details) {
    rule(y);
    label(detail.term.toUpperCase(), M, y + 8, 7, { spacing: 0.7 });
    y = drawLines(layout([{ text: detail.value, face: "SansMedium", link: detail.link, color: detail.link ? C.teal : undefined }], 9.2, W - 110, C.ink),
      M + 110, y + 6.5, 9.2, 12.6) + 7;
  }
  rule(y);

  // ---------- Contents: reserved now, filled in once every page number is known ----------
  const contentsPage = paperPage();

  // ---------- From the Editor ----------
  const editorPage = paperPage();
  doc.addNamedDestination("from-the-editor");
  y = TOP;
  label("FROM THE EDITOR", M, y, 8.2, { color: C.teal, spacing: 1.15 });
  y += 18;
  y = drawLines(layout([{ text: "From the Editor", face: "SerifMedium" }], 29, W, C.navy), M, y, 29, 31.3) + 6;
  rule(y, 2, C.navy);
  y += 24;
  const letter = (issue.editorLetter?.trim() || DEFAULT_EDITOR_LETTER).split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  for (const paragraph of letter) {
    for (const line of layout([{ text: paragraph, face: "Serif" }], BODY_SIZE + 0.8, TW)) {
      if (y + BODY_LEAD > BOTTOM) { paperPage(); y = TOP; }
      drawLines([line], TX, y, BODY_SIZE + 0.8, BODY_LEAD + 1);
      y += BODY_LEAD + 1;
    }
    y += PARA_GAP + 2;
  }
  if (y + 50 > BOTTOM) { paperPage(); y = TOP; }
  label(editor, TX, y + 8, 15, { face: "SerifItalic", color: C.navy });
  label(`EDITOR, ${site.name.toUpperCase()}`, TX, y + 30, 7.4, { spacing: 0.9 });
  const editorLast = pageIndex();

  // ---------- The articles, each from a new page ----------
  const articles: { post: Post; first: number; last: number }[] = [];
  for (const [index, post] of posts.entries()) {
    const pages = await drawArticle(doc, kit, post, issue);
    doc.switchToPage(pages.first);
    doc.addNamedDestination(`article-${index + 1}`);
    doc.switchToPage(pages.last);
    articles.push({ post, ...pages });
  }

  // ---------- Back page: about The Abyss ----------
  const backPage = navyPage();
  doc.addNamedDestination("about-the-abyss");
  y = 150;
  masthead(M - 2, y, 54, ON_NAVY.text);
  y += 72;
  label(site.tagline, M, y, 14, { face: "SerifItalic", color: ON_NAVY.text });
  y += 40;
  rule(y, 0.6, ON_NAVY.soft);
  y += 22;
  y = drawLines(layout([{ text: site.description, face: "Serif" }], 13, 400, ON_NAVY.text), M, y, 13, 19.5) + 16;
  y = drawLines(layout([{ text: STANDARDS_NOTE, face: "Sans" }], 9.6, 400, ON_NAVY.soft), M, y, 9.6, 14.4) + 30;
  for (const [term, value, link] of [
    ["Read free", host, publicationUrl()],
    ["Newsletter", `${host}/newsletter`, `${publicationUrl()}/newsletter`],
    ["Corrections", site.correctionsEmail, `mailto:${site.correctionsEmail}`],
  ] as const) {
    label(term.toUpperCase(), M, y + 1, 7.2, { color: ON_NAVY.accent, spacing: 1 });
    drawLines(layout([{ text: value, face: "SansMedium", link }], 10, 300, ON_NAVY.text), M + 100, y, 10, 13);
    y += 24;
  }
  label(`© ${issue.year} ${site.name} · ${issueLine}`, M, PAGE_H - 34, 7.6, { face: "Sans", color: ON_NAVY.soft, spacing: 0.6 });

  // ---------- Fill in the contents ----------
  // Page numbers count the cover as page 1, as in a printed journal.
  const pageNumber = (index: number) => String(index + 1);
  doc.switchToPage(contentsPage);
  y = TOP;
  label(issueLine.toUpperCase(), M, y, 8.2, { color: C.teal, spacing: 1.15 });
  y += 18;
  y = drawLines(layout([{ text: "Contents", face: "SerifMedium" }], 34, W, C.navy), M, y, 34, 36) + 4;
  rule(y, 2, C.navy);
  y += 14;
  const NUMBER_W = 40;
  const frontEntry = (title: string, page: number, destination: string) => {
    label(title, M, y, 10.5, { face: "SansMedium", color: C.navy });
    label(pageNumber(page), M, y, 10.5, { face: "SansMedium", color: C.teal, width: W, align: "right" });
    doc.goTo(M, y - 2, W, 16, destination);
    y += 18;
    rule(y - 4);
  };
  frontEntry("From the Editor", editorPage, "from-the-editor");
  y += 14;
  label("ARTICLES", M, y, 7.6, { color: C.muted, spacing: 1.1 });
  y += 18;
  for (const [index, { post, first }] of articles.entries()) {
    const top = y;
    label((post.articleType || "Research article").toUpperCase(), M, y, 7.6, { color: C.teal, spacing: 1.1 });
    y += 13;
    y = drawLines(layout([{ text: post.title, face: "SerifMedium" }], 17, W - NUMBER_W, C.navy), M, y, 17, 20.5) + 3;
    if (post.excerpt) y = drawLines(layout([{ text: post.excerpt, face: "SerifItalic" }], 11, W - NUMBER_W, C.muted), M, y, 11, 15) + 4;
    label([post.author || site.name, post.articleCode, post.readingTime ? `${post.readingTime} min read` : ""].filter(Boolean).join(" · "),
      M, y, 8.2, { face: "Sans", color: C.muted, spacing: 0.3 });
    label(pageNumber(first), M, top + 12, 17, { face: "SerifMedium", color: C.teal, width: W, align: "right" });
    y += 14;
    doc.goTo(M, top - 2, W, y - top, `article-${index + 1}`);
    rule(y + 4);
    y += 22;
  }
  frontEntry("About The Abyss", backPage, "about-the-abyss");

  // ---------- Running heads and folios ----------
  const imprint = issueImprint(host, issue);
  const range = doc.bufferedPageRange();
  for (let page = range.start; page < range.start + range.count; page++) {
    if (page === range.start || page === backPage) continue; // The cover and back page carry none.
    doc.switchToPage(page);
    const article = articles.find((entry) => page >= entry.first && page <= entry.last);
    const head = article
      ? page > article.first ? article.post.title : undefined
      : page === insideCover ? undefined
      : page === contentsPage ? `${site.name} · Contents`
      : page >= editorPage && page <= editorLast ? `${site.name} · From the Editor` : undefined;
    kit.furniture({ head, code: article ? article.post.articleCode : issue.label.toUpperCase(), imprint, folio: pageNumber(page) });
  }
  doc.end();
  return complete;
}
