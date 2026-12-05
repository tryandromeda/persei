import { h, hydrate } from "preact";

for (const element of document.querySelectorAll<HTMLElement>("[data-island-src]")) {
  const source = element.getAttribute("data-island-src");
  if (!source) continue;
  const props = JSON.parse(element.getAttribute("data-props") || "{}");
  import(source)
    .then((module) => hydrate(h(module.default, props), element))
    .catch((error) => console.error("Island hydration failed", source, error));
}
