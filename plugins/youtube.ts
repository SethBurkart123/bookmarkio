import { html, mediaSrc, type Attachment, type Plugin } from "../src/contracts";

const attachment = (a: Attachment) =>
  a.type === "image" ? html`<img src="${mediaSrc(a)}" alt="" />`
  : a.type === "video" ? html`<video controls src="${mediaSrc(a)}"></video>`
  : html`<a href="${mediaSrc(a)}">${a.url}</a>`;

export default {
  id: "youtube",
  name: "YouTube",
  loginUrl: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
  feeds: () => [
    { id: "WL", name: "Watch later" },
    { id: "LL", name: "Liked videos" },
  ],
  async *sync() {
    throw new Error("YouTube plugin is not built yet");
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
