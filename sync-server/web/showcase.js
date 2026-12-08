// Filters the server-rendered items in place; it never builds markup.
const list = document.querySelector(".items");
const controls = document.querySelector(".controls");
if (list && controls) {
  const items = [...list.children];
  const q = document.getElementById("q");
  const tag = document.getElementById("tag");
  const sort = document.getElementById("sort");
  const count = document.querySelector(".count");
  const empty = document.querySelector(".empty");
  let platform = "";

  const apply = () => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const li of items) {
      const text = li.textContent.toLowerCase();
      const ok = (!platform || li.dataset.platform === platform)
        && (!tag?.value || JSON.parse(li.dataset.tags).includes(tag.value))
        && words.every((w) => text.includes(w));
      li.hidden = !ok;
      shown += ok;
    }
    count.textContent = shown === items.length ? "" : `${shown} of ${items.length}`;
    empty.hidden = shown > 0;
  };

  const order = {
    new: (a, b) => b.dataset.saved.localeCompare(a.dataset.saved),
    old: (a, b) => a.dataset.saved.localeCompare(b.dataset.saved),
    title: (a, b) => a.dataset.title.localeCompare(b.dataset.title),
  };
  const press = (group, button) => {
    for (const b of group.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === button));
  };
  const view = (name) => {
    list.className = "items " + name;
    press(controls.querySelector(".seg"), controls.querySelector(`[data-view="${name}"]`));
    try { localStorage.setItem("showcase-view", name); } catch {}
  };

  q.addEventListener("input", apply);
  tag?.addEventListener("change", apply);
  sort.addEventListener("change", () => list.append(...items.sort(order[sort.value])));
  controls.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.view) return view(b.dataset.view);
    platform = b.dataset.platform;
    press(b.parentElement, b);
    apply();
  });
  try { if (localStorage.getItem("showcase-view") === "list") view("list"); } catch {}
  controls.hidden = false;
}
