import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Settings, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase, supabaseAuthStorageKey } from "@/integrations/supabase/client";
import { writeRecruiterShortlist } from "@/components/recruiter/RecruiterDashboardPanels";
import { useAuth } from "@/hooks/useAuth";
import { clearAllGitHubConnectionState } from "@/lib/github-env";
import { deleteLocalSsiIdentity } from "@/lib/ssi/keystore";
import { lockIdentity } from "@/lib/ssi/session";
import {
  accountIsOauthOnly,
  accountRequiresPassword,
  primaryOauthProviderLabel,
  type DeletionAuthUser,
} from "./account-deletion-auth";
import { accountDeletionApiEnabled, requestAccountDeletion } from "./account-deletion-request";

async function clearLocalAccountState(userId: string, role: "learner" | "recruiter") {
  lockIdentity(userId);
  clearAllGitHubConnectionState();
  await Promise.allSettled([
    deleteLocalSsiIdentity(userId),
    (async () => {
      try {
        await supabase.auth.signOut({ scope: "local" });
      } finally {
        const stored = localStorage.getItem(supabaseAuthStorageKey);
        if (stored) {
          try {
            if (JSON.parse(stored)?.user?.id === userId) {
              localStorage.removeItem(supabaseAuthStorageKey);
              localStorage.removeItem(`${supabaseAuthStorageKey}-code-verifier`);
            }
          } catch {
            localStorage.removeItem(supabaseAuthStorageKey);
          }
        }
        if (role === "recruiter") writeRecruiterShortlist([]);
      }
    })(),
  ]);
}

type AuthUser = DeletionAuthUser;

type DeleteAccountDialogProps = {
  role: "learner" | "recruiter";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional override for tests; defaults to the signed-in auth user. */
  user?: AuthUser;
};

