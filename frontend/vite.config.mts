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
        manualChunks(path) {
          // Keep ALL of ant-design-vue (incl. its nested @ant-design/icons-vue)
          // in ONE chunk. Splitting "ant-design-vue/es" into its own chunk made
          // Rollup 4 emit two chunks that import each other: icons-vue runs
          // `setTwoToneColor(blue.primary)` at load time while @ant-design/colors
          // sat in the other, not yet evaluated chunk, so the built app crashed
          // on startup ("reading 'primary'"). `npm run test:smoke` guards this.
          if (path.includes("node_modules/ant-design-vue")) {
            return "ant";
          }
          if (path.includes("node_modules/zrender")) {
            return "zrender";
          }
          if (path.includes("node_modules/echarts")) {
            return "echart";
          }
          if (path.includes("node_modules/lodash")) {
            return "lodash";
          }
          if (path.includes("node_modules/vue") || path.includes("node_modules/@vue")) {
            return "vue";
          }
          if (path.includes("node_modules/@xterm")) {
            return "xterm";
          }
          if (path.includes("node_modules/@codemirror")) {
            return "codemirror";
          }
          if (path.includes("node_modules/monaco")) {
            return "monaco";
          }
          if (path.includes("node_modules/htmlparser2")) {
            return "htmlparser2";
          }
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
