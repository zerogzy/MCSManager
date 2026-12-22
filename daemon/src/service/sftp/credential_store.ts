import crypto from "crypto";

// In-memory SFTP entitlements (design D2, D3, D5).
// Each entitlement carries the user's SFTP password hash (sha256). Nothing here
// is ever written to disk: after a daemon restart the panel's next sync restores it.

const SFTP_ACCOUNT_LENGTH = 8;
const GLOBAL_INSTANCE_UUID = "global0001";

interface SftpEntitlementInput {
  userUuid: string;
  userName: string;
  // sha256 of the user's SFTP password, hex; absent when the user has none.
  passwordHash?: string;
  allInstances: boolean;
  instanceUuids: string[];
}

export interface SftpSyncPayload {
  enabled: boolean;
  entitlements: SftpEntitlementInput[];
}

interface Entitlement {
  userUuid: string;
  userName: string;
  passwordHash?: Buffer;
  allInstances: boolean;
  instanceUuids: Set<string>;
}

export interface SftpIdentity {
  userUuid: string;
  userName: string;
  instanceUuid: string;
  // Password hash the session logged in with; a different hash in a later sync closes it.
  passwordHash: Buffer;
}

export interface SftpSessionHandle {
  identity: SftpIdentity;
  close(reason: string): void;
}

export function sha256(text: string | Buffer) {
  return crypto.createHash("sha256").update(text).digest();
}

function sameBuffer(a: Buffer, b: Buffer) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class SftpCredentialStore {
  private enabled = false;
  private readonly entitlements = new Map<string, Entitlement>();
  private readonly sessions = new Set<SftpSessionHandle>();

  // listInstanceUuids returns every instance UUID currently on this daemon.
  constructor(private readonly listInstanceUuids: () => string[]) {}

  isEnabled() {
    return this.enabled;
  }

  /** Full replacement of the entitlement set (idempotent, self-healing). */
  applySync(payload: SftpSyncPayload) {
    this.enabled = payload.enabled === true;
    this.entitlements.clear();
    if (this.enabled) {
      for (const item of payload.entitlements) {
        this.entitlements.set(item.userUuid, {
          userUuid: item.userUuid,
          userName: item.userName,
          passwordHash: item.passwordHash ? Buffer.from(item.passwordHash, "hex") : undefined,
          allInstances: item.allInstances === true,
          instanceUuids: new Set(item.instanceUuids)
        });
      }
    }
    // Sessions that lost their entitlement or whose instance is gone.
    const existing = new Set(this.listInstanceUuids());
    this.closeSessions(
      (identity) =>
        !this.isEntitled(identity.userUuid, identity.instanceUuid) ||
        !existing.has(identity.instanceUuid),
      "entitlement changed"
    );
    // Sessions whose user reset or disabled the password (spec: SFTP Password Reset / Disable).
    this.closeSessions((identity) => {
      const hash = this.entitlements.get(identity.userUuid)?.passwordHash;
      return !hash || !sameBuffer(hash, identity.passwordHash);
    }, "password changed");
  }

  isEntitled(userUuid: string, instanceUuid: string) {
    if (!this.enabled || instanceUuid === GLOBAL_INSTANCE_UUID) return false;
    const entitlement = this.entitlements.get(userUuid);
    if (!entitlement) return false;
    return entitlement.allInstances || entitlement.instanceUuids.has(instanceUuid);
  }

  /** Instances (non-global) whose UUID starts with the login account. */
  resolveAccount(account: string) {
    if (typeof account !== "string" || account.length !== SFTP_ACCOUNT_LENGTH) return [];
    return this.listInstanceUuids().filter(
      (uuid) => uuid !== GLOBAL_INSTANCE_UUID && uuid.startsWith(account)
    );
  }

  /** Match the password against the users entitled to the instance the account resolves to. */
  verifyPassword(account: string, password: string): SftpIdentity | undefined {
    if (!this.enabled || typeof password !== "string") return undefined;
    const hash = sha256(password);
    for (const instanceUuid of this.resolveAccount(account)) {
      for (const entitlement of this.entitlements.values()) {
        if (!entitlement.passwordHash || !sameBuffer(entitlement.passwordHash, hash)) continue;
        if (!this.isEntitled(entitlement.userUuid, instanceUuid)) continue;
        return {
          userUuid: entitlement.userUuid,
          userName: entitlement.userName,
          instanceUuid,
          passwordHash: entitlement.passwordHash
        };
      }
    }
    return undefined;
  }

  /** True while an entitled user has a password (listener lifecycle, design D8). */
  hasUsableCredential() {
    if (!this.enabled) return false;
    for (const entitlement of this.entitlements.values()) {
      if (!entitlement.passwordHash) continue;
      if (entitlement.allInstances || entitlement.instanceUuids.size > 0) return true;
    }
    return false;
  }

  registerSession(session: SftpSessionHandle) {
    this.sessions.add(session);
    return () => this.sessions.delete(session);
  }

  getSessions() {
    return Array.from(this.sessions);
  }

  closeSessions(predicate: (identity: SftpIdentity) => boolean, reason: string) {
    let closed = 0;
    for (const session of Array.from(this.sessions)) {
      if (!predicate(session.identity)) continue;
      this.sessions.delete(session);
      closed++;
      session.close(reason);
    }
    return closed;
  }

  /** Forget everything (daemon shutdown / tests). */
  clear() {
    this.enabled = false;
    this.entitlements.clear();
    this.closeSessions(() => true, "server shutdown");
  }
}
