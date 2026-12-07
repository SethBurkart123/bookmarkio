import type React from "react";
import { cn } from "@/lib/utils";

export function Skeleton({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "animate-pulse rounded-sm bg-hover",
        className,
      )}
      data-slot="skeleton"
      {...props}
    />
  );
}
