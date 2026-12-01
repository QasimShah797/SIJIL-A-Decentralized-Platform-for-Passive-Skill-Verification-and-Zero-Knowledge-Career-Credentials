import { useState, type FormEvent } from "react";
import { Settings, Trash2 } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase, supabaseAuthStorageKey } from "@/integrations/supabase/client";
import { writeRecruiterShortlist } from "@/components/recruiter/RecruiterDashboardPanels";
import { useAuth } from "@/hooks/useAuth";
import { clearAllGitHubConnectionState } from "@/lib/github-env";
import { deleteLocalSsiIdentity } from "@/lib/ssi/keystore";
import { lockIdentity } from "@/lib/ssi/session";
import { apiRequest } from "@/services/api/client";

export function AccountSettings({ role }: { role: "learner" | "recruiter" }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function changeOpen(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (!next) {
      setConfirmation("");
      setError("");
    }
  }

  function showError(value: unknown) {
    setError(value instanceof Error ? value.message.replace(/^API \d+:\s*/, "") : "Something went wrong. Try again.");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!user || busy || confirmation !== "DELETE") return;
    const userId = user.id;
    setBusy(true);
    setError("");
    try {
      await apiRequest("/auth/account-deletion", {
        method: "POST", body: JSON.stringify({ confirmation }),
      });
    } catch (err) {
      showError(err);
      setBusy(false);
      return;
    }
    lockIdentity(userId);
    clearAllGitHubConnectionState();
    await Promise.allSettled([
      deleteLocalSsiIdentity(userId),
      (async () => {
        try {
          await supabase.auth.signOut({ scope: "local" });
        } finally {
          const stored = localStorage.getItem(supabaseAuthStorageKey);
          if (stored && JSON.parse(stored)?.user?.id === userId) {
            localStorage.removeItem(supabaseAuthStorageKey);
            localStorage.removeItem(`${supabaseAuthStorageKey}-code-verifier`);
          }
          if (role === "recruiter") writeRecruiterShortlist([]);
        }
      })(),
    ]);
    window.location.replace(role === "learner" ? "/signup/learner" : "/signup/recruiter");
  }

  if (!user) return null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Account settings" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => changeOpen(true)}>
            <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" /> Delete Account
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent className="bg-white text-slate-900 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete Account</DialogTitle>
            <DialogDescription className="text-slate-600">
              This permanently removes your SIJIL account. Existing credential shares will stop working. Enter DELETE to confirm this permanent action.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="account-delete-confirmation">Type DELETE to confirm</Label>
              <Input id="account-delete-confirmation" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={busy} autoComplete="off" />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => changeOpen(false)} disabled={busy}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={busy || confirmation !== "DELETE"}>
                {busy ? "Deleting…" : "Delete Account"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
