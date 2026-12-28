import http from "http";
import type { BackupStorageSettings } from "mcsmanager-common";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { S3Client, signRequest } from "../s3_client";

const KEYS = {
  accessKey: "AKIAIOSFODNN7EXAMPLE",
  secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
};

it("signs the documented ListObjects example of AWS", () => {
  const headers = signRequest({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"),
    ...KEYS,
    now: new Date("2013-05-24T00:00:00Z")
  });
  expect(headers["x-amz-date"]).toBe("20130524T000000Z");
  expect(headers.authorization).toBe(
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
      "SignedHeaders=host;x-amz-content-sha256;x-amz-date, " +
      "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"
  );
});

describe("against a local server", () => {
  const PAGE = 1000;
  let objects: Map<string, number>;
  let requests: { method: string; url: URL; body: string; headers: http.IncomingHttpHeaders }[];
  /** Answers instead of the storage, unless it returns "pass". */
  let answer: ((res: http.ServerResponse) => unknown) | undefined;
  let ignoreDeletes = false;
  let server: http.Server;
  let client: S3Client;
  let settings: BackupStorageSettings;

  const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const error = (status: number, code: string) => (res: http.ServerResponse) =>
    res.writeHead(status).end(`<Error><Code>${code}</Code></Error>`);

  beforeEach(async () => {
    objects = new Map();
    requests = [];
    answer = undefined;
    ignoreDeletes = false;
    server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const url = new URL(req.url!, "http://localhost");
      requests.push({ method: req.method!, url, body, headers: req.headers });
      if (answer && answer(res) !== "pass") return;
      if (req.method === "POST") {
        for (const [, key] of body.matchAll(/<Key>(.*?)<\/Key>/g)) {
          const name = key.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
          if (!ignoreDeletes) objects.delete(name);
        }
        return res.end("<DeleteResult></DeleteResult>");
      }
      const prefix = url.searchParams.get("prefix") ?? "";
      const max = Math.min(Number(url.searchParams.get("max-keys") ?? PAGE), PAGE);
      const start = Number(url.searchParams.get("continuation-token") ?? 0);
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      const page = keys.slice(start, start + max);
      const more = keys.length > start + max;
      res.end(
        `<ListBucketResult><IsTruncated>${more}</IsTruncated>` +
          (more ? `<NextContinuationToken>${start + max}</NextContinuationToken>` : "") +
          page
            .map(
              (key) =>
                `<Contents><Key>${escape(key)}</Key><Size>${objects.get(key)}</Size></Contents>`
            )
            .join("") +
          "</ListBucketResult>"
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    settings = {
      endpoint: `http://127.0.0.1:${(server.address() as any).port}`,
      bucket: "mcsm",
      prefix: "dir",
      ...KEYS
    };
    client = new S3Client(settings, { test: 300, request: 1000, retryDelay: 10 });
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("adds up the size over all pages", async () => {
    for (let i = 0; i < 2500; i++) objects.set(`dir/a/${i}`, 10);
    objects.set("dir/b/1", 999);
    expect(await client.usedBytes("dir/a/")).toBe(25000);
    expect(requests).toHaveLength(3);
    expect(requests[0].url.pathname).toBe("/mcsm");
    expect(requests[0].headers.authorization).toContain("AWS4-HMAC-SHA256 Credential=");
  });

  it("deletes a folder in batches of 1000 and keeps the neighbours", async () => {
    for (let i = 0; i < 2100; i++) objects.set(`dir/a/${i}`, 1);
    objects.set("dir/a/x&<'y", 1);
    objects.set("dir/ab/keep", 1);
    await client.deletePrefix("dir/a/");
    expect([...objects.keys()]).toEqual(["dir/ab/keep"]);
    const posts = requests.filter((v) => v.method === "POST");
    expect(posts.map((v) => v.body.split("<Object>").length - 1)).toEqual([1000, 1000, 101]);
    expect(posts[0].headers["content-md5"]).toBeTruthy();
  });

  it("rejects when objects are left after the deletion", async () => {
    objects.set("dir/a/1", 1);
    ignoreDeletes = true;
    await expect(client.deletePrefix("dir/a/")).rejects.toThrow("left");
  });

  /** Answers the first requests badly and the later ones as usual. */
  const failFirst = (count: number, failure: (res: http.ServerResponse) => void) => {
    let left = count;
    answer = (res) => {
      if (--left === 0) answer = undefined;
      failure(res);
    };
  };

  it.each([
    ["503", error(503, "SlowDown")],
    ["a lost connection", (res: http.ServerResponse) => void res.destroy()],
    ["no answer in time", () => {}]
  ])("repeats a request after %s", async (_, failure) => {
    objects.set("dir/a/1", 7);
    failFirst(2, failure);
    expect(await client.usedBytes("dir/a/")).toBe(7);
    expect(requests).toHaveLength(3);
  });

  it("repeats a deletion", async () => {
    objects.set("dir/a/1", 1);
    const posts = () => requests.filter((v) => v.method === "POST").length;
    answer = (res) => {
      if (requests.at(-1)!.method === "GET" || posts() > 1) return "pass";
      return error(503, "SlowDown")(res);
    };
    await client.deletePrefix("dir/a/");
    expect(objects.size).toBe(0);
    expect(posts()).toBe(2);
  });

  it("gives up after three attempts", async () => {
    answer = error(500, "InternalError");
    await expect(client.exists("dir/a/")).rejects.toThrow("500 InternalError");
    expect(requests).toHaveLength(3);
  });

  it.each([
    [403, "AccessDenied"],
    [404, "NoSuchBucket"]
  ])("does not repeat a request that was answered with %i", async (status, code) => {
    answer = error(status, code);
    await expect(client.usedBytes("dir/a/")).rejects.toThrow(code);
    expect(requests).toHaveLength(1);
  });

  it("does not repeat a cancelled request", async () => {
    const abort = new AbortController();
    answer = () => abort.abort();
    await expect(client.deletePrefix("dir/a/", abort.signal)).rejects.toThrow("aborted");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(requests).toHaveLength(1);
  });

  it("does not wait for the next attempt when it is cancelled meanwhile", async () => {
    const abort = new AbortController();
    const slow = new S3Client(settings, { test: 300, request: 1000, retryDelay: 60_000 });
    answer = error(503, "SlowDown");
    const done = expect(slow.usedBytes("dir/a/", abort.signal)).rejects.toThrow("aborted");
    setTimeout(() => abort.abort(), 200);
    await done;
    expect(requests).toHaveLength(1);
  });

  it("refuses to delete a prefix that is not a folder", async () => {
    await expect(client.deletePrefix("dir/a")).rejects.toThrow();
    await expect(client.deletePrefix("")).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it("reports a working connection", async () => {
    expect(await client.test()).toBe("ok");
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("GET");
  });

  it.each([
    [403, "SignatureDoesNotMatch", "denied"],
    [403, "InvalidAccessKeyId", "denied"],
    [404, "NoSuchBucket", "noBucket"],
    [503, "SlowDown", "unreachable"],
    [301, "PermanentRedirect", "unreachable"]
  ])("maps %i %s to %s", async (status, code, expected) => {
    answer = error(status, code);
    expect(await client.test()).toBe(expected);
    expect(requests).toHaveLength(1);
  });

  it("gives up when the server does not answer in time", async () => {
    answer = () => {};
    const start = Date.now();
    expect(await client.test()).toBe("unreachable");
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("reports an address nobody listens on", async () => {
    const other = new S3Client({
      endpoint: "http://127.0.0.1:1",
      bucket: "b",
      prefix: "",
      ...KEYS
    });
    expect(await other.test()).toBe("unreachable");
  });
});
