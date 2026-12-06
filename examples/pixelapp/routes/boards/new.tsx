// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { CanvasContext } from "@pixelapp/context.ts";
import { createRoom } from "@pixelapp/db.ts";

export const handler = {
  async POST(ctx: CanvasContext) {
    const form = await ctx.req.formData();
    const name = String(form.get("name") ?? "").trim() || "Untitled Board";
    const room = createRoom(ctx.state.db, name);
    return ctx.redirect(`/boards/${room.id}`, 303);
  },
};
