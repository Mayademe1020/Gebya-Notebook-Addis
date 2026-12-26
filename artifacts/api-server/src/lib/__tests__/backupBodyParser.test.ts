/**
 * @vitest-environment node
 *
 * /backup/create body-parser capacity contract.
 *
 * A snapshot is a full local-ledger JSON string sent as one field of a JSON
 * request body. routes/backup.ts allows up to 10 MB (MAX_SNAPSHOT_SIZE), so
 * the route-specific parser in lib/backupBodyParser.ts must let a >2 MB body
 * reach the route while all other endpoints keep main.ts's 2 MB cap.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { backupCreateBodyParser, BACKUP_CREATE_BODY_LIMIT } from "../backupBodyParser.js";

let server: Server;
let baseUrl = "";

function largeBody(payloadBytes: number) {
  return JSON.stringify({
    device_id: "device-1",
    name: "Auto-backup 2026-12-26",
    payload: "x".repeat(payloadBytes),
  });
}

beforeAll(async () => {
  const app = express();
  // Mirrors the parser order in main.ts.
  app.use(backupCreateBodyParser);
  app.use(express.json({ limit: "2mb" }));
  for (const path of ["/backup/create", "/api/backup/create"]) {
    app.post(path, (req, res) => {
      res.json({ ok: true, payloadLength: req.body.payload.length });
    });
  }
  app.post("/api/other", (_req, res) => res.json({ ok: true }));
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(err?.type === "entity.too.large" ? 413 : 500).json({ error: err?.message || "error" });
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe("/backup/create body parser", () => {
  it("accepts a snapshot larger than the global 2 MB cap on /api/backup/create", async () => {
    const payloadBytes = Math.ceil(2.5 * 1024 * 1024);
    const res = await fetch(`${baseUrl}/api/backup/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: largeBody(payloadBytes),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, payloadLength: payloadBytes });
  });

  it("accepts the same snapshot on the root-mounted /backup/create path", async () => {
    const payloadBytes = Math.ceil(2.5 * 1024 * 1024);
    const res = await fetch(`${baseUrl}/backup/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: largeBody(payloadBytes),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, payloadLength: payloadBytes });
  });

  it("keeps the 2 MB cap on other routes and enforces 12 MB on /backup/create", async () => {
    const overTwoMb = Math.ceil(2.5 * 1024 * 1024);
    const other = await fetch(`${baseUrl}/api/other`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: largeBody(overTwoMb),
    });
    expect(other.status).toBe(413);

    const overTwelveMb = Math.ceil(12.5 * 1024 * 1024);
    const tooBig = await fetch(`${baseUrl}/api/backup/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: largeBody(overTwelveMb),
    });
    expect(tooBig.status).toBe(413);
    expect(BACKUP_CREATE_BODY_LIMIT).toBe("12mb");
  });
});
