import { randomUUID } from "crypto";

export function timeUuid() {
  let uuid = randomUUID().replace(/-/gim, "");
  const t = new Date().getTime() + "";
  uuid = uuid + t;
  return uuid;
}
