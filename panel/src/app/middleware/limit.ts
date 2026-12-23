import { Context } from "koa";
import { ROLE } from "../entity/user";
import { $t } from "../i18n";
import { singletonMemoryRedis } from "../service/mini_redis";
import { getUserFromCtx, getUserUuid } from "../service/passport_service";
import { execWithMutexId } from "../utils/sync";

const SPEED_LIMIT_KEY = "SpeedLimit";

export function speedLimit(seconds: number, errMsg?: string) {
  return async (ctx: Context, next: Function) => {
    // ctx.path comes from the request line only. ctx.URL is built from the Host
    // header, so a Host such as "x/1?" would change the key and bypass the cooldown.
    const requestPath = ctx.path;
    const user = getUserFromCtx(ctx);

    if (!user) throw new Error($t("TXT_CODE_permission.forbidden"));

    if (user.permission === ROLE.ADMIN) {
      return await next();
    }

    const speedCheckKey = `${SPEED_LIMIT_KEY}:${user.uuid}:${requestPath}`;
    const isExist = singletonMemoryRedis.get<boolean>(speedCheckKey);

    if (isExist) {
      ctx.status = 500;
      ctx.body =
        errMsg ||
        $t("TXT_CODE_c093bec9", {
          seconds: singletonMemoryRedis.ttl(speedCheckKey)
        });
      return;
    }

    singletonMemoryRedis.set(speedCheckKey, true, seconds);
    return await next();
  };
}

export function requestConcurrencyLimiter(url: string) {
  return async (ctx: Context, next: Function) => {
    const userId = getUserUuid(ctx) || "_anonymous_";
    const key = `UserConcurrencyLimiter:${userId}:${url}`;
    return await execWithMutexId(key, async () => {
      return await next();
    });
  };
}
