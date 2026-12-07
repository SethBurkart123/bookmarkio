import { html, mediaSrc, type Plugin } from "../src/contracts";

export default {
  id: "youtube",
  name: "YouTube",
  loginUrl: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
  async *sync() {
    throw new Error("YouTube plugin is not built yet");
  },
  render(b) {
    const image = b.attachments.find((a) => a.type === "image");
    return html`
      ${b.title && html`<h3>${b.title}</h3>`}
      <p>${b.text}</p>
      ${image && html`<img src="${mediaSrc(image)}" alt="" />`}`;
  },
} satisfies Plugin;
