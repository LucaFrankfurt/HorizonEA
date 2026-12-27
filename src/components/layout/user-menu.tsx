"use client";

import { CircleUser, Loader2, LogOut } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/client-api";
import type { Role } from "@/lib/domain";

export interface SignedInUser {
  name: string;
  role: Role;
}

/** Who is signed in, and the way out. */
export function UserMenu({ user }: { user: SignedInUser }) {
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    try {
      await api("POST", "/api/auth/logout");
      try {
        sessionStorage.clear(); // unsaved decisions about connections, which outlive a reload
      } catch {
        // Where the browser refuses storage, there is nothing to clear.
      }
      window.location.reload(); // leads to the sign-in page, and nothing of the last user stays in memory
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Signing out failed");
      setBusy(false);
    }
  }

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button variant="ghost" size="icon-sm" title={user.name} aria-label={`Account of ${user.name}`}>
          <CircleUser />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="z-50 w-56 rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg outline-none"
        >
          <DropdownMenu.Label className="flex flex-col px-2.5 py-2">
            <span className="truncate font-medium">{user.name}</span>
            <span className="text-xs capitalize text-muted-foreground">{user.role}</span>
          </DropdownMenu.Label>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item
            disabled={busy}
            onSelect={(e) => {
              e.preventDefault(); // keeps the menu open while signing out
              void signOut();
            }}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none data-[highlighted]:bg-accent"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />} Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
