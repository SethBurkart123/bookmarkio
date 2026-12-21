import { useState, type FormEvent } from "react";
import type { Runtime } from "../src/contracts.ts";
import { send } from "./api.ts";
import { BrandMark } from "./brand.tsx";
import { shared } from "./url.ts";
import { Button } from "@/components/fluid/button";
import { Input } from "@/components/fluid/input";
import { toastManager } from "@/components/ui/toast";

type Mode = "in" | "up" | "forgot" | "reset";
const TITLE = { in: "Sign in to Bookmarkio", up: "Create your account", forgot: "Reset your password", reset: "Choose a new password" };
const ACTION = { in: "Sign in", up: "Create account", forgot: "Send reset link", reset: "Set password" };
// The reset email links to /#/reset/<token>.
const RESET = /^#\/reset\/([\w-]{43})$/;

/** The hosted web app signed out, or opened from a password reset link. */
export function Auth({ runtime }: { runtime: Extract<Runtime, { hosted: true }> }) {
  const token = RESET.exec(location.hash)?.[1];
  const [mode, setMode] = useState<Mode>(token ? "reset" : "in");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  const go = (next: Mode) => {
    setMode(next);
    setError(undefined);
    setSent(false);
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { email = "", password = "", invite = "" } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setError(undefined);
    try {
      if (mode === "forgot") {
        await send("POST", "/v1/password-reset/request", { email: email.trim() });
        setSent(true);
      } else if (mode === "reset") {
        await send("POST", "/v1/password-reset/confirm", { token, newPassword: password });
        history.replaceState(null, "", "/");
        toastManager.add({ type: "success", title: "Password changed", description: "Sign in with your new password." });
        go("in");
      } else {
        await send("POST", mode === "up" ? "/web/register" : "/web/login", { email: email.trim(), password, ...(invite.trim() ? { invite: invite.trim() } : {}) });
        // A link shared while signed out is still waiting to be saved.
        location.replace(shared ? `/save?url=${encodeURIComponent(shared)}` : "/");
      }
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };

  const link = (to: Mode, label: string) => (
    <Button type="button" variant="ghost" size="compact" className="text-muted-foreground" onClick={() => go(to)}>
      {label}
    </Button>
  );
  return (
    <main className="grid flex-1 place-items-center p-4">
      <form key={mode} className="grid w-full max-w-xs gap-3" onSubmit={submit}>
        <BrandMark className="mb-2 size-9 justify-self-center" />
        <h1 className="mb-3 text-center font-semibold text-xl">{TITLE[mode]}</h1>
        {mode !== "reset" && <Input name="email" type="email" required autoFocus aria-label="Email" placeholder="Email" autoComplete="username" />}
        {mode !== "forgot" && (
          <Input
            name="password"
            type="password"
            required
            autoFocus={mode === "reset"}
            minLength={mode === "in" ? undefined : 10}
            aria-label="Password"
            placeholder={mode === "in" ? "Password" : "Password, 10 characters or more"}
            autoComplete={mode === "in" ? "current-password" : "new-password"}
          />
        )}
        {mode === "up" && runtime.inviteRequired && (
          <Input name="invite" required aria-label="Invite code" placeholder="Invite code, like ABCD-EFGH" autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        )}
        {error && <p role="alert" className="text-destructive-foreground text-sm">{error}</p>}
        {sent ? (
          <p role="status" className="text-center text-muted-foreground text-sm">If that account exists, a reset link is on its way.</p>
        ) : (
          <Button type="submit" className="w-full" loading={busy}>
            {ACTION[mode]}
          </Button>
        )}
        <div className="flex justify-center gap-2">
          {mode === "in" ? (
            <>
              {runtime.passwordResetEnabled && link("forgot", "Forgot password?")}
              {runtime.registrationOpen && link("up", "Create account")}
            </>
          ) : (
            link("in", mode === "up" ? "Have an account? Sign in" : "Back to sign in")
          )}
        </div>
      </form>
    </main>
  );
}
