import { type Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { env } from "~/env";
import { accountEntryLink, accountReturnPath } from "~/lib/auth-path";
import { auth } from "~/server/auth";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string | string[] }>;
}) {
  const [session, { callbackUrl }] = await Promise.all([auth(), searchParams]);
  const destination = accountReturnPath(callbackUrl);
  if (session?.user) redirect(destination);
  return (
    <main id="main" className="mx-auto min-h-[75vh] max-w-md px-6 py-14">
      <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
      <SignInForm
        destination={destination}
        demoEnabled={env.DEMO_AUTH_ENABLED === "true"}
      />
      <p className="text-muted-foreground mt-8 text-sm">
        New to OpenBracket?{" "}
        <Link
          className="underline underline-offset-4"
          href={accountEntryLink("/register", destination)}
        >
          Create an account
        </Link>
      </p>
    </main>
  );
}
