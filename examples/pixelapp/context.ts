// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { DatabaseSync } from "andromeda:sqlite";
import type { Context as PerseiContext } from "persei";
import type { AssetManifest } from "persei/assets.ts";
import type { Islands } from "persei/islands.ts";
import type { RoomHub } from "./hub.ts";

export interface CanvasState {
  db: DatabaseSync;
  hub: RoomHub;
  islands: Islands;
  manifest?: AssetManifest;
}

export type CanvasContext = PerseiContext<CanvasState>;
