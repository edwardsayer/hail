# vendor — 原型用原生 ESM 前端套件（Pin 版本）

此目錄的檔案是從上游套件原樣複製的**未修改** ESM 版本，供原型 `index.html` 的 import map 直接載入；無 bundler、無 npm 安裝、無網路請求。

| 檔案 | 套件 | 版本 | 授權 | 來源 |
|---|---|---|---|---|
| `preact.module.js` | [preact](https://github.com/preactjs/preact) | 10.25.4 | MIT | `https://unpkg.com/preact@10.25.4/dist/preact.module.js` |
| `preact-hooks.module.js` | preact/hooks | 10.25.4 | MIT | `https://unpkg.com/preact@10.25.4/hooks/dist/hooks.module.js` |
| `htm.module.js` | [htm](https://github.com/developit/htm) | 3.1.1 | Apache-2.0 | `https://unpkg.com/htm@3.1.1/dist/htm.module.js` |

註：`preact-hooks.module.js` 內的 `import … from "preact"` 由 `index.html` 的 import map 解析到 `preact.module.js`。檔尾的 `//# sourceMappingURL=…` 註解維持上游原樣（僅在 devtools 開啟時可能出現 404，不影響執行）。
