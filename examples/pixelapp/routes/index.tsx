// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Plus, Users } from "lucide-preact";
import type { CanvasContext } from "@pixelapp/context.ts";
import { listRooms } from "@pixelapp/db.ts";
import { renderPage } from "@pixelapp/layout.tsx";

export const handler = {
  GET(ctx: CanvasContext) {
    const rooms = listRooms(ctx.state.db);

    return renderPage(
      ctx,
      {
        title: "PixelApp",
        description: "Live collaborative pixel canvas powered by Persei, WebSockets, SQLite, and Andromeda GPU Canvas.",
      },
      <>
        <section className="nyx-hero">
          <div>
            <h1>Collaborative Pixel Canvas</h1>
            <p>
              Paint pixel art together in real time. Every cell is persisted in SQLite and rendered
              into live PNG previews on the server using Andromeda&apos;s GPU Canvas.
            </p>
          </div>
          <form id="new-board" method="POST" action="/boards/new" className="nyx-create-form">
            <input
              type="text"
              name="name"
              placeholder="Board name (e.g. Sprite Lab)"
              maxLength={60}
              required
              className="nyx-input"
            />
            <button type="submit" className="nyx-btn nyx-btn-accent">
              <Plus size={14} strokeWidth={2.2} />
              <span>Create Board</span>
            </button>
          </form>
        </section>

        <div className="nyx-section-head">
          <h2>Boards ({rooms.length})</h2>
        </div>

        <section className="nyx-grid">
          {rooms.map((room) => {
            const online = ctx.state.hub.onlineCount(room.id);
            return (
              <a key={room.id} href={`/boards/${room.id}`} className="nyx-card">
                <div className="nyx-card-thumb">
                  <img
                    src={`/boards/${room.id}/thumbnail.png?v=${room.updated_at}`}
                    alt={`Preview of ${room.name}`}
                    loading="lazy"
                  />
                </div>
                <div className="nyx-card-body">
                  <div className="nyx-card-title">
                    <span>{room.name}</span>
                    {online > 0
                      ? (
                        <span className="nyx-pill-online">
                          <span className="nyx-dot" />
                          <Users size={11} />
                          {online}
                        </span>
                      )
                      : null}
                  </div>
                  <div className="nyx-card-meta">
                    <span>{room.cols}x{room.rows} grid</span>
                    <span>{room.pixel_count} px</span>
                  </div>
                </div>
              </a>
            );
          })}
        </section>
      </>,
    );
  },
};
