import { html, mediaSrc, type Plugin } from "../src/contracts";

export default {
  id: "reddit",
  name: "Reddit",
  loginUrl: "https://www.reddit.com/login/",
  async *sync() {
    throw new Error("Reddit plugin is not built yet");
  },
  render(b) {
    const image = b.attachments.find((a) => a.type === "image");
    return html`
      ${b.title && html`<h3>${b.title}</h3>`}
      <p>${b.text}</p>
      ${image && html`<img src="${mediaSrc(image)}" alt="" />`}`;
  },
} satisfies Plugin;
