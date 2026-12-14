import { type Metadata } from "next";
import Link from "next/link";
import { accountEntryLink, accountReturnPath } from "~/lib/auth-path";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Create an account" };

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string | string[] }>;
}) {
  const destination = accountReturnPath((await searchParams).callbackUrl);
  return (
    <main id="main" className="mx-auto min-h-[75vh] max-w-md px-6 py-14">
      <h1 className="text-3xl font-semibold tracking-tight">
        Create an account
      </h1>
      <p className="text-muted-foreground mt-4 leading-relaxed">
        Create a player or spectator account. Already registered?{" "}
        <Link
          className="underline underline-offset-4"
          href={accountEntryLink("/sign-in", destination)}
        >
          Sign in
        </Link>
        .
      </p>
      <RegisterForm destination={destination} />
    </main>
  );
}
