"use client";

import { signIn } from "next-auth/react";
import { useState, type FormEvent } from "react";
import { Button } from "~/components/ui/button";

const field =
  "border-border bg-background mt-2 min-h-11 w-full rounded-md border px-3 text-base";

export function SignInForm({
  destination,
  demoEnabled,
}: {
  destination: string;
  demoEnabled: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      const result =
        (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
        "demo"
          ? await signIn("demo", { alias: "demo-spectator", redirect: false })
          : await signIn("password", {
              email: String(data.get("email") ?? "").trim(),
              password: String(data.get("password") ?? ""),
              redirect: false,
            });
      if (result?.ok && !result.error) {
        window.location.assign(destination);
        return;
      }
      setError(
        "Could not sign in. Check your email and password, or try again later.",
      );
    } catch {
      setError("Sign-in is temporarily unavailable. Try again.");
    }
    setPending(false);
  }

  return (
    <form method="post" onSubmit={submit} className="mt-8">
      <fieldset disabled={pending} className="space-y-5">
        <label className="block font-medium">
          Email
          <input
            name="email"
            type="email"
            autoComplete="username"
            required
            maxLength={254}
            className={field}
          />
        </label>
        <label className="block font-medium">
          Password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            maxLength={128}
            className={field}
          />
        </label>
        <div role="alert" className="text-sm text-red-800">
          {error}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit">{pending ? "Signing in…" : "Sign in"}</Button>
          {demoEnabled && (
            <Button type="submit" value="demo" formNoValidate variant="outline">
              Continue as demo spectator
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
