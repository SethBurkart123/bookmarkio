import { RefreshCwIcon } from "lucide-react";
import { useMemo } from "react";
import type { Bookmark } from "../src/contracts.ts";
import { articleHtml } from "./article.ts";
import { IconButton } from "./detail.tsx";
import { Badge } from "@/components/fluid/badge";
import { Tooltip } from "@/components/fluid/tooltip";
import { cn } from "@/lib/utils";

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The post's archived article, readable with the original gone. */
export function Reader({ b, article, refreshing, onRefresh }: { b: Bookmark; article: NonNullable<Bookmark["article"]>; refreshing: boolean; onRefresh(): void }) {
  const html = useMemo(() => articleHtml(article.markdown, b.attachments), [article.markdown, b.attachments]);
  const by = [article.byline, article.siteName].filter(Boolean).join(", ");
  return (
    <article className="reader min-w-0">
      <header className="mb-8 grid gap-3">
        <h1 className="text-balance font-semibold text-2xl leading-tight">{b.title}</h1>
        {by && <p className="text-muted-foreground">{by}</p>}
        <div className="flex items-center gap-2 text-muted-foreground text-sm tabular-nums">
          <Tooltip content={`Archived ${day.format(new Date(article.archivedAt))}`}>
            <Badge variant="dot" color="green" size="compact">
              Archived locally
            </Badge>
          </Tooltip>
          <span>{article.readingMinutes} min read</span>
          <IconButton label="Refresh archive" disabled={refreshing} onClick={onRefresh}>
            <RefreshCwIcon className={cn(refreshing && "animate-spin")} />
          </IconButton>
        </div>
      </header>
      <div className="reader-body" dangerouslySetInnerHTML={{ __html: html }} />
    </article>
  );
}
