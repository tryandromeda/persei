// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Renders a live PNG preview of any room using Andromeda's GPU OffscreenCanvas.

import type { PixelCell, Room, StrokeRecord } from "./db.ts";

export const BOARD_WIDTH = 960;
export const BOARD_HEIGHT = 600;

export async function renderRoomThumbnailPng(
  room: Room,
  pixels: PixelCell[],
  strokes: StrokeRecord[],
  width = 480,
  height = 300,
): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context is not available");
  }

  // Nyx void canvas background.
  ctx.fillStyle = "#040505";
  ctx.fillRect(0, 0, width, height);

  const cellW = width / room.cols;
  const cellH = height / room.rows;

  // Subtle Nyx grid lines.
  ctx.strokeStyle = "#15181d";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= room.cols; x += 4) {
    const px = Math.round(x * cellW) + 0.5;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
  }
  for (let y = 0; y <= room.rows; y += 4) {
    const py = Math.round(y * cellH) + 0.5;
    ctx.moveTo(0, py);
    ctx.lineTo(width, py);
  }
  ctx.stroke();

  // Persisted pixel cells.
  for (const pixel of pixels) {
    ctx.fillStyle = pixel.color;
    ctx.fillRect(
      Math.floor(pixel.x * cellW),
      Math.floor(pixel.y * cellH),
      Math.ceil(cellW),
      Math.ceil(cellH),
    );
  }

  // Persisted freehand whiteboard strokes scaled from the canonical board dimensions.
  const scaleX = width / BOARD_WIDTH;
  const scaleY = height / BOARD_HEIGHT;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(1.5, stroke.size * scaleX);
    ctx.beginPath();
    ctx.moveTo(stroke.points[0][0] * scaleX, stroke.points[0][1] * scaleY);
    if (stroke.points.length === 1) {
      ctx.lineTo(
        stroke.points[0][0] * scaleX + 0.5,
        stroke.points[0][1] * scaleY + 0.5,
      );
    } else {
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i][0] * scaleX, stroke.points[i][1] * scaleY);
      }
    }
    ctx.stroke();
  }

  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}
