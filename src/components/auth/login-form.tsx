"use client";

import { KeyRound, Loader2, Telescope } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { api } from "@/lib/client-api";

export function LoginForm({ next, withSso, withPassword, initialError }: { next: string; withSso: boolean; withPassword: boolean; initialError?: string }) {
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      await api("POST", "/api/auth/login", { email: form.get("email"), password: form.get("password") });
      window.location.assign(next); // a full load: the layout around every page depends on the user
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Signing in failed");
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-8">
      <Card className="flex w-full max-w-sm flex-col gap-5 p-6">
        <div className="flex items-center gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
            <Telescope className="size-5" />
          </span>
          <div>
            <h1 className="text-base font-semibold leading-tight">Sign in to HorizonEA</h1>
            <p className="text-xs text-muted-foreground">Architecture & Lifecycle</p>
          </div>
        </div>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
            {error}
          </p>
        )}
        {withSso && (
          <Button asChild variant={withPassword ? "outline" : "default"}>
            <a href={`/api/auth/oidc?next=${encodeURIComponent(next)}`}>
              <KeyRound /> Continue with single sign-on
            </a>
          </Button>
        )}
        {withSso && withPassword && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or</div>
        )}
        {withPassword && (
          <form method="post" onSubmit={submit} className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="email">E-mail address</Label>
              <Input id="email" name="email" type="email" autoComplete="username" required maxLength={254} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="password">Password</Label>
              <Input id="password" name="password" type="password" autoComplete="current-password" required maxLength={1000} />
            </div>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />} Sign in
            </Button>
          </form>
        )}
      </Card>
    </main>
  );
}
