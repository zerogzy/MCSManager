import net from "net";
import { $t } from "../../i18n";

// Node SFTP address: the host name or IP users connect to. No scheme, port, path
// or whitespace; empty means the node offers no SFTP.

const HOST_LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const HOST_NAME = new RegExp(String.raw`^(?=.{1,253}$)${HOST_LABEL}(?:\.${HOST_LABEL})*\.?$`);

/** Validate and normalize an SFTP address. Throws a user-facing error when invalid. */
export function normalizeSftpAddress(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new Error($t("TXT_CODE_sftp.addressInvalid"));
  const text = value.trim();
  if (text === "") return "";
  if (/\s/.test(text) || text.includes("://") || /[/\\?#@]/.test(text)) {
    throw new Error($t("TXT_CODE_sftp.addressInvalid"));
  }
  if (net.isIPv4(text) || net.isIPv6(text)) return text;
  // [IPv6] without a port is accepted and stored bare.
  const bracketed = text.match(/^\[([^\]]+)\]$/);
  if (bracketed && net.isIPv6(bracketed[1])) return bracketed[1];
  if (/^\[[^\]]+\]:\d+$/.test(text) || /^[^:]+:\d+$/.test(text)) {
    throw new Error($t("TXT_CODE_sftp.addressHasPort"));
  }
  if (HOST_NAME.test(text)) return text;
  throw new Error($t("TXT_CODE_sftp.addressInvalid"));
}
