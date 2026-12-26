// @vitest-environment jsdom
// The backup marks at the four places that show an instance.
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  open: vi.fn(async () => ({})),
  deleteDialog: vi.fn(async () => true),
  terminalState: undefined as any,
  users: undefined as any,
  isPhone: false
}));

vi.mock("@/lang/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/config/router", () => ({ router: { push: vi.fn() } }));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }), useRoute: () => ({}) }));
vi.mock("@/services/apis/index", () => ({
  userInfoApi: () => ({ execute: vi.fn(async () => ({})), state: mocks.users })
}));
vi.mock("@/services/apis/instance", async () => {
  const { ref } = await import("vue");
  const api = (execute: unknown = vi.fn()) => ({ execute, isLoading: ref(false) });
  return {
    openInstance: () => api(mocks.open),
    stopInstance: () => api(),
    restartInstance: () => api(),
    killInstance: () => api(),
    updateInstance: () => api(),
    getInstanceInfo: () => ({ ...api(), state: ref(), isReady: ref(true) })
  };
});
vi.mock("@/services/apis/fileManager", () => ({}));
vi.mock("@/components/fc", () => ({}));
vi.mock("@/components/fc/index", () => ({ useDeleteInstanceDialog: mocks.deleteDialog }));
vi.mock("@/components/TerminalCore.vue", () => ({ default: { render: () => null } }));
vi.mock("@/components/TerminalTopTags.vue", () => ({ default: { render: () => null } }));
vi.mock("@/hooks/useAppRouters", () => ({ useAppRouters: () => ({ toPage: vi.fn() }) }));
vi.mock("@/hooks/useScreen", async () => {
  const { ref } = await import("vue");
  return { useScreen: () => ({ isPhone: ref(mocks.isPhone) }) };
});
vi.mock("@/hooks/useCardTools", () => ({
  useLayoutCardTools: () => ({
    getMetaOrRouteValue: (key: string) =>
      ({ instanceId: "inst", daemonId: "node", viewType: "inner" })[key]
  })
}));
vi.mock("@/hooks/useTerminal", async () => {
  const { computed, ref } = await import("vue");
  return {
    useTerminal: () => {
      const state = ref(mocks.terminalState);
      return {
        state,
        isStopped: computed(() => state.value.status === 0),
        isRunning: computed(() => state.value.status === 3),
        isBuys: computed(() => state.value.status === -1),
        isGlobalTerminal: ref(false),
        isDockerMode: ref(false),
        clearTerminal: vi.fn()
      };
    }
  };
});
vi.mock("@/stores/useAppStateStore", async () => {
  const { ref } = await import("vue");
  return { useAppStateStore: () => ({ isAdmin: ref(true), state: { settings: {} } }) };
});
vi.mock("@/stores/useLayoutContainerStore", () => ({
  useLayoutContainerStore: () => ({ containerState: { isDesignMode: false } })
}));

import { message } from "ant-design-vue";
import UserInstanceList from "@/widgets/UserInstanceList.vue";
import InstanceLine from "../InstanceLine.vue";
import Shortcut from "../Shortcut.vue";
import Terminal from "../Terminal.vue";

const STOPPED = 0;
const BUSY = -1;
const RESTORING = { status: BUSY, restoring: true };
const UNFINISHED = { status: STOPPED, restoreUnfinished: true };
const DELETING = { status: BUSY, deleting: true };

const instance = (marks: object) =>
  ({
    instanceUuid: "inst",
    started: 0,
    autoRestarted: 0,
    info: {},
    config: { nickname: "Survival", type: "universal", updateCommand: "update", tag: [] },
    ...marks
  }) as any;
const card = { title: "card", width: 12, height: "400px", meta: {} } as any;

let wrapper: VueWrapper<any>;
const tag = () => wrapper.find('[data-testid="backup-tag"]');
const reasons = () => wrapper.findAll("[data-reason]").map((v) => v.attributes("data-reason"));

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn()
    })
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.isPhone = false;
});
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

