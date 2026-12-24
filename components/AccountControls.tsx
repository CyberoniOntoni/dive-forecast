"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { changeNickname, signOut, signOutEverywhere } from "@/lib/account-actions";
import { answered } from "@/lib/action-call";
import { NICKNAME_MAX } from "@/lib/accounts";

const OFFLINE = "Could not sign out. Check your connection and try again.";

/** Change the nickname, or sign out here or on every device. */
export function AccountControls({ nickname }: { nickname: string }) {
  const router = useRouter();
  const [name, setName] = useState(nickname);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  // "Sign out everywhere" ends this device's session too, so it takes a second tap.
  const [confirmEverywhere, setConfirmEverywhere] = useState(false);

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    startTransition(async () => {
      const result = await answered(changeNickname(name));
      if (!result.ok) {
        setMessage({ text: result.error ?? "Could not change the nickname.", error: true });
        return;
      }
      setMessage({ text: "Nickname saved.", error: false });
      router.refresh();
    });
  }

  return (
    <section className="flex min-w-0 flex-col gap-3 surface p-4 sm:p-5" aria-labelledby="nickname-heading">
      <h2 id="nickname-heading" className="text-base font-semibold text-foam">
        Nickname
      </h2>
      <form onSubmit={save} className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="nickname">
          Nickname
        </label>
        <input
          id="nickname"
          value={name}
          maxLength={NICKNAME_MAX}
          required
          onChange={(event) => setName(event.target.value)}
          className="field w-full min-w-0 flex-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
        />
        <button
          type="submit"
          disabled={pending || name.trim() === nickname}
          className="button-primary"
        >
          Save
        </button>
      </form>
      {message ? (
        <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "text-outgoing" : "text-foam"}`}>
          {message.text}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const failed = await answered(signOut(), OFFLINE);
              if (failed) {
                setMessage({ text: failed.error, error: true });
                return;
              }
              router.replace("/");
              router.refresh();
            })
          }
          className="button-quiet justify-center px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
        >
          Sign out
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (!confirmEverywhere) {
              setConfirmEverywhere(true);
              return;
            }
            startTransition(async () => {
              const result = await answered(signOutEverywhere(), OFFLINE);
              if (!result.ok) {
                setMessage({ text: result.error ?? "Could not sign out everywhere.", error: true });
                return;
              }
              router.replace("/");
              router.refresh();
            });
          }}
          className="button-quiet justify-center px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
        >
          {confirmEverywhere ? "Tap again to sign out on every device" : "Sign out everywhere"}
        </button>
      </div>
    </section>
  );
}
