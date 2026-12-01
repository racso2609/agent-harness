import fs from "node:fs";
import path from "node:path";
import { logger } from "@/utils/logger";

type ReadFailure = "missing" | "corrupt" | "unreadable";

type ReadResult<T> = { ok: true; value: T } | { ok: false; failure: ReadFailure; error?: unknown };

const backupPath = (filePath: string) => `${filePath}.bak`;

const readJson = <T>(filePath: string): ReadResult<T> => {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(filePath, "utf8")) as T };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, failure: "missing" };

    return {
      ok: false,
      failure: error instanceof SyntaxError ? "corrupt" : "unreadable",
      error,
    };
  }
};

// Writes through a temp file so a crash mid-write cannot truncate the previous
// record. The previous version is copied to .bak before the rename, which is
// what lets readJsonWithBackup recover a record that was already corrupt on
// disk when this process started.
export const writeFileAtomic = (filePath: string, contents: string) => {
  const tmp = `${filePath}.tmp`;

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    try {
      fs.copyFileSync(filePath, backupPath(filePath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    fs.writeFileSync(tmp, contents, "utf8");
    const fd = fs.openSync(tmp, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
};

// Reads a JSON file, falling back to its .bak only when the primary exists but
// cannot be read or parsed. A missing primary stays missing: a deleted file
// must not be resurrected from a backup.
export const readJsonWithBackup = <T>(filePath: string, label: string): T | null => {
  const primary = readJson<T>(filePath);
  if (primary.ok) return primary.value;
  if (primary.failure === "missing") return null;

  logger.warn(
    { path: filePath, err: primary.error },
    `${label} is ${primary.failure}; trying backup`,
  );

  const backup = readJson<T>(backupPath(filePath));
  if (backup.ok) {
    logger.warn({ path: filePath, backup: backupPath(filePath) }, `${label} loaded from backup`);
    return backup.value;
  }

  if (backup.failure !== "missing") {
    logger.warn(
      { path: backupPath(filePath), err: backup.error },
      `${label} backup is ${backup.failure}`,
    );
  }

  return null;
};
