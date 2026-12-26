import express, { type Request, type Response, type NextFunction } from "express";

// /backup/create receives the entire local ledger as one JSON string inside the
// request body. routes/backup.ts allows snapshots up to 10 MB
// (MAX_SNAPSHOT_SIZE), but the global express.json({ limit: "2mb" }) in main.ts
// rejected larger snapshots with 413 before the route was reached — so weekly
// auto-backups silently failed once a shop's ledger (including the unbounded
// suggestion_log now captured by BACKUP_TABLES) grew past ~2 MB.
// Give only /backup/create a 12 MB parser (headroom for JSON escaping and the
// outer fields); every other route keeps the 2 MB limit.
export const BACKUP_CREATE_BODY_LIMIT = "12mb";

export function isBackupCreateRequest(req: Request): boolean {
  return req.method === "POST" && /^\/(?:api\/)?backup\/create\/?$/.test(req.path);
}

const backupCreateJson = express.json({ limit: BACKUP_CREATE_BODY_LIMIT });

export function backupCreateBodyParser(req: Request, res: Response, next: NextFunction): void {
  if (isBackupCreateRequest(req)) {
    backupCreateJson(req, res, next);
    return;
  }
  next();
}
