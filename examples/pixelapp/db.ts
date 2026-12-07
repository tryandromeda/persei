// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { DatabaseSync } from "andromeda:sqlite";

export interface Room {
  id: string;
  name: string;
  cols: number;
  rows: number;
  created_at: number;
  updated_at: number;
}

export interface RoomSummary extends Room {
  pixel_count: number;
  stroke_count: number;
}

export interface PixelCell {
  x: number;
  y: number;
  color: string;
}

export interface StrokeRecord {
  id: number;
  room_id: string;
  author: string;
  color: string;
  size: number;
  points: [number, number][];
  created_at: number;
}

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      cols INTEGER NOT NULL DEFAULT 64,
      rows INTEGER NOT NULL DEFAULT 40,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pixels (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      x INTEGER NOT NULL,
      y INTEGER NOT NULL,
      color TEXT NOT NULL,
      PRIMARY KEY (room_id, x, y)
    );

    CREATE TABLE IF NOT EXISTS strokes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      color TEXT NOT NULL,
      size REAL NOT NULL,
      points TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_strokes_room ON strokes(room_id, id);
  `);

  seedDefaultRoom(db);
  return db;
}

function seedDefaultRoom(db: DatabaseSync): void {
  const existing = db.prepare("SELECT COUNT(*) AS c FROM rooms").get() as unknown as { c: number };
  if (existing && existing.c > 0) return;

  const now = Date.now();
  db.prepare(
    "INSERT INTO rooms (id, name, cols, rows, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("pixelapp-studio", "PixelApp Studio", 64, 40, now, now);

  // Small pixel starfield and crescent emblem so the first board opens with Nyx accents.
  const starterPixels: PixelCell[] = [
    { x: 10, y: 8, color: "#4aa5f0" },
    { x: 11, y: 8, color: "#4dc4ff" },
    { x: 10, y: 9, color: "#4dc4ff" },
    { x: 52, y: 10, color: "#c162de" },
    { x: 53, y: 11, color: "#de73ff" },
    { x: 48, y: 29, color: "#42b3c2" },
    { x: 16, y: 30, color: "#8cc265" },
    { x: 30, y: 14, color: "#e5c07b" },
    { x: 31, y: 13, color: "#e5c07b" },
    { x: 32, y: 13, color: "#f0a45d" },
    { x: 29, y: 15, color: "#e5c07b" },
    { x: 29, y: 16, color: "#d19a66" },
    { x: 29, y: 17, color: "#d19a66" },
    { x: 30, y: 18, color: "#e5c07b" },
    { x: 31, y: 19, color: "#e5c07b" },
    { x: 32, y: 19, color: "#f0a45d" },
  ];

  const insert = db.prepare(
    "INSERT OR REPLACE INTO pixels (room_id, x, y, color) VALUES (?, ?, ?, ?)",
  );
  for (const p of starterPixels) {
    insert.run("pixelapp-studio", p.x, p.y, p.color);
  }
}

export function listRooms(db: DatabaseSync): RoomSummary[] {
  return db
    .prepare(`
      SELECT
        r.id,
        r.name,
        r.cols,
        r.rows,
        r.created_at,
        r.updated_at,
        (SELECT COUNT(*) FROM pixels p WHERE p.room_id = r.id) AS pixel_count,
        (SELECT COUNT(*) FROM strokes s WHERE s.room_id = r.id) AS stroke_count
      FROM rooms r
      ORDER BY r.updated_at DESC
    `)
    .all() as unknown as RoomSummary[];
}

export function getRoom(db: DatabaseSync, id: string): Room | null {
  const row = db
    .prepare("SELECT id, name, cols, rows, created_at, updated_at FROM rooms WHERE id = ?")
    .get(id) as unknown as Room | undefined;
  return row ?? null;
}

export function createRoom(db: DatabaseSync, name: string, cols = 64, rows = 40): Room {
  const slugBase = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "room";
  const suffix = Math.random().toString(36).slice(2, 6);
  const id = `${slugBase}-${suffix}`;
  const now = Date.now();
  db.prepare(
    "INSERT INTO rooms (id, name, cols, rows, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, name.trim().slice(0, 60) || "Untitled Board", cols, rows, now, now);
  return { id, name: name.trim().slice(0, 60) || "Untitled Board", cols, rows, created_at: now, updated_at: now };
}

export function getRoomPixels(db: DatabaseSync, roomId: string): PixelCell[] {
  return db
    .prepare("SELECT x, y, color FROM pixels WHERE room_id = ?")
    .all(roomId) as unknown as PixelCell[];
}

export function setRoomPixel(
  db: DatabaseSync,
  roomId: string,
  x: number,
  y: number,
  color: string | null,
): void {
  if (color === null) {
    db.prepare("DELETE FROM pixels WHERE room_id = ? AND x = ? AND y = ?").run(roomId, x, y);
  } else {
    db.prepare(
      "INSERT OR REPLACE INTO pixels (room_id, x, y, color) VALUES (?, ?, ?, ?)",
    ).run(roomId, x, y, color);
  }
  db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(Date.now(), roomId);
}

export function getRoomStrokes(db: DatabaseSync, roomId: string): StrokeRecord[] {
  const rows = db
    .prepare(
      "SELECT id, room_id, author, color, size, points, created_at FROM strokes WHERE room_id = ? ORDER BY id ASC",
    )
    .all(roomId) as unknown as Array<{
      id: number;
      room_id: string;
      author: string;
      color: string;
      size: number;
      points: string;
      created_at: number;
    }>;

  return rows.map((row) => ({
    ...row,
    points: JSON.parse(row.points) as [number, number][],
  }));
}

export function addRoomStroke(
  db: DatabaseSync,
  roomId: string,
  author: string,
  color: string,
  size: number,
  points: [number, number][],
): StrokeRecord {
  const now = Date.now();
  const result = db
    .prepare(
      "INSERT INTO strokes (room_id, author, color, size, points, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(roomId, author, color, size, JSON.stringify(points), now);
  db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(now, roomId);
  return {
    id: Number(result.lastInsertRowid),
    room_id: roomId,
    author,
    color,
    size,
    points,
    created_at: now,
  };
}

export function deleteLastStroke(db: DatabaseSync, roomId: string): number | null {
  const row = db
    .prepare("SELECT id FROM strokes WHERE room_id = ? ORDER BY id DESC LIMIT 1")
    .get(roomId) as unknown as { id: number } | undefined;
  if (!row) return null;
  db.prepare("DELETE FROM strokes WHERE id = ?").run(row.id);
  db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(Date.now(), roomId);
  return row.id;
}

export function clearRoom(db: DatabaseSync, roomId: string): void {
  db.prepare("DELETE FROM pixels WHERE room_id = ?").run(roomId);
  db.prepare("DELETE FROM strokes WHERE room_id = ?").run(roomId);
  db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").run(Date.now(), roomId);
}
