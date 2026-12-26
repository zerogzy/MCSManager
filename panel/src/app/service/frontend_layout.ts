import { randomUUID } from "crypto";
import fs from "fs-extra";
import { GlobalVariable } from "mcsmanager-common";
import path from "path";
import storage from "../common/system_storage";
import { SAVE_DIR_PATH } from "../const";
import { $t as t } from "../i18n";

const LAYOUT_CONFIG_NAME = "layout.json";

function getRandomId() {
  return randomUUID();
}

// Ids of the layout migrations already applied to the saved layout (design.md §8)
const LAYOUT_MIGRATIONS_NAME = "layout_migrations.json";

const INSTANCE_TREND_LIST_CARD = "InstanceTrendList";
const INSTANCE_TREND_PAGE = "/overview/instance_trend";

const INSTANCE_BACKUP_PAGE = "/instances/terminal/backup";

function instanceTrendListCard(): ILayoutCard {
  return {
    id: getRandomId(),
    meta: {},
    type: INSTANCE_TREND_LIST_CARD,
    title: t("TXT_CODE_instanceTrend.listTitle"),
    width: 12,
    description: t("TXT_CODE_instanceTrend.listDescription"),
    height: LayoutCardHeight.AUTO
  };
}

function instanceTrendPage(): IPageLayoutConfig {
  return {
    page: INSTANCE_TREND_PAGE,
    items: [
      {
        id: getRandomId(),
        meta: {},
        type: "InstanceTrend",
        title: t("TXT_CODE_instanceTrend.pageTitle"),
        width: 12,
        height: LayoutCardHeight.AUTO,
        disableDelete: true
      },
      {
        id: getRandomId(),
        meta: {},
        type: "EmptyCard",
        title: "",
        width: 12,
        height: LayoutCardHeight.MINI
      }
    ]
  };
}

function instanceBackupPage(): IPageLayoutConfig {
  return {
    page: INSTANCE_BACKUP_PAGE,
    items: [
      {
        id: getRandomId(),
        meta: {},
        type: "InstanceBackup",
        title: t("TXT_CODE_backup.pageTitle"),
        width: 12,
        height: LayoutCardHeight.AUTO,
        disableDelete: true
      },
      {
        id: getRandomId(),
        meta: {},
        type: "EmptyCard",
        title: "",
        width: 12,
        height: LayoutCardHeight.MINI
      }
    ]
  };
}

/**
 * One-time changes to a saved layout, independent of `versionChange`. Each runs
 * once per installation; a layout saved by an administrator marks all of them
 * applied, so a card the administrator removed never comes back.
 */
const LAYOUT_MIGRATIONS: { id: string; apply: (layout: IPageLayoutConfig[]) => void }[] = [
  {
    id: "overview-instance-trend-card",
    apply: (layout) => {
      const overview = layout.find((p) => p.page === "/overview");
      if (overview && !overview.items.some((card) => card.type === INSTANCE_TREND_LIST_CARD)) {
        overview.items.push(instanceTrendListCard());
      }
    }
  },
  {
    id: "overview-instance-trend-page",
    apply: (layout) => {
      if (!layout.some((p) => p.page === INSTANCE_TREND_PAGE)) layout.push(instanceTrendPage());
    }
  },
  {
    id: "instance-backup-page",
    apply: (layout) => {
      if (!layout.some((p) => p.page === INSTANCE_BACKUP_PAGE)) layout.push(instanceBackupPage());
    }
  }
];

