import { createRoot } from "react-dom/client";

import { MotionProvider } from "../ui/motion/index.ts";
import { GALLERY_ENTRIES, GALLERY_THEMES, galleryPath, type GalleryId } from "./catalog.ts";
import { GALLERY } from "./registry.tsx";

import "../styles.css";

// Component Gallery entrypoint (SIGO-136): `?entry=<id>&theme=light|dark` renders one page; lists the catalog when parameters are omitted.
// Built only via gallery.html / vite.gallery.config.ts; production bundles exclude this directory.

const params = new URLSearchParams(window.location.search);
const theme = GALLERY_THEMES.find((value) => value === params.get("theme")) ?? "light";
const entry = GALLERY_ENTRIES.find(({ id }) => id === params.get("entry"));

// The dark token scope is `.dark` on the root element; overlays portaled to body inherit the theme too.
document.documentElement.classList.add(theme);

function GalleryIndex() {
  return (
    <main>
      <h1>Component Gallery</h1>
      <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0">
        {GALLERY_ENTRIES.map(({ id, title }) => (
          <li key={id} className="flex gap-2">
            <span className="flex-1">{title}</span>
            {GALLERY_THEMES.map((value) => (
              <a key={value} href={galleryPath(id, value)}>
                {value === "light" ? "Light" : "Dark"}
              </a>
            ))}
          </li>
        ))}
      </ul>
    </main>
  );
}

function GalleryPage({ id, title }: { id: GalleryId; title: string }) {
  const Render = GALLERY[id].render;
  return (
    <MotionProvider skipAnimations>
      <main data-gallery-entry={id}>
        <h1>{title}</h1>
        <div className="flex flex-col gap-6">
          <Render />
        </div>
      </main>
    </MotionProvider>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    entry ? <GalleryPage id={entry.id} title={entry.title} /> : <GalleryIndex />,
  );
}
