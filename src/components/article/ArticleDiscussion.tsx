"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";

type DiscussionComment = {
  id: string;
  articleId: string;
  name: string;
  body: string;
  createdAt: string;
};

function displayDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Three ways in: each one focuses the comment box with a matching prompt. */
const PROMPTS = [
  { id: "question", label: "Ask about the evidence", placeholder: "What would you like to know about the evidence?" },
  { id: "study", label: "Suggest a study", placeholder: "Which study should we look at? A title or link helps." },
  { id: "unclear", label: "Something unclear?", placeholder: "Which part was unclear, and what would help?" },
] as const;

function initialFor(name: string) {
  return name.trim().charAt(0).toUpperCase() || "?";
}

export function ArticleDiscussion({ articleId }: { articleId: string }) {
  const endpoint = useMemo(
    () => `/api/comments?articleId=${encodeURIComponent(articleId)}`,
    [articleId],
  );
  const [comments, setComments] = useState<DiscussionComment[]>([]);
  const [draftName, setDraftName] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [website, setWebsite] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [prompt, setPrompt] = useState<(typeof PROMPTS)[number] | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNote("");

    fetch(endpoint, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load comments.");
        return (await response.json()) as { comments?: DiscussionComment[] };
      })
      .then((payload) => {
        if (!cancelled) setComments(Array.isArray(payload.comments) ? payload.comments : []);
      })
      .catch(() => {
        if (!cancelled) setNote("Comments are temporarily unavailable.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  async function submitComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draftName.trim();
    const body = draftBody.trim();
    if (!name || !body || posting) return;

    setPosting(true);
    setNote("");
    try {
      const response = await fetch("/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ articleId, name, body, website }),
      });
      const payload = (await response.json()) as {
        error?: string;
        comment?: DiscussionComment | null;
      };
      if (!response.ok) throw new Error(payload.error || "Could not post comment.");

      if (payload.comment) {
        setComments((current) => [...current, payload.comment as DiscussionComment]);
      }
      setDraftBody("");
      setWebsite("");
      setNote("Your comment has been published.");
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not post comment.");
    } finally {
      setPosting(false);
    }
  }

  const commentCountLabel = loading
    ? "Loading"
    : comments.length === 1
      ? "1 comment"
      : `${comments.length} comments`;

  const noteIsError = note.startsWith("Could") || note.includes("unavailable");

  return (
    <section id="comments" className="discussion" aria-labelledby="discussion-heading">
      <div className="discussion-head">
        <h2 id="discussion-heading">Join the discussion</h2>
        <span className="discussion-count">{commentCountLabel}</span>
      </div>
      <p className="discussion-lede">
        Ask about the evidence, point us to a study we may have missed, or tell us what was unclear.
      </p>

      <div className="discussion-prompts" role="group" aria-label="What would you like to do?">
        {PROMPTS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={prompt?.id === item.id}
            onClick={() => {
              setPrompt(item);
              bodyRef.current?.focus();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      <form className="discussion-form" onSubmit={submitComment}>
        <label className="discussion-field discussion-field-name">
          <span>Your name</span>
          <input
            type="text"
            required
            maxLength={80}
            placeholder="Shown with your comment"
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
          />
        </label>

        <label className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden" aria-hidden="true">
          Website
          <input
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(event) => setWebsite(event.target.value)}
          />
        </label>

        <label className="discussion-field">
          <span>Comment</span>
          <textarea
            ref={bodyRef}
            required
            rows={5}
            maxLength={4000}
            placeholder={prompt?.placeholder ?? "What would you add to the discussion?"}
            value={draftBody}
            onChange={(event) => setDraftBody(event.target.value)}
          />
        </label>

        <div className="discussion-form-foot">
          <p role="status" aria-live="polite" className={noteIsError ? "discussion-note-error" : undefined}>
            {note ||
              "No account or email needed. Please keep it respectful; we cannot give personal medical advice."}
          </p>
          <button type="submit" disabled={posting || !draftName.trim() || !draftBody.trim()}>
            {posting ? "Publishing…" : "Publish comment"}
          </button>
        </div>
      </form>

      {comments.length > 0 ? (
        <ol className="discussion-list">
          {comments.map((comment) => (
            <li key={comment.id}>
              <span className="discussion-initial" aria-hidden="true">
                {initialFor(comment.name)}
              </span>
              <div>
                <p className="discussion-meta">
                  <strong>{comment.name}</strong>
                  <time dateTime={comment.createdAt}>{displayDate(comment.createdAt)}</time>
                </p>
                <p className="discussion-body">{comment.body}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : loading ? (
        <p className="discussion-empty">Loading the discussion…</p>
      ) : (
        <p className="discussion-empty">No comments yet. The first question often helps the next reader too.</p>
      )}
    </section>
  );
}
