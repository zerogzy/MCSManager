// SFTP helpers shared by the node settings form and the SFTP dialog.

export const SFTP_DEFAULT_PORT = 24446;

const HOST_LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const HOST_NAME = new RegExp(String.raw`^(?=.{1,253}$)${HOST_LABEL}(?:\.${HOST_LABEL})*\.?$`);
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIPv6(text: string) {
  if (!/^[0-9A-Fa-f:.]+$/.test(text) || !text.includes(":")) return false;
  try {
    new URL(`http://[${text}]/`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate a node SFTP address (host name or IP, no scheme / port / path).
 * Returns the i18n key of the error, or undefined when valid (empty is valid).
 * Mirrors the panel's normalizeSftpAddress().
 */
export function sftpAddressError(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  if (text === "") return undefined;
  if (/\s/.test(text) || text.includes("://") || /[/\\?#@]/.test(text)) {
    return "TXT_CODE_sftp.addressInvalid";
  }
  if (IPV4.test(text) || isIPv6(text)) return undefined;
  const bracketed = text.match(/^\[([^\]]+)\]$/);
  if (bracketed && isIPv6(bracketed[1])) return undefined;
  if (/^\[[^\]]+\]:\d+$/.test(text) || /^[^:]+:\d+$/.test(text)) {
    return "TXT_CODE_sftp.addressHasPort";
  }
  if (HOST_NAME.test(text)) return undefined;
  return "TXT_CODE_sftp.addressInvalid";
}

/** Returns the i18n key of the error, or undefined when the port is 1-65535. */
export function sftpPortError(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535) return "TXT_CODE_sftp.invalidPort";
  return undefined;
}

function urlHost(host: string) {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * WinSCP host key fingerprint from the daemon's OpenSSH-style "SHA256:<base64>":
 * "ssh-ed25519-<base64url, no padding>" (the daemon host key is always ed25519).
 */
export function winscpFingerprint(fingerprint: string) {
  const hash = String(fingerprint ?? "")
    .replace(/^SHA256:/, "")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return hash ? `ssh-ed25519-${hash}` : "";
}

export interface WinscpLinkOptions {
  host: string;
  port: number;
  account: string;
  fingerprint: string;
  // Present only while the dialog still shows the password.
  password?: string;
}

/** WinSCP site name for an account on a node: "<account>@<host>:<port>". */
export function winscpSiteName(options: Pick<WinscpLinkOptions, "host" | "port" | "account">) {
  return `${options.account}@${urlHost(options.host)}:${options.port}`;
}

/**
 * WinSCP session link (design D11):
 *   with password:     winscp-sftp:account:password;fingerprint=..;x-name=<site>@host:port/;save
 *   without password:  winscp-sftp:<site>/
 * where <site> is "<account>@<host>:<port>".
 *
 * No "//": browsers then treat the rest as an opaque path and do not percent-encode
 * ";" and "=", so WinSCP receives the parameters intact. The password form saves
 * the site. The other form names that site: WinSCP opens the saved site (with the
 * password stored in it) when one has this name, and otherwise reads the same text
 * as account@host:port and connects, asking for the password. It never saves.
 */
export function buildWinscpLink(options: WinscpLinkOptions) {
  const account = encodeURIComponent(options.account);
  const address = `${urlHost(options.host)}:${options.port}`;
  if (!options.password) return `winscp-sftp:${account}@${address}/`;
  let userInfo = `${account}:${encodeURIComponent(options.password)}`;
  const fingerprint = winscpFingerprint(options.fingerprint);
  if (fingerprint) userInfo += `;fingerprint=${fingerprint}`;
  userInfo += `;x-name=${encodeURIComponent(winscpSiteName(options))}`;
  return `winscp-sftp:${userInfo}@${address}/;save`;
}
