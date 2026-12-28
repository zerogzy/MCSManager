import { createHash, createHmac } from "crypto";
import type { BackupStorageSettings, BackupStorageTestResult } from "mcsmanager-common";
import { setTimeout as delay } from "timers/promises";

// Three S3 calls (design D3): ListObjectsV2, DeleteObjects and a connection test.
// Path-style addressing and the region us-east-1, like the restic options.

const REGION = "us-east-1";
const TEST_TIMEOUT_MS = 3000;
const REQUEST_TIMEOUT_MS = 30 * 1000;
/** How often one request is sent at most, and the wait before the second one. */
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
const DELETE_BATCH = 1000;

export interface S3Object {
  key: string;
  size: number;
}

class S3Error extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string
  ) {
    super(`S3 answered ${status} ${code}`);
  }
}

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as required by Signature Version 4. */
function encode(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/** Signature Version 4. Returns all headers of the request except `host`. */
export function signRequest(options: {
  method: string;
  url: URL;
  body?: string;
  headers?: Record<string, string>;
  accessKey: string;
  secretKey: string;
  now?: Date;
}): Record<string, string> {
  const { method, url, body = "", accessKey, secretKey } = options;
  const time = (options.now ?? new Date()).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = time.slice(0, 8);
  const bodyHash = sha256(body);
  const headers: Record<string, string> = {
    ...options.headers,
    "x-amz-content-sha256": bodyHash,
    "x-amz-date": time
  };
  const signed: Record<string, string> = { ...headers, host: url.host };
  const names = Object.keys(signed).sort();
  const query = [...url.searchParams]
    .map(([k, v]) => `${encode(k)}=${encode(v)}`)
    .sort()
    .join("&");
  const canonical = [
    method,
    url.pathname,
    query,
    ...names.map((name) => `${name}:${signed[name].trim()}`),
    "",
    names.join(";"),
    bodyHash
  ].join("\n");
  const scope = `${day}/${REGION}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", time, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), REGION), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return {
    ...headers,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, ` +
      `SignedHeaders=${names.join(";")}, Signature=${signature}`
  };
}

const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeXml(text: string) {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (all, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return XML_ENTITIES[name] ?? all;
  });
}

function encodeXml(text: string) {
  return text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function tag(xml: string, name: string) {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? decodeXml(match[1]) : "";
}

interface RequestOptions {
  body?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** Timeouts, network errors and errors of the server itself; a refusal stays one. */
function isTransient(error: unknown) {
  return !(error instanceof S3Error) || error.status >= 500;
}

export class S3Client {
  constructor(
    private readonly settings: BackupStorageSettings,
    private readonly timeouts = {
      test: TEST_TIMEOUT_MS,
      request: REQUEST_TIMEOUT_MS,
      retryDelay: RETRY_DELAY_MS
    }
  ) {}

  /** Repeats what may only have been a short disturbance. Every request here is idempotent. */
  private async request(
    method: "GET" | "POST",
    query: Record<string, string>,
    options: RequestOptions = {}
  ) {
    const { signal } = options;
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await this.send(method, query, this.timeouts.request, options);
      } catch (error) {
        if (signal?.aborted || attempt >= MAX_ATTEMPTS || !isTransient(error)) throw error;
      }
      await delay(this.timeouts.retryDelay * attempt, undefined, { signal });
    }
  }

  private async send(
    method: "GET" | "POST",
    query: Record<string, string>,
    timeoutMs: number,
    options: RequestOptions = {}
  ) {
    const { endpoint, bucket, accessKey, secretKey } = this.settings;
    // The query is written with the encoding that is signed: URLSearchParams would
    // send a space as "+", which some servers canonicalize differently.
    const search = Object.entries(query)
      .map(([k, v]) => `${encode(k)}=${encode(v)}`)
      .join("&");
    const url = new URL(`${endpoint}/${encode(bucket)}?${search}`);
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, {
      method,
      body: options.body,
      redirect: "manual",
      headers: signRequest({
        method,
        url,
        body: options.body,
        headers: options.headers,
        accessKey,
        secretKey
      }),
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    });
    const text = await response.text();
    if (response.status !== 200) throw new S3Error(response.status, tag(text, "Code"));
    return text;
  }

  /** All objects whose key starts with the prefix, page by page. */
  async *list(prefix: string, signal?: AbortSignal): AsyncGenerator<S3Object[]> {
    let token = "";
    do {
      const xml = await this.request(
        "GET",
        { "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) },
        { signal }
      );
      yield [...xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)].map(([, item]) => ({
        key: tag(item, "Key"),
        size: Number(tag(item, "Size")) || 0
      }));
      token = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : "";
    } while (token);
  }

  /** True when at least one object starts with the prefix. */
  async exists(prefix: string, signal?: AbortSignal) {
    const query = { "list-type": "2", "max-keys": "1", prefix };
    const xml = await this.request("GET", query, { signal });
    return xml.includes("<Contents>");
  }

  async usedBytes(prefix: string, signal?: AbortSignal) {
    let total = 0;
    for await (const page of this.list(prefix, signal)) {
      for (const object of page) total += object.size;
    }
    return total;
  }

  /** Deletes everything below the prefix; resolves only when nothing is left. */
  async deletePrefix(prefix: string, signal?: AbortSignal) {
    if (!prefix.endsWith("/")) throw new Error("deletePrefix needs a folder");
    const keys: string[] = [];
    for await (const page of this.list(prefix, signal)) keys.push(...page.map((v) => v.key));
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      await this.deleteKeys(keys.slice(i, i + DELETE_BATCH), signal);
    }
    if (await this.exists(prefix, signal)) throw new Error("Objects are left after the deletion");
  }

  private async deleteKeys(keys: string[], signal?: AbortSignal) {
    const objects = keys.map((key) => `<Object><Key>${encodeXml(key)}</Key></Object>`).join("");
    const body = `<Delete><Quiet>true</Quiet>${objects}</Delete>`;
    const xml = await this.request(
      "POST",
      { delete: "" },
      { body, headers: { "content-md5": createHash("md5").update(body).digest("base64") }, signal }
    );
    if (xml.includes("<Error>")) throw new S3Error(200, tag(xml, "Code"));
  }

  /**
   * Lists one key of the bucket. Never rejects and never creates the bucket. Asks only
   * once: callers wait for the answer, and the backup page repeats the test anyway.
   */
  async test(): Promise<BackupStorageTestResult> {
    const { prefix } = this.settings;
    try {
      await this.send(
        "GET",
        { "list-type": "2", "max-keys": "1", prefix: prefix ? `${prefix}/` : "" },
        this.timeouts.test
      );
      return "ok";
    } catch (error) {
      return classifyS3Error(error);
    }
  }
}

function classifyS3Error(error: unknown): Exclude<BackupStorageTestResult, "ok"> {
  if (error instanceof S3Error) {
    if (error.status === 404 || error.code === "NoSuchBucket") return "noBucket";
    if ([200, 400, 401, 403].includes(error.status)) return "denied";
  }
  return "unreachable";
}
