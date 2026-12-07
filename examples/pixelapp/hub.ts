// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Manages live WebSocket rooms, presence, cursor broadcasts, and SQLite persistence.

import type { DatabaseSync } from "andromeda:sqlite";
import {
  addRoomStroke,
  clearRoom,
  deleteLastStroke,
  getRoom,
  setRoomPixel,
} from "./db.ts";

const PLAYER_COLORS = [
  "#4aa5f0",
  "#a5e075",
  "#de73ff",
  "#f0a45d",
  "#4cd1e0",
  "#ff616e",
  "#e5c07b",
  "#c162de",
];

const ADJECTIVES = ["lunar", "velvet", "cobalt", "amber", "nova", "astral", "prism", "dusk"];
const NOUNS = ["fox", "owl", "lynx", "moth", "orca", "wren", "crane", "hare"];

export interface PeerInfo {
  id: string;
  name: string;
  color: string;
}

interface ClientConn {
  socket: WebSocket;
  peer: PeerInfo;
}

function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

export class RoomHub {
  private rooms = new Map<string, Set<ClientConn>>();
  private nextClientId = 1;

  onlineCount(roomId: string): number {
    return this.rooms.get(roomId)?.size ?? 0;
  }

  attach(db: DatabaseSync, roomId: string, socket: WebSocket, requestedName?: string): void {
    const room = getRoom(db, roomId);
    if (!room) {
      socket.close(1008, "Board not found");
      return;
    }

    const id = `p${this.nextClientId++}`;
    const color = PLAYER_COLORS[(this.nextClientId - 2) % PLAYER_COLORS.length];
    const cleanName = requestedName?.trim().slice(0, 24);
    const name = cleanName ||
      `${ADJECTIVES[this.nextClientId % ADJECTIVES.length]}-${NOUNS[this.nextClientId % NOUNS.length]}`;

    const client: ClientConn = { socket, peer: { id, name, color } };
    let members = this.rooms.get(roomId);
    if (!members) {
      members = new Set();
      this.rooms.set(roomId, members);
    }
    members.add(client);

    const sendWelcome = () => {
      this.safeSend(socket, {
        type: "welcome",
        self: client.peer,
        peers: this.listPeers(roomId),
      });
      this.broadcast(roomId, { type: "presence", peers: this.listPeers(roomId) }, client);
    };

    if (socket.readyState === WebSocket.OPEN) {
      sendWelcome();
    } else {
      socket.addEventListener("open", sendWelcome);
    }

    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === "pixel") {
        const x = Number(msg.x);
        const y = Number(msg.y);
        if (
          !Number.isInteger(x) ||
          !Number.isInteger(y) ||
          x < 0 ||
          y < 0 ||
          x >= room.cols ||
          y >= room.rows
        ) {
          return;
        }
        const colorVal = msg.color === null ? null : isValidHexColor(msg.color) ? msg.color : null;
        if (msg.color !== null && colorVal === null) return;
        setRoomPixel(db, roomId, x, y, colorVal);
        this.broadcast(roomId, { type: "pixel", x, y, color: colorVal, author: client.peer.id }, client);
        return;
      }

      if (msg.type === "stroke") {
        if (!isValidHexColor(msg.color)) return;
        const size = Math.max(1, Math.min(48, Number(msg.size) || 4));
        if (!Array.isArray(msg.points) || msg.points.length === 0 || msg.points.length > 4000) {
          return;
        }
        const points: [number, number][] = [];
        for (const pt of msg.points) {
          if (!Array.isArray(pt) || pt.length !== 2) continue;
          const px = Number(pt[0]);
          const py = Number(pt[1]);
          if (Number.isFinite(px) && Number.isFinite(py)) {
            points.push([Math.round(px * 10) / 10, Math.round(py * 10) / 10]);
          }
        }
        if (points.length === 0) return;
        const saved = addRoomStroke(db, roomId, client.peer.name, msg.color, size, points);
        this.broadcast(roomId, { type: "stroke", stroke: saved });
        return;
      }

      if (msg.type === "cursor") {
        const x = Number(msg.x);
        const y = Number(msg.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        this.broadcast(
          roomId,
          {
            type: "cursor",
            id: client.peer.id,
            name: client.peer.name,
            color: client.peer.color,
            x,
            y,
          },
          client,
        );
        return;
      }

      if (msg.type === "undo") {
        const deletedId = deleteLastStroke(db, roomId);
        if (deletedId !== null) {
          this.broadcast(roomId, { type: "undo", strokeId: deletedId });
        }
        return;
      }

      if (msg.type === "clear") {
        clearRoom(db, roomId);
        this.broadcast(roomId, { type: "clear" });
      }
    });

    const cleanup = () => {
      const set = this.rooms.get(roomId);
      if (!set) return;
      set.delete(client);
      if (set.size === 0) {
        this.rooms.delete(roomId);
      } else {
        this.broadcast(roomId, { type: "presence", peers: this.listPeers(roomId) });
        this.broadcast(roomId, { type: "cursor_leave", id: client.peer.id });
      }
    };

    socket.addEventListener("close", cleanup);
    socket.addEventListener("error", cleanup);
  }

  private listPeers(roomId: string): PeerInfo[] {
    const members = this.rooms.get(roomId);
    if (!members) return [];
    return Array.from(members).map((c) => c.peer);
  }

  private broadcast(roomId: string, payload: unknown, except?: ClientConn): void {
    const members = this.rooms.get(roomId);
    if (!members) return;
    const text = JSON.stringify(payload);
    for (const member of members) {
      if (member === except) continue;
      if (member.socket.readyState === WebSocket.OPEN) {
        try {
          member.socket.send(text);
        } catch {
          // Closed connections are cleaned up by the close handler.
        }
      }
    }
  }

  private safeSend(socket: WebSocket, payload: unknown): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing sockets.
    }
  }
}
