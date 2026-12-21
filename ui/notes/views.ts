// The editor's versions of nodes in the shared page schema (src/collab/schema.ts): the same nodes, each with a view.
import type { Extensions } from "@tiptap/core";
import { DatabaseEmbed } from "./database/embed.tsx";
import { referenceViews } from "./references.tsx";
import { tableView } from "./tables.ts";

export const pageViews: Extensions = [tableView, ...referenceViews, DatabaseEmbed];
