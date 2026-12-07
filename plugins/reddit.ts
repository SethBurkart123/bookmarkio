import { html, mediaSrc, type Attachment, type Plugin } from "../src/contracts";

const attachment = (a: Attachment) =>
  a.type === "image" ? html`<img src="${mediaSrc(a)}" alt="" />`
  : a.type === "video" ? html`<video controls src="${mediaSrc(a)}"></video>`
  : html`<a href="${mediaSrc(a)}">${a.url}</a>`;

export default {
  id: "reddit",
  name: "Reddit",
  loginUrl: "https://www.reddit.com/login/",
  feeds: () => [
    { id: "saved", name: "Saved" },
    { id: "upvoted", name: "Upvoted" },
  ],
  async *sync() {
    throw new Error("Reddit plugin is not built yet");
  },
  render(b, view) {
    const attachments = view === "card" ? b.attachments.filter((a) => a.type === "image").slice(0, 1) : b.attachments;
    return html`
      ${b.title && html`<h3>${b.title}</h3>`}
      ${view === "detail" && b.author && html`<p>${b.author}</p>`}
      <p>${b.text}</p>
      ${attachments.map(attachment)}`;
  },
} satisfies Plugin;
