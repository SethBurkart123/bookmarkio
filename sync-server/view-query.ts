// Desktop navigation qualifies authors by platform so opening a saved view restores both filters.
export function viewParams(query: string) {
  const params = new URLSearchParams(query);
  params.delete("offset");
  params.delete("limit");
  const author = params.get("author");
  if (author?.includes("/")) {
    const slash = author.indexOf("/");
    if (slash) params.append("scope", author.slice(0, slash));
    params.set("author", author.slice(slash + 1));
  }
  return params;
}
