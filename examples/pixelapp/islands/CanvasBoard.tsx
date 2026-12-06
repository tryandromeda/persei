/** @jsxImportSource preact */
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  Check,
  Download,
  Eraser,
  Grid3X3,
  Palette,
  Share2,
  Trash2,
  Users,
} from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";

interface PixelCell {
  x: number;
  y: number;
  color: string;
}

interface PeerInfo {
  id: string;
  name: string;
  color: string;
}

interface RemoteCursor extends PeerInfo {
  x: number;
  y: number;
}

export interface CanvasBoardProps {
  roomId: string;
  roomName: string;
  cols: number;
  rows: number;
  boardWidth: number;
  boardHeight: number;
  initialPixels: PixelCell[];
}

type ToolMode = "pixel" | "eraser";

// Primary Nyx quick swatches sourced from https://github.com/load1n9/themes (themes/nyx.json).
const QUICK_SWATCHES = [
  "#e6e6e6",
  "#abb2bf",
  "#4aa5f0",
  "#42b3c2",
  "#8cc265",
  "#e5c07b",
  "#e05561",
  "#c162de",
];

// Extended color palette displayed inside the "More colors" popup.
const EXTENDED_PALETTE: { label: string; colors: string[] }[] = [
  {
    label: "Nyx Core",
    colors: [
      "#e6e6e6", "#d7dae0", "#abb2bf", "#7a849c", "#636b78", "#495162", "#3e4452", "#1b1e24",
    ],
  },
  {
    label: "Blues & Cyans",
    colors: [
      "#4dc4ff", "#4aa5f0", "#74ade8", "#2d7dd2", "#1d4ed8", "#4cd1e0", "#42b3c2", "#267d8a",
    ],
  },
  {
    label: "Greens & Teals",
    colors: [
      "#a5e075", "#8cc265", "#56b6c2", "#34d399", "#10b981", "#2f855a", "#65a30d", "#3f6212",
    ],
  },
  {
    label: "Warm & Gold",
    colors: [
      "#fde047", "#e5c07b", "#f0a45d", "#d19a66", "#d18f52", "#f97316", "#ea580c", "#9a3412",
    ],
  },
  {
    label: "Reds & Pinks",
    colors: [
      "#ff616e", "#e05561", "#e06c75", "#c24038", "#991b1b", "#f472b6", "#ec4899", "#be185d",
    ],
  },
  {
    label: "Purples & Violets",
    colors: [
      "#de73ff", "#c162de", "#d16fc2", "#a855f7", "#8b5cf6", "#6366f1", "#4f46e5", "#3730a3",
    ],
  },
];

function pixelKey(x: number, y: number): string {
  return `${x},${y}`;
}

