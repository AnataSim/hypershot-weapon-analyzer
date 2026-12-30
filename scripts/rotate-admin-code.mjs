#!/usr/bin/env node
// Generates a fresh one-time 16-character CSPRNG alphanumeric Admin code and prints its scrypt hash.
// Usage: node scripts/rotate-admin-code.mjs [--push-vercel]

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
let code = "";
for (let i = 0; i < 16; i++) {
  code += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
}

const salt = crypto.randomBytes(16);
const derived = crypto.scryptSync(code, salt, 32, { N: 16384, r: 8, p: 1 });
const hash = `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;

// Update local .env.local if present
const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envLocalPath)) {
  const lines = fs
    .readFileSync(envLocalPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => !l.startsWith("ADMIN_CODE_HASH="));
  lines.push(`ADMIN_CODE_HASH=${hash}`);
  fs.writeFileSync(envLocalPath, lines.filter(Boolean).join("\n") + "\n", "utf8");
}

if (process.argv.includes("--push-vercel")) {
  const tmpFile = path.join(os.tmpdir(), `hs-otp-${crypto.randomBytes(8).toString("hex")}.txt`);
  fs.writeFileSync(tmpFile, hash, { mode: 0o600 });
  try {
    const fd = fs.openSync(tmpFile, "r");
    const cmd = process.platform === "win32" ? "cmd.exe" : "npx";
    const args =
      process.platform === "win32"
        ? ["/d", "/s", "/c", "npx -y vercel@latest env add ADMIN_CODE_HASH --environment production --type secret --force --confirm-name ADMIN_CODE_HASH"]
        : ["-y", "vercel@latest", "env", "add", "ADMIN_CODE_HASH", "--environment", "production", "--type", "secret", "--force", "--confirm-name", "ADMIN_CODE_HASH"];
    const res = spawnSync(cmd, args, {
      stdio: [fd, "inherit", "inherit"]
    });
    fs.closeSync(fd);
    if (res.status !== 0) {
      process.exitCode = res.status || 1;
    }
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

console.log(`ONE_TIME_ADMIN_CODE=${code}`);
