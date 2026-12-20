import {
  AlertCircleIcon,
  ArrowDownToLineIcon,
  ClockIcon,
  FilmIcon,
  PackageIcon,
  PuzzleIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { UpdateSettings, UpdateState } from "../src/updates/index.ts";
import { ago, send } from "./api.ts";
import { Pane, Section, SettingRow, SwitchRow } from "./controls.tsx";
import { Badge, type BadgeColor } from "@/components/fluid/badge";
import { Button } from "@/components/fluid/button";
import { Skeleton } from "@/components/ui/skeleton";

const YTDLP_BADGE: Record<UpdateState["ytdlp"]["source"], { label: string; color: BadgeColor }> = {
  ota: { label: "OTA", color: "emerald" },
  bundled: { label: "Bundled", color: "blue" },
  system: { label: "System", color: "amber" },
  missing: { label: "Missing", color: "red" },
};

const fetchUpdates = (): Promise<UpdateState> => send("GET", "/api/updates");
const saveUpdateSettings = (patch: Partial<UpdateSettings>): Promise<UpdateState> => send("PUT", "/api/updates", patch);
const triggerCheck = (): Promise<UpdateState> => send("POST", "/api/updates/check");
const triggerAppInstall = (): Promise<{ ok: boolean; restarting?: boolean; error?: string }> =>
  send("POST", "/api/updates/app/install");

export function Updates() {
  const [state, setState] = useState<UpdateState>();
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchUpdates()
      .then((next) => {
        if (!active) return;
        setState(next);
        setChecking(next.checking);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  const patchSettings = async (patch: Partial<UpdateSettings>) => {
    setSaving(true);
    setError(null);
    try {
      const next = await saveUpdateSettings(patch);
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const checkNow = async () => {
    setChecking(true);
    setError(null);
    try {
      const next = await triggerCheck();
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const installAppUpdate = async () => {
    setInstalling(true);
    setError(null);
    try {
      const res = await triggerAppInstall();
      if (!res.ok && res.error) setError(res.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  const ytdlpBadge = state ? YTDLP_BADGE[state.ytdlp.source] : undefined;
  const visibleError = error ?? state?.lastError ?? null;

  return (
    <Pane
      icon={<ArrowDownToLineIcon />}
      title="Updates"
      meta={
        <p className="reveal-swap text-muted-foreground text-sm tabular-nums">
          <Skeleton className="h-5 w-36" />
          {state && (
            <span>
              v{state.appVersion}
              {state.lastCheckedAt ? ` · Checked ${ago(state.lastCheckedAt)}` : ""}
            </span>
          )}
        </p>
      }
      actions={
        <Button
          variant="tertiary"
          size="compact"
          leadingIcon={RefreshCwIcon}
          loading={checking}
          disabled={!state || checking}
          onClick={checkNow}
        >
          Check now
        </Button>
      }
    >
      <Section title="Automatic updates">
        <div className="reveal-swap">
          <Skeleton className="h-32 rounded-2xl" />
          {state && (
            <div className="divide-y">
              <SwitchRow
                label={
                  <span className="grid gap-0.5 py-1">
                    <span className="font-normal text-sm">Live plugin &amp; yt-dlp updates</span>
                    <span className="font-normal text-muted-foreground text-xs">
                      Platform fixes hot-reload while running. Turning this off disables background checks.
                    </span>
                  </span>
                }
                checked={state.settings.autoUpdatePlugins}
                disabled={saving}
                onToggle={() => patchSettings({ autoUpdatePlugins: !state.settings.autoUpdatePlugins })}
              />
              <SwitchRow
                label={
                  <span className="grid gap-0.5 py-1">
                    <span className="font-normal text-sm">Automatic app updates</span>
                    <span className="font-normal text-muted-foreground text-xs">
                      Download new Bookmarkio desktop releases in the background.
                    </span>
                  </span>
                }
                checked={state.settings.autoUpdateApp}
                disabled={saving}
                onToggle={() => patchSettings({ autoUpdateApp: !state.settings.autoUpdateApp })}
              />
            </div>
          )}
        </div>
      </Section>

      <Section title="Status">
        <div className="reveal-swap">
          <Skeleton className="h-44 rounded-2xl" />
          {state && (
            <div className="divide-y">
              <SettingRow icon={<PackageIcon />} label="App version">
                {state.appUpdateAvailable ? (
                  <>
                    <Badge color="accent" size="compact">
                      v{state.appUpdateAvailable.version} available
                    </Badge>
                    <Button
                      variant="primary"
                      size="compact"
                      leadingIcon={RotateCwIcon}
                      loading={installing}
                      onClick={installAppUpdate}
                    >
                      Restart to update
                    </Button>
                  </>
                ) : (
                  <span className="text-muted-foreground text-sm tabular-nums">v{state.appVersion}</span>
                )}
              </SettingRow>

              <SettingRow icon={<FilmIcon />} label="yt-dlp">
                <span className="text-muted-foreground text-sm tabular-nums">
                  {state.ytdlp.version ?? (state.ytdlp.source === "missing" ? "Not installed" : "Unknown version")}
                </span>
                {ytdlpBadge && (
                  <Badge variant="dot" size="compact" color={ytdlpBadge.color}>
                    {ytdlpBadge.label}
                  </Badge>
                )}
              </SettingRow>

              <SettingRow icon={<PuzzleIcon />} label="OTA plugin updates">
                <span className="text-muted-foreground text-sm tabular-nums">
                  {state.updatedPluginsCount > 0
                    ? `${state.updatedPluginsCount} ${state.updatedPluginsCount === 1 ? "plugin" : "plugins"} updated`
                    : "Using bundled plugins"}
                </span>
              </SettingRow>

              <SettingRow icon={<ClockIcon />} label="Last checked">
                <span className="text-muted-foreground text-sm tabular-nums">
                  {state.lastCheckedAt ? ago(state.lastCheckedAt) : "Never"}
                </span>
              </SettingRow>
            </div>
          )}
        </div>
      </Section>

      {visibleError && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-destructive text-sm">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{visibleError}</span>
        </div>
      )}
    </Pane>
  );
}
