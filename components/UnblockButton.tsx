"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { answered } from "@/lib/action-call";
import { blockDiver } from "@/lib/moderation-actions";

/** Unblocks a diver the signed-in one blocked, then shows the page again with their content. */
export function UnblockButton({ userId, nickname }: { userId: string; nickname: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending}
        aria-label={`Unblock ${nickname}`}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await answered(blockDiver(userId, false));
            if (!result.ok) setError(result.error);
            else router.refresh();
          });
        }}
        className="button-quiet px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming disabled:opacity-50"
      >
        Unblock
      </button>
      {error ? (
        <span role="alert" className="text-sm text-outgoing">
          {error}
        </span>
      ) : null}
    </span>
  );
}
