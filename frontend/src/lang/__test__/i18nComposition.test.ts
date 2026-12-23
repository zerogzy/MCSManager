// @vitest-environment jsdom
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { useI18n } from "vue-i18n";

vi.mock("@/services/apis", () => ({
  updateSettings: () => ({ execute: async () => ({}) })
}));
vi.mock("@/stores/useAppStateStore", () => ({
  useAppStateStore: () => ({ state: { isInstall: false } })
}));

// ModManager / LocalModTable / SearchModTable call useI18n() while the app's i18n
// instance runs in legacy mode. vue-i18n 9 needed allowComposition: true for that;
// 11 removed the option and allows it by default. Mounted with the app's options.
describe("useI18n inside the app's legacy-mode i18n instance", () => {
  it("translates and switches locale together with i18n.global", async () => {
    const { createAppI18n } = await import("../i18n");
    const i18n = createAppI18n("zh_cn", {
      en_us: { greet: "Hello {name}" },
      zh_cn: { greet: "你好 {name}" }
    });
    const Probe = defineComponent({
      setup() {
        const { t } = useI18n();
        return () => h("span", t("greet", { name: "MCS" }));
      }
    });

    const wrapper = mount(Probe, { global: { plugins: [i18n] } });
    expect(wrapper.text()).toBe("你好 MCS");

    (i18n.global as any).locale = "en_us"; // what setLanguage() does
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toBe("Hello MCS");
  });
});
