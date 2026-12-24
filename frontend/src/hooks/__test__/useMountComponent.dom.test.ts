// @vitest-environment jsdom

import { Empty, Table, theme } from "ant-design-vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, reactive, ref } from "vue";
import { useMountComponent } from "../useMountComponent";

const mocks = vi.hoisted(() => ({ lang: "zh_cn", themeConfig: {} as Record<string, any> }));

vi.mock("@/stores/useAppConfigStore", () => ({
  useAppConfigStore: () => ({
    getCurrentLanguage: () => mocks.lang,
    themeConfig: mocks.themeConfig
  })
}));

const Dialog = defineComponent({
  props: {
    title: { type: String, default: "" },
    destroyComponent: { type: Function, default: undefined },
    emitResult: { type: Function, default: undefined }
  },
  setup(props, { expose }) {
    const count = ref(0);
    const { token } = theme.useToken();
    expose({
      count,
      add: () => count.value++,
      close: () => props.destroyComponent?.(0)
    });
    return () =>
      h("section", { "data-color": token.value.colorPrimary }, [
        h("h1", `${props.title}:${count.value}`),
        h(Table, { columns: [{ title: "A", dataIndex: "a" }], dataSource: [] }),
        h(Empty),
        h("button", { onClick: () => props.emitResult?.("done") })
      ]);
  }
});

const emptyTexts = () =>
  [...document.querySelectorAll(".ant-empty-description")].map((node) => node.textContent);

describe("useMountComponent", () => {
  beforeEach(() => {
    mocks.lang = "zh_cn";
    mocks.themeConfig = reactive({ token: { colorPrimary: "#123456" } });
    // jsdom has no matchMedia; ant's Table (responsive columns) needs it.
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn()
    }));
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it.each([
    ["mount", () => void useMountComponent().mount(Dialog)],
    ["load", () => void useMountComponent().load(Dialog)],
    ["loadApp", () => void useMountComponent().loadApp(Dialog)]
  ])("%s gives the component the zh_CN locale", (_name, open) => {
    open();
    expect(emptyTexts()).toEqual(["暂无数据", "暂无数据"]);
  });

  it("follows the current language instead of always using Chinese", () => {
    mocks.lang = "en_us";
    useMountComponent().load(Dialog);
    expect(emptyTexts()).toEqual(["No data", "No data"]);
  });

  it("gives the component the app theme and follows a later change", async () => {
    useMountComponent().load(Dialog);
    const color = () => document.querySelector("section")?.dataset.color;
    expect(color()).toBe("#123456");
    mocks.themeConfig.token = { colorPrimary: "#654321" };
    await nextTick();
    expect(color()).toBe("#654321");
  });

  it("returns the component's own exposed instance and passes the props", async () => {
    const dialog = useMountComponent({ title: "hello" }).load<any>(Dialog);
    dialog.add();
    await nextTick();
    expect(dialog.count).toBe(1);
    expect(document.querySelector("h1")?.textContent).toBe("hello:1");
  });

  it("resolves mount() with emitResult's value", async () => {
    const result = useMountComponent().mount<string>(Dialog);
    document.querySelector<HTMLButtonElement>("section > button")?.click();
    await expect(result).resolves.toBe("done");
  });

  it("removes the container on destroyComponent and destroyFc", async () => {
    const { component, div } = useMountComponent().loadApp<any>(Dialog);
    expect(div.isConnected).toBe(true);
    await component.close();
    expect(div.isConnected).toBe(false);

    const second = useMountComponent().loadApp(Dialog);
    second.destroyFc();
    expect(second.div.isConnected).toBe(false);
  });
});
