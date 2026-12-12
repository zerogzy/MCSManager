import crypto from "crypto";
import fs from "fs-extra";
import path from "path";
import { utils } from "ssh2";
import logger from "../log";

// The SFTP host key is a PEM (OpenSSH) file, not a JSON model, so it does not go
// through StorageSubsystem. It is the only SFTP state the daemon persists.
const HOST_KEY_FILE_NAME = "sftp_host_ed25519_key";

export interface SftpHostKey {
  privateKey: string;
  // OpenSSH style: "SHA256:" + unpadded base64 of the SHA-256 of the public key blob.
  fingerprint: string;
}

let cached: SftpHostKey | undefined;

export function hostKeyFilePath() {
  return path.normalize(path.join(process.cwd(), "data", "Config", HOST_KEY_FILE_NAME));
}

function sshFingerprint(publicBlob: Buffer) {
  const digest = crypto.createHash("sha256").update(publicBlob).digest("base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
}

function parseHostKey(privateKey: string): SftpHostKey {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) throw parsed;
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key || key.type !== "ssh-ed25519") throw new Error("SFTP host key is not an ed25519 key");
  return { privateKey, fingerprint: sshFingerprint(key.getPublicSSH()) };
}

function restrictPermission(filePath: string) {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    // Windows has limited chmod support; never let hardening break SFTP startup.
    logger.warn("Failed to restrict permissions of the SFTP host key file:", error);
  }
}

function generateHostKey(filePath: string): SftpHostKey {
  const { private: privateKey } = utils.generateKeyPairSync("ed25519");
  const hostKey = parseHostKey(privateKey);
  fs.mkdirsSync(path.dirname(filePath));
  // Write owner-only from the start, then rename into place (atomic, never world-readable).
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, privateKey, { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  restrictPermission(filePath);
  logger.info(`Generated SFTP host key (${hostKey.fingerprint}).`);
  return hostKey;
}

/**
 * Load the daemon SFTP host key, generating and persisting it on first use.
 * The private key text is never logged.
 */
export function getSftpHostKey(): SftpHostKey {
  if (cached) return cached;
  const filePath = hostKeyFilePath();
  if (fs.existsSync(filePath)) {
    cached = parseHostKey(fs.readFileSync(filePath, "utf-8"));
    restrictPermission(filePath);
  } else {
    cached = generateHostKey(filePath);
  }
  return cached;
}

// Test hook: forget the cached key so the next call reloads it from disk.
export function resetSftpHostKeyCache() {
  cached = undefined;
}
