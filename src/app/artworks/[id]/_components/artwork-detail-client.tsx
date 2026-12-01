"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { ArtworkPermission, ArtworkStatus, ModerationStatus } from "@/types";

/** Must match SHARE_HEADER in lib/fan/share-token (server-only module). */
const SHARE_HEADER = "x-artwork-share";

interface ArtworkDetailClientProps {
  artworkId: string;
  initialLikeCount: number;
  initialIsLiked: boolean;
  permission: ArtworkPermission;
  isOwner: boolean;
  isAuthenticated: boolean;
  campaignSlug: string;
  artworkTitle: string;
  /** Current status; owners of an unpublished artwork get a Publish control. */
  status?: ArtworkStatus;
  moderationStatus?: ModerationStatus;
  /** Creator only: the current unlisted share link (null when not shared). */
  ownerShareUrl?: string | null;
  /** A visitor's valid share token, sent with likes and reports on an unlisted artwork. */
  viewerShareToken?: string | null;
}

type PermissionOption = ArtworkPermission;

export function ArtworkDetailClient({
  artworkId,
  initialLikeCount,
  initialIsLiked,
  permission: initialPermission,
  isOwner,
  isAuthenticated,
  campaignSlug,
  artworkTitle,
  status: initialStatus = "published",
  moderationStatus = "approved",
  ownerShareUrl = null,
  viewerShareToken = null,
}: ArtworkDetailClientProps) {
  const router = useRouter();
  const [status, setStatus] = useState<ArtworkStatus>(initialStatus);
  const [isPublishing, startPublishTransition] = useTransition();
  const [isSharing, startShareTransition] = useTransition();
  const shareHeaders: Record<string, string> = viewerShareToken ? { [SHARE_HEADER]: viewerShareToken } : {};

  // Publish (or ask for another review). The server applies the campaign's moderation policy.
  const handlePublish = () => {
    if (!isOwner) return;
    startPublishTransition(async () => {
      const res = await fetch(`/api/artworks/${artworkId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ status: "published" }),
      });
      if (res.ok) {
        setStatus("published");
        router.refresh();
      } else {
        setError("Failed to publish artwork");
      }
    });
  };

  // Owner: reset (rotate) or stop (revoke) the unlisted share link.
  const handleShareLink = (action: "rotate" | "revoke") => {
    if (!isOwner) return;
    startShareTransition(async () => {
      const res = await fetch(`/api/artworks/${artworkId}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        setNotice(action === "rotate" ? "New share link created. Earlier links no longer work." : "Sharing stopped. The old link no longer works.");
        router.refresh();
      } else {
        setError("Failed to update the share link");
      }
    });
  };

  const [likeCount, setLikeCount] = useState(initialLikeCount);
  const [isLiked, setIsLiked] = useState(initialIsLiked);
  const [permission, setPermission] = useState<ArtworkPermission>(initialPermission);
  const [showFlagModal, setShowFlagModal] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [flagReason, setFlagReason] = useState("");
  const [copied, setCopied] = useState(false);

  const [isLiking, startLikeTransition] = useTransition();
  const [isDeleting, startDeleteTransition] = useTransition();
  const [isTogglingPermission, startPermissionTransition] = useTransition();
  const [isFlagging, startFlagTransition] = useTransition();

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const closeFlag = () => {
    setShowFlagModal(false);
    setFlagReason("");
  };

  // Like / Unlike
  const handleLike = () => {
    if (!isAuthenticated) {
      router.push(`/login?redirect=/artworks/${artworkId}`);
      return;
    }
    startLikeTransition(async () => {
      const method = isLiked ? "DELETE" : "POST";
      const res = await fetch(`/api/artworks/${artworkId}/like`, { method, credentials: "include", headers: shareHeaders });
      if (res.ok) {
        setIsLiked(!isLiked);
        setLikeCount((prev) => (isLiked ? prev - 1 : prev + 1));
      }
    });
  };

  // Share: the creator copies the current share link of an unlisted artwork;
  // everyone else copies the page they are on.
  const handleShare = async () => {
    const url = ownerShareUrl ? new URL(ownerShareUrl, window.location.origin).toString() : window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback: do nothing
    }
  };

  // Visibility toggle (the server issues or clears the share link)
  const handlePermissionChange = (newPermission: PermissionOption) => {
    if (!isOwner) return;
    startPermissionTransition(async () => {
      const res = await fetch(`/api/artworks/${artworkId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ permission: newPermission }),
      });
      if (res.ok) {
        setPermission(newPermission);
        router.refresh();
      } else {
        setError("Failed to update visibility");
      }
    });
  };

  // Delete
  const handleDelete = () => {
    startDeleteTransition(async () => {
      const res = await fetch(`/api/artworks/${artworkId}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (res.ok) {
        router.push("/me/artworks");
      } else {
        setError("Failed to delete artwork");
        setShowDeleteConfirm(false);
      }
    });
  };

  // Flag: recorded for moderators; the artwork is not hidden by a report alone.
  const handleFlag = () => {
    if (!flagReason.trim()) return;
    startFlagTransition(async () => {
      const res = await fetch(`/api/artworks/${artworkId}/flag`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...shareHeaders },
        credentials: "include",
        body: JSON.stringify({ reason: flagReason }),
      });
      if (res.ok) {
        closeFlag();
        setNotice("Thanks — moderators will review your report.");
      } else if (res.status === 409) {
        closeFlag();
        setNotice("You have already reported this artwork. Moderators will review it.");
      } else {
        setError("Failed to submit flag report");
      }
    });
  };

  const permissionLabels: Record<ArtworkPermission, string> = {
    public: "Public",
    unlisted: "Unlisted",
    private: "Private",
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div role="status" className="px-4 py-3 border border-emerald-500/40 text-sm text-emerald-400">
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="px-4 py-3 border border-[var(--color-accent)] text-sm text-[var(--color-accent)]"
        >
          {error}
        </div>
      )}

      {/* Like & Share */}
      <div className="flex items-center gap-3">
        <button
          onClick={handleLike}
          disabled={isLiking}
          className={`flex items-center gap-2 px-4 py-2 border text-sm font-medium transition-all ${
            isLiked
              ? "border-[var(--color-accent)] text-[var(--color-accent)] bg-[rgba(228,73,66,0.08)]"
              : "border-[var(--color-border)] text-[var(--color-fg-muted)] hover:border-[var(--color-fg)]"
          }`}
          aria-label={isLiked ? "Unlike artwork" : "Like artwork"}
        >
          <svg
            viewBox="0 0 24 24"
            className="w-4 h-4"
            fill={isLiked ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
          <span className="font-mono">{likeCount}</span>
        </button>

        <button
          onClick={handleShare}
          className="flex items-center gap-2 px-4 py-2 border border-[var(--color-border)] text-sm font-medium text-[var(--color-fg-muted)] hover:border-[var(--color-fg)] transition-all"
          aria-label="Copy link to share"
        >
          <svg
            viewBox="0 0 24 24"
            className="w-4 h-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="18" cy="5" r="3" />
            <circle cx="6" cy="12" r="3" />
            <circle cx="18" cy="19" r="3" />
            <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
            <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
          </svg>
          {copied ? "Copied!" : "Share"}
        </button>

        {/* Flag (authenticated non-owners) */}
        {isAuthenticated && !isOwner && (
          <button
            onClick={() => setShowFlagModal(true)}
            className="ml-auto flex items-center gap-1.5 px-3 py-2 text-xs text-[var(--color-fg-subtle)] hover:text-[var(--color-accent)] transition-colors"
            aria-label="Report artwork"
          >
            <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
              <line x1="4" y1="22" x2="4" y2="15" />
            </svg>
            Report
          </button>
        )}
      </div>

      {/* Owner controls */}
      {isOwner && (
        <div className="border border-[var(--color-border)] p-4 space-y-4">
          <p className="caption-label text-[var(--color-fg-subtle)]">Owner Controls</p>

          {(status === "draft" || status === "saved") && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-xs text-[var(--color-fg-muted)]">
                Not published.{" "}
                {permission === "public"
                  ? "Publishing adds it to the campaign gallery."
                  : permission === "unlisted"
                    ? "Publishing keeps it out of the gallery; people with the link can view it."
                    : "It stays private until you also change the visibility."}
              </p>
              <Button size="sm" onClick={handlePublish} disabled={isPublishing}>
                {isPublishing ? "Publishing..." : "Publish"}
              </Button>
            </div>
          )}
          {status === "flagged" && (
            <p role="note" className="text-xs text-[var(--color-accent)]">
              A moderator hid this artwork after reports. Only you can see it.
            </p>
          )}
          {status === "published" && moderationStatus === "pending" && permission !== "private" && (
            <p role="note" className="text-xs text-amber-400">
              Waiting for review — only you can see it until a moderator approves it.
            </p>
          )}
          {status === "published" && moderationStatus === "removed" && (
            <div className="flex flex-wrap items-center gap-3">
              <p role="note" className="text-xs text-[var(--color-accent)]">
                Not approved by a moderator. Only you can see it.
              </p>
              <Button size="sm" variant="outline" onClick={handlePublish} disabled={isPublishing}>
                {isPublishing ? "Sending..." : "Ask for another review"}
              </Button>
            </div>
          )}

          {/* Unlisted share link */}
          {permission === "unlisted" && (
            <div className="space-y-2">
              <p className="text-xs text-[var(--color-fg-muted)]">
                {ownerShareUrl
                  ? "Anyone with this link can view the artwork. It never appears in the gallery."
                  : "Sharing is off: nobody else can open this artwork."}
              </p>
              {ownerShareUrl && (
                <input
                  readOnly
                  aria-label="Share link"
                  value={ownerShareUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full px-2 py-1.5 bg-transparent border border-[var(--color-border)] text-xs font-mono text-[var(--color-fg-muted)]"
                />
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => handleShareLink("rotate")} disabled={isSharing}>
                  {ownerShareUrl ? "Reset link" : "Create share link"}
                </Button>
                {ownerShareUrl && (
                  <Button size="sm" variant="ghost" onClick={() => handleShareLink("revoke")} disabled={isSharing}>
                    Stop sharing
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Visibility */}
          <div>
            <p className="text-xs text-[var(--color-fg-muted)] mb-2">Visibility</p>
            <div className="flex gap-2">
              {(["public", "unlisted", "private"] as ArtworkPermission[]).map((p) => (
                <button
                  key={p}
                  onClick={() => handlePermissionChange(p)}
                  disabled={isTogglingPermission || permission === p}
                  className={`px-3 py-1.5 text-xs font-medium border transition-all ${
                    permission === p
                      ? "border-[var(--color-fg)] bg-[var(--color-fg)] text-[var(--color-bg)]"
                      : "border-[var(--color-border)] text-[var(--color-fg-muted)] hover:border-[var(--color-fg-muted)]"
                  }`}
                >
                  {permissionLabels[p]}
                </button>
              ))}
            </div>
          </div>

          {/* Edit & Delete */}
          <div className="flex items-center gap-3 pt-2 border-t border-[var(--color-border)]">
            <Button
              variant="outline"
              size="sm"
              asChild
            >
              <a href={`/campaigns/${campaignSlug}/create?artworkId=${artworkId}`}>
                Edit Artwork
              </a>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowDeleteConfirm(true)}
              className="text-[var(--color-accent)] hover:bg-[rgba(228,73,66,0.08)]"
            >
              Delete
            </Button>
          </div>
        </div>
      )}

      {/* Flag Modal */}
      {showFlagModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          style={{ backgroundColor: "rgba(0,0,0,0.7)" }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !isFlagging) closeFlag();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="flag-dialog-title"
            className="w-full max-w-md border border-[var(--color-border)] p-6 space-y-4"
            style={{ backgroundColor: "var(--color-bg)" }}
          >
            <div>
              <h3 id="flag-dialog-title" className="font-semibold text-[var(--color-fg)] mb-1">Report Artwork</h3>
              <p className="text-sm text-[var(--color-fg-muted)]">
                &ldquo;{artworkTitle}&rdquo;
              </p>
            </div>
            <div>
              <label htmlFor="flag-reason" className="text-sm font-medium text-[var(--color-fg)] block mb-1.5">
                Reason <span className="text-[var(--color-accent)]">*</span>
              </label>
              <textarea
                id="flag-reason"
                autoFocus
                maxLength={500}
                value={flagReason}
                onChange={(e) => setFlagReason(e.target.value)}
                rows={3}
                placeholder="Describe why you're reporting this artwork..."
                className="w-full px-3 py-2 bg-transparent border border-[var(--color-border)] text-sm text-[var(--color-fg)] placeholder:text-[var(--color-fg-subtle)] focus:outline-none focus:border-[var(--color-fg)] resize-none"
              />
            </div>
            <div className="flex gap-3 justify-end">
              <Button
                variant="ghost"
                size="sm"
                onClick={closeFlag}
                disabled={isFlagging}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleFlag}
                disabled={isFlagging || !flagReason.trim()}
                loading={isFlagging}
              >
                Submit Report
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirm Modal */}
      {showDeleteConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center px-6"
          style={{ backgroundColor: "rgba(0,0,0,0.7)" }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !isDeleting) setShowDeleteConfirm(false);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
            className="w-full max-w-sm border border-[var(--color-border)] p-6 space-y-4"
            style={{ backgroundColor: "var(--color-bg)" }}
          >
            <div>
              <h3 id="delete-dialog-title" className="font-semibold text-[var(--color-fg)] mb-1">Delete Artwork</h3>
              <p className="text-sm text-[var(--color-fg-muted)]">
                This action cannot be undone. &ldquo;{artworkTitle}&rdquo; will be permanently removed.
              </p>
            </div>
            <div className="flex gap-3 justify-end">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowDeleteConfirm(false)}
                disabled={isDeleting}
                autoFocus
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDelete}
                disabled={isDeleting}
                loading={isDeleting}
              >
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
