# Theme Four WebGL Experience

The React Three Fiber clubhouse owns the entrance, corridor, rooms and
camera. The Next.js host owns theme selection, localization and game routing.
The clubhouse controls the current room and mounts the isolated Elemental
Arena only while visiting its studio.

The original MIT copyright notice is retained in `LICENSE`. Retired portfolio
assets remain subject to the upstream reuse restrictions in Git history.

Build the module from the repository root with `pnpm run build:theme-four`.
The generated bundle is synchronized into `public/theme-four-experience/` and
is served by the Next.js application. Only the active clubhouse textures and their attribution
belong under `public/`. Vite copies the whole directory to `dist/` and the
offline manifest includes those resources. Neither build output is committed.

Run `pnpm dev` at the repository root for same-origin development with live
Vite sources. Run `pnpm lint:experiences` for both 3D applications. This legacy
JavaScript application is checked with ESLint and Vite, not the host's `tsc`.
The host bridge is shared through `@xm-games/experience-bridge`; do not duplicate
its message names or weaken the parent/source/origin validation.

Unused upstream templates, the superseded corridor implementation and one-off
patch scripts have been removed. Their previous versions remain in Git history.
