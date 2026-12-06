// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CanvasContext } from "@pixelapp/context.ts";
import { getRoom, getRoomPixels } from "@pixelapp/db.ts";
import { renderPage } from "@pixelapp/layout.tsx";
import { BOARD_HEIGHT, BOARD_WIDTH } from "@pixelapp/thumbnail.ts";

export const handler = {
  GET(ctx: CanvasContext) {
    const room = getRoom(ctx.state.db, ctx.params.id);
    if (!room) {
      return ctx.text("Board not found", { status: 404 });
    }

    const pixels = getRoomPixels(ctx.state.db, room.id);
    const { CanvasBoard } = ctx.state.islands;

    return renderPage(
      ctx,
      {
        title: room.name,
        description: `Live collaborative pixel board ${room.name} on PixelApp.`,
        ogImage: `${ctx.url.origin}/boards/${room.id}/thumbnail.png?v=${room.updated_at}`,
        hydrate: true,
        fullWidth: true,
      },
      <CanvasBoard
        roomId={room.id}
        roomName={room.name}
        cols={room.cols}
        rows={room.rows}
        boardWidth={BOARD_WIDTH}
        boardHeight={BOARD_HEIGHT}
        initialPixels={pixels}
      />,
    );
  },
};
