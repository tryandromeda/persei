# PixelApp

A collaborative pixel canvas built on [Persei](https://github.com/tryandromeda/persei) and Andromeda, styled with the **Nyx** theme from [load1n9/themes](https://github.com/load1n9/themes).

## Features

- **Persei SSR + Preact Islands**: Fast server-rendered lobby and board pages with selective client hydration for the interactive canvas.
- **Real-Time Collaboration**: Live pixel painting, eraser, extended Nyx color palette popup, clear, presence chips, and multiplayer cursors over `upgradeWebSocket` from `andromeda:http`.
- **SQLite Persistence**: Boards and pixel grids are stored in `pixelapp.sqlite` via `andromeda:sqlite`.
- **GPU Canvas Thumbnails**: `GET /boards/:id/thumbnail.png` renders live PNG previews on the server with Andromeda's GPU `OffscreenCanvas`.

## Run locally

```sh
cd examples/pixelapp
../../target/debug/andromeda run server.tsx
```

Then open [http://localhost:8095](http://localhost:8095) in two browser tabs to draw together in real time.
