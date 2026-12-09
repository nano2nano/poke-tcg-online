/** テストのプロセスごとに、ビルドした WASM（`npm run engine:build`）を読んでエンジンを使えるようにする。 */

import { readFileSync } from "node:fs";
import { initEngine } from "../src/rust-engine.js";

initEngine(readFileSync(new URL("../wasm/pkg/ptcg_wasm_bg.wasm", import.meta.url)));