describe("terminal page", () => {
  const mountTerminal = async (marks: object) => {
    mocks.terminalState = instance(marks);
    wrapper = mount(Terminal, { props: { card }, attachTo: document.body });
    await flushPromises();
  };

  it("disables start, update, reinstall and kill while a restore runs", async () => {
    await mountTerminal(RESTORING);
    expect(tag().text()).toBe("TXT_CODE_backupState.restoring");
    expect(reasons().sort()).toEqual([
      "TXT_CODE_backupState.killReason",
      "TXT_CODE_backupState.restoringReason",
      "TXT_CODE_backupState.restoringReason",
      "TXT_CODE_backupState.restoringReason"
    ]);
  });

  it("points to the backup page after an unfinished restore", async () => {
    await mountTerminal(UNFINISHED);
    expect(reasons()).toEqual(Array(3).fill("TXT_CODE_backup.restoreUnfinished"));
  });

  it("disables nothing without a mark", async () => {
    await mountTerminal({ status: STOPPED });
    expect(tag().exists()).toBe(false);
    expect(reasons()).toEqual([]);
  });

  it("explains a blocked entry of the phone menu instead of running it", async () => {
    const info = vi.spyOn(message, "info").mockReturnValue(undefined as any);
    mocks.isPhone = true;
    await mountTerminal(UNFINISHED);
    expect(tag().exists()).toBe(true);
    await wrapper.get(".ant-dropdown-trigger").trigger("mouseenter");
    await vi.waitFor(() =>
      expect(document.querySelector(".ant-dropdown-menu-item")).not.toBeNull()
    );
    (document.querySelector(".ant-dropdown-menu-item") as HTMLElement).click();
    await flushPromises();
    expect(info).toHaveBeenCalledWith("TXT_CODE_backup.restoreUnfinished");
    expect(mocks.open).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

describe("instance card", () => {
  const mountCard = (marks: object) => {
    wrapper = mount(Shortcut, {
      props: { card, targetInstanceInfo: instance(marks), targetDaemonId: "node" }
    });
  };

  it("shows the mark and blocks start, update, kill and delete during a restore", () => {
    mountCard(RESTORING);
    expect(tag().exists()).toBe(true);
    expect(reasons()).toHaveLength(4);
  });

  it("an unfinished restore can still be deleted with the instance", () => {
    mountCard(UNFINISHED);
    expect(reasons()).toEqual(Array(2).fill("TXT_CODE_backup.restoreUnfinished"));
  });

  it("shows an instance that is being deleted", () => {
    mountCard(DELETING);
    expect(tag().text()).toBe("TXT_CODE_backupState.deleting");
    expect(new Set(reasons())).toEqual(new Set(["TXT_CODE_backupState.deletingReason"]));
  });
});

describe("node table", () => {
  const mountCell = (key: string, marks: object) => {
    const inst = instance(marks);
    wrapper = mount(InstanceLine, {
      props: {
        column: { key },
        record: { name: "Survival", inst },
        targetInstanceInfo: inst,
        targetDaemonId: "node"
      }
    });
  };

  it("shows the mark next to the status and blocks start", () => {
    mountCell("status", UNFINISHED);
    expect(tag().exists()).toBe(true);
    wrapper.unmount();
    mountCell("actions", UNFINISHED);
    expect(reasons()).toEqual(["TXT_CODE_backup.restoreUnfinished"]);
    wrapper.unmount();
    mountCell("actions", RESTORING);
    expect(reasons()).toEqual(Array(2).fill("TXT_CODE_backupState.restoringReason"));
  });
});

describe("list of the user", () => {
  it("shows the mark and still opens an instance that is being restored", async () => {
    const { ref } = await import("vue");
    const row = (instanceUuid: string, marks: object) => ({
      instanceUuid,
      key: instanceUuid,
      daemonId: "node",
      nickname: instanceUuid,
      ...marks
    });
    mocks.users = ref({ instances: [row("a", RESTORING), row("b", { status: BUSY })] });
    wrapper = mount(UserInstanceList, { props: { card } });
    await flushPromises();
    expect(wrapper.findAll('[data-testid="backup-tag"]')).toHaveLength(1);
    const disabled = wrapper
      .findAll("tbody button")
      .map((v) => v.attributes("disabled") !== undefined);
    expect(disabled).toEqual([false, true]);
  });
});
