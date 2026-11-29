import type { AbstractSection } from "@/lib/types";

/**
 * The Articles page shows a short answer for each article. It is stored as one
 * extra labelled section inside the article's `abstract` (At a glance) data, so
 * no database column is needed, and it is split off again on reading so the
 * At a glance box and the PDF never show it.
 */
export const SHORT_ANSWER_LABEL = "Short answer";

const isShortAnswer = (section: AbstractSection) => section.label === SHORT_ANSWER_LABEL;

/** Reading: separate the short answer from the At a glance sections. */
export function splitShortAnswer(abstract: AbstractSection[] | null | undefined) {
  if (!abstract) return { abstract: abstract ?? null, shortAnswer: null };
  const shortAnswer = abstract.find(isShortAnswer)?.text?.trim() || null;
  const rest = abstract.filter((section) => !isShortAnswer(section));
  return { abstract: rest.length ? rest : null, shortAnswer };
}

/** Saving: put the short answer back alongside the At a glance sections. */
export function mergeShortAnswer(
  abstract: AbstractSection[] | null | undefined,
  shortAnswer: string | null | undefined,
): AbstractSection[] | null {
  const rest = (abstract ?? []).filter((section) => !isShortAnswer(section));
  const text = shortAnswer?.trim();
  const merged = text ? [...rest, { label: SHORT_ANSWER_LABEL, text }] : rest;
  return merged.length ? merged : null;
}
