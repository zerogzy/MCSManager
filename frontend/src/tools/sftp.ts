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

/**
 * WinSCP site name from the instance name: "/" separates site folders in WinSCP,
 * control characters are dropped. Empty when nothing usable remains.
 */
export function winscpSiteName(name: string) {
  return Array.from(String(name ?? ""))
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .replace(/\//g, "-")
    .trim();
}

export interface WinscpLinkOptions {
  host: string;
  port: number;
  account: string;
  fingerprint: string;
  instanceName: string;
  // Present only while the dialog still shows the password.
  password?: string;
}

/**
 * WinSCP session link (design D11):
 *   with password:     winscp-sftp:account:password;fingerprint=..;x-name=..@host:port/;save
 *   without password:  winscp-sftp:account;fingerprint=..;x-name=..@host:port/
 *
 * No "//": browsers then treat the rest as an opaque path and do not percent-encode
 * ";" and "=", so WinSCP receives the parameters intact. The name is pre-encoded,
 * leaving the browser nothing to rewrite. The password form saves a site named
 * after the instance; the other form only connects, so a saved site (and the
 * password saved in it) is never overwritten.
 */
export function buildWinscpLink(options: WinscpLinkOptions) {
  let userInfo = encodeURIComponent(options.account);
  if (options.password) userInfo += `:${encodeURIComponent(options.password)}`;
  const fingerprint = winscpFingerprint(options.fingerprint);
  if (fingerprint) userInfo += `;fingerprint=${fingerprint}`;
  const siteName = winscpSiteName(options.instanceName);
  if (siteName) userInfo += `;x-name=${encodeURIComponent(siteName)}`;
  const save = options.password ? ";save" : "";
  return `winscp-sftp:${userInfo}@${urlHost(options.host)}:${options.port}/${save}`;
}
