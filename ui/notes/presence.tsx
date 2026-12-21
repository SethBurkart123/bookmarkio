import { Tooltip } from "@/components/fluid/tooltip";
import { cn } from "@/lib/utils";
import { initials, type Live, type Presence, usePresence } from "./live.ts";

const SHOWN = 4;

/** Who else has this page open: an avatar each, in their caret colour, with a typing bubble while they type. */
export function PresenceBar({ live, className }: { live: Live | undefined; className?: string }) {
  const people = usePresence(live);
  if (!people.length) return null;
  const shown = people.slice(-SHOWN).reverse();
  const more = people.length - shown.length;
  const typing = people.filter((p) => p.typing);
  return (
    <div className={cn("flex items-center gap-2", className)} aria-live="polite">
      {typing.length > 0 && (
        <span className="hidden text-muted-foreground text-xs sm:inline animate-in fade-in" data-testid="typing-status">
          {typing.length === 1 ? `${typing[0]!.user.name.split(" ")[0]} is typing` : `${typing.length} people are typing`}
        </span>
      )}
      <div className="flex -space-x-1.5" role="list" aria-label={`${people.length} ${people.length === 1 ? "person" : "people"} here`}>
        {shown.map((p) => (
          <Avatar key={p.clientId} person={p} />
        ))}
        {more > 0 && (
          <Tooltip content={people.slice(0, more).map((p) => p.user.name).join(", ")}>
            <span role="listitem" className="relative grid size-7 place-items-center rounded-full bg-muted font-medium text-[11px] text-muted-foreground ring-2 ring-background">
              +{more}
            </span>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

function Avatar({ person }: { person: Presence }) {
  const { user, typing } = person;
  return (
    <Tooltip content={typing ? `${user.name} · typing` : user.name}>
      <span
        role="listitem"
        aria-label={typing ? `${user.name}, typing` : user.name}
        className="presence-avatar relative grid size-7 select-none place-items-center rounded-full font-semibold text-[11px] text-white ring-2 ring-background"
        style={{ "--person": user.color } as React.CSSProperties}
      >
        {initials(user.name)}
        {typing && (
          <span className="presence-typing absolute -right-1 -bottom-1 flex h-3 items-center gap-px rounded-full bg-background px-0.5 shadow-sm ring-1 ring-border" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
      </span>
    </Tooltip>
  );
}
