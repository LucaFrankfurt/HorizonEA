import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { hasLocalAccounts } from "@/lib/auth/accounts";
import { authSettings } from "@/lib/auth/config";
import { visitor } from "@/lib/auth/page";
import { SIGN_IN_ERRORS, type SignInErrorCode } from "@/lib/auth/sign-in-errors";
import { getDb } from "@/lib/db/client";
import { pathWithinApp } from "@/lib/public-url";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next: target, error } = await searchParams;
  const next = pathWithinApp(target);
  const settings = authSettings();
  if (settings.mode !== "accounts" || (await visitor())) redirect(next);
  const withPassword = !!settings.firstAdmin?.password || (await hasLocalAccounts(await getDb()));
  const message = error && Object.hasOwn(SIGN_IN_ERRORS, error) ? SIGN_IN_ERRORS[error as SignInErrorCode] : undefined;
  const sso = settings.oidc && (settings.oidc.google ? "google" : "other");
  return <LoginForm next={next} sso={sso} withPassword={withPassword} initialError={message} />;
}
