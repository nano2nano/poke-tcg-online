import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cardIds, engineCommit } from "./tools/engine-identity.js";

export default defineConfig({
  // テスト（`vitest.config.ts`）も同じ値を埋める。
  define: {
    __ENGINE_COMMIT__: JSON.stringify(engineCommit()),
    __CARD_IDS__: JSON.stringify(cardIds()),
  },
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    // 画面の骨組みをビルドで `index.html` に書き出し、ページは Worker を通さず静的アセットで返す。
    tanstackStart({
      srcDirectory: "web",
      spa: { enabled: true, prerender: { outputPath: "/index.html" } },
    }),
    viteReact(),
  ],
});
