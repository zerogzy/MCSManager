import { describe, expect, it } from "vitest";
import { withPublicSettings } from "../terminal_bridge";

describe("instance status of an older daemon", () => {
  const arg = {
    data: {
      status: 3,
      config: { nickname: "a", docker: { image: "i", memory: 512, extraVolumes: ["/a|/b"] } }
    }
  };

  it("is forwarded with the public Docker settings only", () => {
    expect(withPublicSettings("stream/detail", arg)).toEqual({
      data: { status: 3, config: { nickname: "a", docker: { image: "i", memory: 512 } } }
    });
    expect(arg.data.config.docker.extraVolumes).toEqual(["/a|/b"]);
  });

  it("leaves every other event as it is", () => {
    expect(withPublicSettings("instance/stdout", arg)).toBe(arg);
    const failed = { status: 500, data: "error" };
    expect(withPublicSettings("stream/detail", failed)).toBe(failed);
  });
});