function readAppliedMigrations(): string[] {
  try {
    if (!storage.fileExists(LAYOUT_MIGRATIONS_NAME)) return [];
    const ids = JSON.parse(storage.readFile(LAYOUT_MIGRATIONS_NAME));
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

function markAllMigrationsApplied() {
  const ids = LAYOUT_MIGRATIONS.map((m) => m.id);
  storage.writeFile(LAYOUT_MIGRATIONS_NAME, JSON.stringify(ids, null, 2));
}

export function getFrontendLayoutConfig(): string {
  let layoutConfig: string = "";
  if (storage.fileExists(LAYOUT_CONFIG_NAME)) {
    layoutConfig = storage.readFile(LAYOUT_CONFIG_NAME);
  }
  if (!layoutConfig) {
    return JSON.stringify(getDefaultFrontendLayoutConfig());
  }

  let changed = false;
  let currentLayoutConfig: IPageLayoutConfig[] | null = null;
  const parsed = () => (currentLayoutConfig ??= JSON.parse(layoutConfig) as IPageLayoutConfig[]);

  const applied = readAppliedMigrations();
  for (const migration of LAYOUT_MIGRATIONS) {
    if (applied.includes(migration.id)) continue;
    migration.apply(parsed());
    changed = true;
  }

  if (GlobalVariable.get("versionChange")) {
    const latestLayoutConfig = getDefaultFrontendLayoutConfig();
    for (const page of latestLayoutConfig) {
      if (!parsed().find((item) => item.page === page.page)) {
        parsed().push(page);
      }
    }
    GlobalVariable.set("versionChange", null);
    changed = true;
  }

  if (!changed) return layoutConfig as string;
  setFrontendLayoutConfig(parsed());
  return JSON.stringify(parsed());
}

export function setFrontendLayoutConfig(config: IPageLayoutConfig[]) {
  storage.writeFile(LAYOUT_CONFIG_NAME, JSON.stringify(config, null, 2));
  // The saved layout reflects the administrator's choices from here on.
  markAllMigrationsApplied();
}

export function resetFrontendLayoutConfig() {
  storage.deleteFile(LAYOUT_CONFIG_NAME);
  const filesDir = path.join(process.cwd(), SAVE_DIR_PATH);
  if (fs.existsSync(filesDir)) {
    for (const fileName of fs.readdirSync(filesDir)) {
      fs.remove(path.join(filesDir, fileName), () => {});
    }
  }
}

export enum LayoutCardHeight {
  MINI = "100px",
  SMALL = "200px",
  MEDIUM = "400px",
  BIG = "600px",
  LARGE = "800px",
  AUTO = "unset"
}

function getDefaultFrontendLayoutConfig(): IPageLayoutConfig[] {
  return [
    {
      page: "__settings__",
      items: [],
      theme: {
        pageTitle: "MCSManager Panel",
        logoImage: "",
        backgroundImage: "",
        pBgUrl: "",
        sidebarPosition: "right"
      }
    },
    {
      page: "/overview",
      items: [
        {
          id: getRandomId(),
          type: "StatusBlock",
          title: t("TXT_CODE_e627e546"),
          meta: {
            type: "node"
          },
          width: 3,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.SMALL
        },
        {
          id: getRandomId(),
          type: "StatusBlock",
          title: t("TXT_CODE_88e9361a"),
          meta: {
            type: "instance"
          },
          width: 3,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.SMALL
        },
        {
          id: getRandomId(),
          type: "StatusBlock",
          title: t("TXT_CODE_db64faf6"),
          meta: {
            type: "users"
          },
          width: 3,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.SMALL
        },
        {
          id: getRandomId(),
          type: "StatusBlock",
          title: t("TXT_CODE_66056676"),
          meta: {
            type: "system"
          },
          width: 3,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.SMALL
        },
        {
          id: getRandomId(),
          meta: {},
          type: "DataOverview",
          title: t("TXT_CODE_721157a3"),
          width: 12,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.MEDIUM
        },
        {
          id: getRandomId(),
          meta: {},
          type: "OperationLogCard",
          title: t("TXT_CODE_6a444b79"),
          width: 4,
          description: t("TXT_CODE_9e8c176e"),
          height: LayoutCardHeight.MEDIUM
        },
        {
          id: getRandomId(),
          meta: {},
          type: "NodeOverview",
          title: t("TXT_CODE_bfb50126"),
          width: 8,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.MEDIUM
        },
        {
          id: getRandomId(),
          meta: {},
          type: "RequestChart",
          title: t("TXT_CODE_a4037a98"),
          width: 6,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.SMALL
        },
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceChart",
          title: t("TXT_CODE_d6d9c42c"),
          width: 6,
          description: t("TXT_CODE_55ade942"),
          height: LayoutCardHeight.SMALL
        },
        instanceTrendListCard()
      ]
    },
    instanceTrendPage(),
    {
      page: "/market",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "Market",
          title: t("TXT_CODE_88249aee"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/market/editor",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "MarketEditor",
          title: t("TXT_CODE_54275b9c"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/instances",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceList",
          title: t("TXT_CODE_e21473bc"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/instances/terminal",
      items: [
        {
          id: getRandomId(),
          meta: {
            viewType: "inner"
          },
          type: "Terminal",
          title: t("TXT_CODE_4ccdd3a0"),
          width: 12,
          height: LayoutCardHeight.BIG,
          disableDelete: true
        },

        {
          id: getRandomId(),
          meta: {},
          type: "InstanceBaseInfo",
          title: t("TXT_CODE_eadb4f60"),
          width: 4,
          height: LayoutCardHeight.SMALL
        },
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceManagerBtns",
          title: t("TXT_CODE_efd37c48"),
          width: 8,
          height: LayoutCardHeight.SMALL,
          disableDelete: true
        }
      ]
    },
    {
      page: "/instances/terminal/files",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceFileManager",
          title: t("TXT_CODE_ae533703"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    instanceBackupPage(),
    {
      page: "/instances/terminal/mods",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceModManager",
          title: t("TXT_CODE_MOD_MANAGER"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/instances/terminal/serverConfig",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceServerConfigOverview",
          title: t("TXT_CODE_d07742fe"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/instances/terminal/serverConfig/fileEdit",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "InstanceServerConfigFile",
          title: t("TXT_CODE_1c45f7fe"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/instances/schedule",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "Schedule",
          title: t("TXT_CODE_b7d026f8"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/users",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "UserList",
          title: t("TXT_CODE_97d17cce"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/users/resources",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "UserAccessSettings",
          title: t("TXT_CODE_eb579d63"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/settings",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "Settings",
          title: t("TXT_CODE_3fe97dcc"),
          width: 9,
          height: LayoutCardHeight.LARGE,
          disableDelete: true
        }
      ]
    },
    {
      page: "/audit",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "AuditLog",
          title: t("TXT_CODE_ea1600d2"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/node",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "NodeList",
          title: t("TXT_CODE_20509fa0"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/node/image",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "ImageManager",
          title: t("TXT_CODE_e6c30866"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/node/image/new",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "NewImage",
          title: t("TXT_CODE_3d09f0ac"),
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        },
        {
          id: getRandomId(),
          meta: {},
          type: "EmptyCard",
          title: "",
          width: 12,
          height: LayoutCardHeight.MINI
        }
      ]
    },
    {
      page: "/customer",
      items: [
        {
          id: getRandomId(),
          type: "UserStatusBlock",
          title: t("TXT_CODE_7411336e"),
          meta: {
            type: "instance_all"
          },
          width: 3,
          height: LayoutCardHeight.SMALL,
          disableDelete: true
        },
        {
          id: getRandomId(),
          type: "UserStatusBlock",
          title: t("TXT_CODE_f912fadc"),
          meta: {
            type: "instance_running"
          },
          width: 3,
          height: LayoutCardHeight.SMALL,
          disableDelete: true
        },
        {
          id: getRandomId(),
          type: "UserStatusBlock",
          title: t("TXT_CODE_15f2e564"),
          meta: {
            type: "instance_stop"
          },
          width: 3,
          height: LayoutCardHeight.SMALL,
          disableDelete: true
        },
        {
          id: getRandomId(),
          type: "UserStatusBlock",
          title: t("TXT_CODE_342a04a9"),
          meta: {
            type: "instance_error"
          },
          width: 3,
          height: LayoutCardHeight.SMALL,
          disableDelete: true
        },
        {
          id: getRandomId(),
          type: "UserInstanceList",
          title: t("TXT_CODE_d655beec"),
          meta: {
            type: "instance_error"
          },
          width: 12,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        }
      ]
    },
    {
      page: "/login",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "LoginCard",
          title: t("TXT_CODE_ccb60658"),
          width: 4,
          height: LayoutCardHeight.AUTO,
          disableDelete: true
        }
      ]
    },
    {
      page: "/404",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "Page404",
          title: t("TXT_CODE_6aa286df"),
          width: 6,
          height: LayoutCardHeight.MINI,
          disableDelete: true
        }
      ]
    },
    {
      page: "/_open_page",
      items: [
        {
          id: getRandomId(),
          meta: {},
          type: "DefaultCard",
          title: t("TXT_CODE_463375d2"),
          width: 6,
          height: LayoutCardHeight.SMALL
        }
      ]
    }
  ];
}
