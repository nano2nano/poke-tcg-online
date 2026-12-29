import { defineConfig } from "vitest/config";
import { cardIds, engineCommit } from "./tools/engine-identity.js";

export default defineConfig({
  // Worker のビルドが埋める値と同じものを埋める（`vite.config.ts`）。
  define: {
    __ENGINE_COMMIT__: JSON.stringify(engineCommit()),
    __CARD_IDS__: JSON.stringify(cardIds()),
  },
  test: {
    include: ["tests/**/*.test.ts", "web/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    setupFiles: ["tests/setup-engine.ts"],
  },
});
