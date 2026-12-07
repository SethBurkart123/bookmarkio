import { useState } from "react";
import type { MediaPolicy } from "../src/contracts.ts";

/** A destructive button that asks inline; window.confirm is not reliable inside the desktop webview. */
export function Confirm({ label, question, onConfirm }: { label: string; question: string; onConfirm(): void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button onClick={() => setAsking(true)}>{label}</button>;
  return (
    <span className="confirm" role="group" aria-label={question}>
      {question}
      <button
        className="danger"
        autoFocus
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {label}
      </button>
      <button onClick={() => setAsking(false)}>Cancel</button>
    </span>
  );
}

const SWITCHES = [
  ["enabled", "Save attachments"],
  ["images", "Images"],
  ["videos", "Videos"],
  ["other", "Other files"],
] as const;

export function MediaControls({ policy, onChange }: { policy: MediaPolicy; onChange(policy: MediaPolicy): void }) {
  return (
    <fieldset className="media">
      {SWITCHES.map(([key, label]) => (
        <label key={key}>
          <input
            type="checkbox"
            checked={policy[key]}
            disabled={key !== "enabled" && !policy.enabled}
            onChange={(e) => onChange({ ...policy, [key]: e.target.checked })}
          />
          {label}
        </label>
      ))}
      <label>
        Max file size
        <input
          type="number"
          min="1"
          key={policy.maxMb}
          defaultValue={policy.maxMb}
          disabled={!policy.enabled}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onBlur={(e) => {
            const maxMb = e.target.valueAsNumber;
            if (maxMb > 0 && maxMb !== policy.maxMb) onChange({ ...policy, maxMb });
            else e.target.value = String(policy.maxMb);
          }}
        />
        MB
      </label>
    </fieldset>
  );
}