export default function CanvasBoard({
  roomId,
  roomName,
  cols,
  rows,
  boardWidth,
  boardHeight,
  initialPixels,
}: CanvasBoardProps) {
  const [tool, setTool] = useState<ToolMode>("pixel");
  const [color, setColor] = useState<string>("#4aa5f0");
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [connected, setConnected] = useState<boolean>(false);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [cursors, setCursors] = useState<Record<string, RemoteCursor>>({});
  const [hoverCoord, setHoverCoord] = useState<string>("cell 0, 0");
  const [copied, setCopied] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paletteRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const showGridRef = useRef<boolean>(showGrid);
  showGridRef.current = showGrid;
  const drawingRef = useRef<boolean>(false);
  const lastPixelRef = useRef<string | null>(null);
  const lastCursorSentRef = useRef<number>(0);

  const pixelsRef = useRef<Map<string, PixelCell>>(
    new Map(initialPixels.map((p) => [pixelKey(p.x, p.y), p])),
  );

  const redraw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#040505";
    ctx.fillRect(0, 0, boardWidth, boardHeight);

    const cellW = boardWidth / cols;
    const cellH = boardHeight / rows;

    for (const pixel of pixelsRef.current.values()) {
      ctx.fillStyle = pixel.color;
      ctx.fillRect(
        Math.floor(pixel.x * cellW),
        Math.floor(pixel.y * cellH),
        Math.ceil(cellW),
        Math.ceil(cellH),
      );
    }

    if (showGridRef.current) {
      ctx.strokeStyle = "#15181d";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= cols; x++) {
        const px = Math.round(x * cellW) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, boardHeight);
      }
      for (let y = 0; y <= rows; y++) {
        const py = Math.round(y * cellH) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(boardWidth, py);
      }
      ctx.stroke();
    }
  };

  useEffect(() => {
    redraw();
  }, [showGrid]);

  // Close the color popup on outside click or Escape.
  useEffect(() => {
    if (!paletteOpen || typeof window === "undefined") return;
    const onPointerDown = (event: MouseEvent) => {
      if (paletteRef.current && !paletteRef.current.contains(event.target as Node)) {
        setPaletteOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPaletteOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [paletteOpen]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    let cancelled = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/boards/${roomId}`);
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        if (!cancelled) setConnected(true);
      });

      ws.addEventListener("close", () => {
        if (!cancelled) {
          setConnected(false);
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      });

      ws.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === "welcome" || msg.type === "presence") {
          if (Array.isArray(msg.peers)) {
            setPeers(msg.peers as PeerInfo[]);
          }
          return;
        }

        if (msg.type === "pixel") {
          const x = Number(msg.x);
          const y = Number(msg.y);
          const key = pixelKey(x, y);
          if (msg.color === null) {
            pixelsRef.current.delete(key);
          } else if (typeof msg.color === "string") {
            pixelsRef.current.set(key, { x, y, color: msg.color });
          }
          redraw();
          return;
        }

        if (msg.type === "clear") {
          pixelsRef.current.clear();
          redraw();
          return;
        }

        if (msg.type === "cursor") {
          const cursor: RemoteCursor = {
            id: String(msg.id),
            name: String(msg.name),
            color: String(msg.color),
            x: Number(msg.x),
            y: Number(msg.y),
          };
          setCursors((prev) => ({ ...prev, [cursor.id]: cursor }));
          return;
        }

        if (msg.type === "cursor_leave") {
          const id = String(msg.id);
          setCursors((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
        }
      });
    };

    connect();
    redraw();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [roomId]);

  const sendJson = (payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const getBoardCoords = (event: PointerEvent): [number, number] => {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * boardWidth;
    const y = ((event.clientY - rect.top) / rect.height) * boardHeight;
    return [
      Math.max(0, Math.min(boardWidth, x)),
      Math.max(0, Math.min(boardHeight, y)),
    ];
  };

  const paintCellAt = (bx: number, by: number, cellColor: string | null) => {
    const cx = Math.max(0, Math.min(cols - 1, Math.floor((bx / boardWidth) * cols)));
    const cy = Math.max(0, Math.min(rows - 1, Math.floor((by / boardHeight) * rows)));
    const key = pixelKey(cx, cy);
    if (lastPixelRef.current === `${key}:${cellColor}`) return;
    lastPixelRef.current = `${key}:${cellColor}`;

    if (cellColor === null) {
      pixelsRef.current.delete(key);
    } else {
      pixelsRef.current.set(key, { x: cx, y: cy, color: cellColor });
    }
    redraw();
    sendJson({ type: "pixel", x: cx, y: cy, color: cellColor });
  };

  const handlePointerDown = (event: PointerEvent) => {
    event.preventDefault();
    const canvas = canvasRef.current;
    canvas?.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    lastPixelRef.current = null;

    const [bx, by] = getBoardCoords(event);
    paintCellAt(bx, by, tool === "eraser" ? null : color);
  };

  const handlePointerMove = (event: PointerEvent) => {
    const [bx, by] = getBoardCoords(event);
    const cx = Math.max(0, Math.min(cols - 1, Math.floor((bx / boardWidth) * cols)));
    const cy = Math.max(0, Math.min(rows - 1, Math.floor((by / boardHeight) * rows)));
    setHoverCoord(`cell ${cx}, ${cy}`);

    const now = Date.now();
    if (now - lastCursorSentRef.current > 45) {
      lastCursorSentRef.current = now;
      sendJson({ type: "cursor", x: bx / boardWidth, y: by / boardHeight });
    }

    if (!drawingRef.current) return;
    paintCellAt(bx, by, tool === "eraser" ? null : color);
  };

  const finishDrawing = () => {
    drawingRef.current = false;
    lastPixelRef.current = null;
  };

  const selectColor = (hex: string, closePopup = false) => {
    setColor(hex);
    if (tool === "eraser") setTool("pixel");
    if (closePopup) setPaletteOpen(false);
  };

  const handleClear = () => {
    if (!window.confirm("Clear all pixels on this board?")) return;
    pixelsRef.current.clear();
    redraw();
    sendJson({ type: "clear" });
  };

  const handleCopyLink = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      });
    }
  };

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.download = `${roomId}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  };

  const isCustomColor = !QUICK_SWATCHES.includes(color);

  return (
    <div className="studio-shell">
      <div className="studio-topbar">
        <div className="studio-title-group">
          <h1>{roomName}</h1>
          <span className="studio-room-id">#{roomId}</span>
        </div>

        <div className="studio-status-group">
          <div className="studio-peers" aria-label="Online collaborators">
            <span className="peer-chip">
              <Users size={12} />
              <span>{peers.length || 1} online</span>
            </span>
            {peers.slice(0, 4).map((peer) => (
              <span key={peer.id} className="peer-chip">
                <span className="nyx-dot" style={{ background: peer.color }} />
                <span>{peer.name}</span>
              </span>
            ))}
          </div>

          <button type="button" className="nyx-btn" onClick={handleCopyLink}>
            {copied ? <Check size={14} /> : <Share2 size={14} />}
            <span>{copied ? "Copied" : "Share"}</span>
          </button>

          <button type="button" className="nyx-btn" onClick={handleDownloadPng}>
            <Download size={14} />
            <span>PNG</span>
          </button>
        </div>
      </div>

      <div className="studio-toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className={tool === "pixel" ? "tool-btn is-active" : "tool-btn"}
            onClick={() => setTool("pixel")}
          >
            <Grid3X3 size={15} />
            <span>Pixel</span>
          </button>
          <button
            type="button"
            className={tool === "eraser" ? "tool-btn is-active" : "tool-btn"}
            onClick={() => setTool("eraser")}
          >
            <Eraser size={15} />
            <span>Eraser</span>
          </button>

          <span className="toolbar-divider" />

          <div className="swatch-row" role="radiogroup" aria-label="Quick Nyx palette">
            {QUICK_SWATCHES.map((hex) => (
              <button
                key={hex}
                type="button"
                className={color === hex ? "swatch is-selected" : "swatch"}
                style={{ background: hex }}
                aria-label={`Color ${hex}`}
                onClick={() => selectColor(hex)}
              />
            ))}
          </div>

          <div className="palette-anchor" ref={paletteRef}>
            <button
              type="button"
              className={paletteOpen || isCustomColor ? "tool-btn is-active" : "tool-btn"}
              aria-expanded={paletteOpen}
              aria-haspopup="dialog"
              onClick={() => setPaletteOpen((open) => !open)}
            >
              <span className="active-color-dot" style={{ background: color }} />
              <Palette size={14} />
              <span>More colors</span>
            </button>

            {paletteOpen
              ? (
                <div className="palette-popover" role="dialog" aria-label="More colors">
                  <div className="palette-popover-header">
                    <span>Color Palette</span>
                    <span className="palette-hex-readout">{color.toUpperCase()}</span>
                  </div>

                  <div className="palette-groups">
                    {EXTENDED_PALETTE.map((group) => (
                      <div key={group.label} className="palette-group">
                        <span className="palette-group-label">{group.label}</span>
                        <div className="palette-group-grid">
                          {group.colors.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              className={color.toLowerCase() === hex.toLowerCase() ? "swatch is-selected" : "swatch"}
                              style={{ background: hex }}
                              title={hex}
                              aria-label={`Color ${hex}`}
                              onClick={() => selectColor(hex, true)}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  <label className="palette-custom-row">
                    <span>Custom hex</span>
                    <input
                      type="color"
                      value={color}
                      onInput={(e) => selectColor((e.target as HTMLInputElement).value)}
                    />
                  </label>
                </div>
              )
              : null}
          </div>
        </div>

        <div className="toolbar-group">
          <button
            type="button"
            className={showGrid ? "tool-btn is-active" : "tool-btn"}
            onClick={() => setShowGrid((prev) => !prev)}
          >
            <Grid3X3 size={14} />
            <span>Grid</span>
          </button>

          <button type="button" className="nyx-btn nyx-btn-danger" onClick={handleClear}>
            <Trash2 size={14} />
            <span>Clear</span>
          </button>
        </div>
      </div>

      <div className="stage-frame">
        <canvas
          ref={canvasRef}
          width={boardWidth}
          height={boardHeight}
          className="stage-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrawing}
          onPointerCancel={finishDrawing}
          onPointerLeave={finishDrawing}
        />

        <div className="cursor-layer" aria-hidden="true">
          {Object.values(cursors).map((cursor) => (
            <div
              key={cursor.id}
              className="remote-cursor"
              style={{
                left: `${cursor.x * 100}%`,
                top: `${cursor.y * 100}%`,
              }}
            >
              <span className="remote-cursor-dot" style={{ background: cursor.color }} />
              <span className="remote-cursor-label" style={{ background: cursor.color }}>
                {cursor.name}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="studio-footer">
        <span>{hoverCoord}</span>
        <span className={connected ? "conn-status is-connected" : "conn-status is-offline"}>
          <span className="nyx-dot" />
          <span>{connected ? "Live sync connected" : "Reconnecting..."}</span>
        </span>
      </div>
    </div>
  );
}