/** Shared Delete Account confirmation modal for learner and recruiter. */
export function DeleteAccountDialog({ role, open, onOpenChange, user: userProp }: DeleteAccountDialogProps) {
  const auth = useAuth();
  const sessionUser = userProp !== undefined ? userProp : auth.user;
  const [resolvedUser, setResolvedUser] = useState<AuthUser>(sessionUser);
  const [confirmation, setConfirmation] = useState("");
  const [password, setPassword] = useState("");
  const [emailConfirm, setEmailConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setResolvedUser(sessionUser);
    let cancelled = false;
    // Prefer getUser() identities over session cache so provider detection stays accurate.
    void supabase.auth.getUser().then(({ data }) => {
      if (cancelled || userProp !== undefined) return;
      if (data.user) setResolvedUser(data.user);
    });
    return () => {
      cancelled = true;
    };
  }, [open, sessionUser, userProp]);

  const user = open ? resolvedUser : sessionUser;
  const needsPassword = useMemo(() => accountRequiresPassword(user), [user]);
  const oauthOnly = useMemo(() => accountIsOauthOnly(user), [user]);
  const oauthLabel = useMemo(() => primaryOauthProviderLabel(user), [user]);
  const expectedEmail = (user?.email ?? "").trim().toLowerCase();

  function changeOpen(next: boolean) {
    if (busy) return;
    onOpenChange(next);
    if (!next) {
      setConfirmation("");
      setPassword("");
      setEmailConfirm("");
      setError("");
    }
  }

  function showError(value: unknown) {
    const raw =
      value instanceof Error
        ? value.message.replace(/^API \d+:\s*/, "").trim()
        : "";
    if (!raw || /(relation|constraint|permission denied|stack|supabase|service_role|foreign key|linked)/i.test(raw)) {
      setError("We couldn’t delete your account right now. Please try again.");
      return;
    }
    if (/password/i.test(raw)) {
      setError(raw);
      return;
    }
    setError("We couldn’t delete your account right now. Please try again.");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!user || busy || confirmation !== "DELETE") return;
    if (needsPassword && !password.trim()) {
      setError("Enter your current password to continue.");
      return;
    }
    if (oauthOnly) {
      if (!expectedEmail) {
        setError("We couldn’t verify this sign-in method. Please try again.");
        return;
      }
      if (emailConfirm.trim().toLowerCase() !== expectedEmail) {
        setError("Enter the email address for this account to continue.");
        return;
      }
    }
    if (!accountDeletionApiEnabled()) {
      setError("We couldn’t delete your account right now. Please try again.");
      return;
    }

    const userId = user.id;
    setBusy(true);
    setError("");
    try {
      await requestAccountDeletion({
        confirmation: "DELETE",
        ...(needsPassword ? { password } : {}),
      });
    } catch (err) {
      showError(err);
      setBusy(false);
      return;
    }

    // Keep busy=true through redirect so a double-submit cannot re-fire deletion.
    await clearLocalAccountState(userId, role);
    window.location.replace(role === "learner" ? "/signup/learner" : "/signup/recruiter");
  }

  const verificationReady = needsPassword
    ? Boolean(password.trim())
    : oauthOnly
      ? Boolean(expectedEmail) && emailConfirm.trim().toLowerCase() === expectedEmail
      : true;
  const canSubmit = !busy && confirmation === "DELETE" && verificationReady;

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="w-[calc(100%-1.5rem)] gap-0 bg-white p-0 text-slate-900 sm:max-w-[420px]">
        <DialogHeader className="space-y-2 px-6 pb-1 pt-6 text-left">
          <DialogTitle className="text-lg font-semibold tracking-tight text-slate-900">
            Delete Account
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-slate-600">
            This will permanently delete your SIJIL account and remove your profile, evidence,
            connected platforms, and personal data. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="px-6 pb-6 pt-4">
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="account-delete-confirmation" className="text-sm font-medium text-slate-700">
                Type DELETE to confirm
              </Label>
              <Input
                id="account-delete-confirmation"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                className="h-10"
                aria-required="true"
              />
            </div>

            {/* Fixed-height verification slot keeps learner/recruiter + OAuth/password layouts aligned. */}
            <div className="min-h-[4.75rem] space-y-1.5">
              {needsPassword ? (
                <>
                  <Label htmlFor="account-delete-password" className="text-sm font-medium text-slate-700">
                    Current password
                  </Label>
                  <Input
                    id="account-delete-password"
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={busy}
                    autoComplete="current-password"
                    className="h-10"
                    aria-required="true"
                  />
                </>
              ) : (
                <>
                  <Label htmlFor="account-delete-email-confirm" className="text-sm font-medium text-slate-700">
                    Confirm account email
                  </Label>
                  <Input
                    id="account-delete-email-confirm"
                    type="email"
                    value={emailConfirm}
                    onChange={(event) => setEmailConfirm(event.target.value)}
                    disabled={busy}
                    autoComplete="email"
                    placeholder={expectedEmail || "name@example.com"}
                    className="h-10"
                    aria-required="true"
                    aria-describedby="account-delete-oauth-hint"
                  />
                  <p id="account-delete-oauth-hint" className="text-[11px] leading-snug text-slate-500">
                    {oauthOnly
                      ? `Enter the email for your ${oauthLabel} sign-in to confirm.`
                      : "Enter the email for this account to confirm."}
                  </p>
                </>
              )}
            </div>

            <p className="text-xs leading-relaxed text-slate-500">
              Your account and personal data will be permanently removed.
            </p>

            {error ? (
              <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            ) : null}
          </div>

          <DialogFooter className="mt-5 flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={() => changeOpen(false)}
              disabled={busy}
              className="h-9 w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!canSubmit}
              className="h-9 w-full sm:w-auto"
            >
              {busy ? "Deleting…" : "Delete Account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Subtle Account Management block for My Profile pages. */
export function DeleteAccountProfileSection({
  role,
  user: userProp,
}: {
  role: "learner" | "recruiter";
  user?: AuthUser;
}) {
  const auth = useAuth();
  const user = userProp !== undefined ? userProp : auth.user;
  const [open, setOpen] = useState(false);

  return (
    <section className="mt-8 border-t border-slate-200/80 pt-6" aria-labelledby="account-management-heading">
      <h3 id="account-management-heading" className="text-sm font-medium text-slate-500">
        Account Management
      </h3>
      <p className="mt-1 max-w-xl text-xs leading-relaxed text-slate-500">
        Permanently remove your SIJIL account and personal data. This action cannot be undone.
      </p>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={!user}
        className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-red-600/90 transition-colors hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        Delete Account
      </button>
      <DeleteAccountDialog role={role} open={open} onOpenChange={setOpen} user={user} />
    </section>
  );
}

/** Header gear menu entry used by learner/recruiter shells. */
export function AccountSettings({
  role,
  user: userProp,
}: {
  role: "learner" | "recruiter";
  user?: AuthUser;
}) {
  const auth = useAuth();
  const user = userProp !== undefined ? userProp : auth.user;
  const [open, setOpen] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Account settings"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            disabled={!user}
            onSelect={() => {
              if (user) setOpen(true);
            }}
          >
            <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" /> Delete Account
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteAccountDialog role={role} open={open} onOpenChange={setOpen} user={user} />
    </>
  );
}
