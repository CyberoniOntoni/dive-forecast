"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { TideLine } from "./TideLine";
import { useRouter } from "next/navigation";
import { completeSignIn, requestSignIn } from "@/lib/account-actions";
import { answered } from "@/lib/action-call";
import { LOGIN_CODE_TTL_MS, NICKNAME_MAX } from "@/lib/accounts";

const FIELD =
  "field w-full min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming";
const PRIMARY =
  "button-primary w-full";
const OFFLINE = "Could not reach 50Bar. Check your connection and try again.";

/**
 * Two steps, no password: an email gets a six-digit code, the code signs in. A new address picks its nickname on the
 * code step; that nickname, never the email, is what other divers see. The emailed link opens this page with the
 * email and code filled in, so it only takes the button.
 */
export function SignInForm({
  initialEmail,
  initialCode,
  next,
}: {
  initialEmail: string;
  initialCode: string;
  next: string;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">(initialEmail && initialCode ? "code" : "email");
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState(initialCode);
  const [nickname, setNickname] = useState("");
  const [askNickname, setAskNickname] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  function sendCode(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await answered(requestSignIn(email, next), OFFLINE);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setAskNickname(result.newUser === true);
      setCode("");
      setSent(true);
      setStep("code");
    });
  }

  function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await answered(
        completeSignIn({ email, code, nickname: askNickname ? nickname : undefined, acceptTerms: agreed }),
        OFFLINE,
      );
      if (result.ok) {
        router.replace(next);
        router.refresh();
        return;
      }
      if ("needsNickname" in result && result.needsNickname && !askNickname) {
        // Opened from the email link: the address is new, so it still needs a nickname.
        setAskNickname(true);
        return;
      }
      setError(result.error);
    });
  }

  return (
    <section className="rise-in tideline-card flex min-w-0 flex-col gap-4 surface px-5 pt-10 pb-5" aria-labelledby="sign-in-heading">
      <TideLine />
      <div className="flex flex-col gap-0.5">
        <p className="eyebrow">50Bar account</p>
        <h1 id="sign-in-heading" className="text-xl font-semibold tracking-tight text-foam">
          {step === "email" ? "Sign in or sign up" : askNickname ? "Welcome aboard" : "Check your email"}
        </h1>
      </div>
      {step === "email" ? (
        <form onSubmit={sendCode} className="flex min-w-0 flex-col gap-4">
          <p className="text-sm leading-6 text-foam/80">
            Signed-in divers report the current, rate sites and add new ones. No password: we email you a code.
          </p>
          <label className="flex min-w-0 flex-col gap-1 text-sm text-foam" htmlFor="sign-in-email">
            Email
            <input
              id="sign-in-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={FIELD}
            />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-outgoing">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={pending || !email.trim()} className={PRIMARY}>
            {pending ? "Sending…" : "Email me a code"}
          </button>
        </form>
      ) : (
        <form onSubmit={signIn} className="flex min-w-0 flex-col gap-4">
          <p className="text-sm leading-6 text-foam/80">
            {sent ? `We sent a 6-digit code to ${email}. It works for ${LOGIN_CODE_TTL_MS / 60_000} minutes.` : `Signing in as ${email}.`}
          </p>
          <label className="flex min-w-0 flex-col gap-1 text-sm text-foam" htmlFor="sign-in-code">
            Code
            <input
              id="sign-in-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              required
              value={code}
              onChange={(event) => setCode(event.target.value)}
              className={`${FIELD} font-mono tracking-[0.3em]`}
            />
          </label>
          {askNickname ? (
            <label className="flex min-w-0 flex-col gap-1 text-sm text-foam" htmlFor="sign-in-nickname">
              Pick a nickname
              <input
                id="sign-in-nickname"
                autoComplete="nickname"
                required
                maxLength={NICKNAME_MAX}
                value={nickname}
                onChange={(event) => setNickname(event.target.value)}
                placeholder="e.g. MantaMike"
                className={FIELD}
              />
              <span className="text-xs leading-5 text-foam/70">
                Shown on your reports and the scoreboard instead of your email. You can change it later.
              </span>
            </label>
          ) : null}
          <label className="flex min-w-0 items-start gap-2 text-sm leading-6 text-foam/85" htmlFor="sign-in-terms">
            <input
              id="sign-in-terms"
              type="checkbox"
              required
              checked={agreed}
              onChange={(event) => setAgreed(event.target.checked)}
              className="mt-1 size-5 shrink-0 accent-incoming"
            />
            <span>
              I agree to the{" "}
              <Link href="/terms" target="_blank" className="underline decoration-incoming underline-offset-4">
                content rules
              </Link>{" "}
              and the{" "}
              <Link href="/privacy" target="_blank" className="underline decoration-incoming underline-offset-4">
                privacy policy
              </Link>
              . No nudity, hate, harassment or spam: posts that break the rules are removed and their divers banned.
            </span>
          </label>
          {error ? (
            <p role="alert" className="text-sm text-outgoing">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={pending || !agreed} className={PRIMARY}>
            {pending ? "Signing in…" : "Sign in"}
          </button>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <button
              type="button"
              onClick={() => sendCode()}
              disabled={pending}
              className="min-h-11 text-foam/80 underline decoration-incoming underline-offset-4"
            >
              Send a new code
            </button>
            <button
              type="button"
              onClick={() => {
                setStep("email");
                setError(null);
              }}
              className="min-h-11 text-foam/80 underline decoration-incoming underline-offset-4"
            >
              Use another email
            </button>
          </div>
        </form>
      )}
      <Link href="/" className="text-sm text-foam/70 underline underline-offset-4">
        Back to the map
      </Link>
    </section>
  );
}
