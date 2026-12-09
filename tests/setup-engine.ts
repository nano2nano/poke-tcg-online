/** テストのプロセスごとに、ビルドした WASM を読んでエンジンを使えるようにする。 */

import { readFileSync } from "node:fs";
import { initEngine } from "../src/engine.js";
import { ENGINE_WASM_PATH } from "../tools/engine-identity.js";

initEngine(readFileSync(ENGINE_WASM_PATH));
