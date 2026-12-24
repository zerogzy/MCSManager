import { fileURLToPath, URL } from "node:url";

import vue from "@vitejs/plugin-vue";
import vueJsx from "@vitejs/plugin-vue-jsx";
import { visualizer } from "rollup-plugin-visualizer";
import { AntDesignVueResolver } from "unplugin-vue-components/resolvers";
import Components from "unplugin-vue-components/vite";
import { defineConfig } from "vite";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  build: {
    // "hidden": still write .map files for local debugging of a production
    // build, but leave no sourceMappingURL in the JS. build.sh/build.bat drop
    // the .map files, so the release package ships none.
    sourcemap: "hidden",
    chunkSizeWarningLimit: 1024,
    rolldownOptions: {
      output: {
        // Vendor chunks. A module goes to the matching group with the highest
        // priority; app code and unmatched packages stay where Rolldown puts
        // them (mostly the `mount` chunk). Regexes accept `/` and `\`.
        //
        // Rolldown also pulls each matched module's dependencies into its
        // group (`includeDependenciesRecursively`, default true). Keep that
        // on: it is why `icons` always holds @ant-design/colors next to
        // icons-vue. icons-vue calls `setTwoToneColor(blue.primary)` when it
        // loads; with colors in another chunk the two chunks imported each
        // other and the built app crashed at startup ("reading 'primary'").
        // `npm run test:smoke` checks for chunk import cycles and loads the
        // page. It is also why the priorities matter: without `vue` at 30,
        // the Vue runtime is captured into `ant` as a dependency.
        //
        // After adding a large dependency, run `npm run analyze` and check
        // dist/stats.html for where it went; keep every chunk under
        // chunkSizeWarningLimit rather than raising the limit.
        codeSplitting: {
          groups: [
            { name: "vue", test: /node_modules[\\/](vue|@vue)[\\/]/, priority: 30 },
            {
              name: "icons",
              test: /node_modules[\\/]@ant-design[\\/](icons-vue|icons-svg|colors)[\\/]/,
              priority: 25
            },
            { name: "zrender", test: /node_modules[\\/]zrender[\\/]/, priority: 25 },
            // ant-design-vue's internal rc-style components (vc-picker, vc-table, ...)
            { name: "ant-vc", test: /node_modules[\\/]ant-design-vue[\\/]es[\\/]vc-/, priority: 22 },
            {
              name: "ant",
              test: /node_modules[\\/](ant-design-vue|@ant-design|lodash-es|dayjs|@ctrl|@emotion|stylis|async-validator|dom-align|vue-types|resize-observer-polyfill|compute-scroll-into-view|scroll-into-view-if-needed|throttle-debounce|@babel[\\/]runtime|@simonwep|shallow-equal|array-tree-filter|warning|dom-scroll-into-view)[\\/]/,
              priority: 20
            },
            { name: "echart", test: /node_modules[\\/]echarts[\\/]/, priority: 20 },
            { name: "lodash", test: /node_modules[\\/]lodash[\\/]/, priority: 20 },
            {
              name: "vue-eco",
              test: /node_modules[\\/](vue-router|vue-i18n|@intlify|@vueuse|pinia|vue-demi)[\\/]/,
              priority: 20
            },
            { name: "xterm", test: /node_modules[\\/]@xterm[\\/]/, priority: 20 },
            {
              name: "codemirror",
              test: /node_modules[\\/](@codemirror|@lezer|codemirror|@uiw|style-mod|w3c-keyname|crelt)[\\/]/,
              priority: 20
            },
            {
              name: "htmlparser2",
              test: /node_modules[\\/](htmlparser2|domhandler|domutils|dom-serializer|entities|domelementtype)[\\/]/,
              priority: 20
            }
          ]
        }
      }
    }
  },
  server: {
    host: true,
    allowedHosts: true,
    proxy: {
      "/api": {
        target: "http://localhost:23333",
        changeOrigin: true,
        ws: true
      },
      "/upload_files": {
        target: "http://localhost:23333",
        changeOrigin: true
      },
      "/socket.io": {
        target: "ws://localhost:23333",
        ws: true
      },
      "/upload-new": {
        target: "http://localhost:23333",
        changeOrigin: true
      },
      "/upload-piece": {
        target: "http://localhost:23333",
        changeOrigin: true
      },
      "/download": {
        target: "http://localhost:23333",
        changeOrigin: true
      }
    }
  },

  plugins: [
    vue(),
    vueJsx(),
    Components({
      resolvers: [
        AntDesignVueResolver({
          importStyle: false // css in js
        })
      ]
    }),
    // Bundle report (dist/stats.html, ~2.5 MB): only for `npm run analyze`,
    // so normal builds and the release package do not carry it.
    mode === "analyze" && visualizer({ emitFile: true, filename: "stats.html" })
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@languages": fileURLToPath(new URL("../languages", import.meta.url))
    }
  },
  base: "./"
}));
