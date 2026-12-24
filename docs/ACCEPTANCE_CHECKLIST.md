# 五子棋（Gomoku）獨立驗收清單

- **專案倉庫**：`benson5816/Gomoku`（`https://github.com/benson5816/Gomoku`）
- **正式網址**：`https://benson5816.github.io/Gomoku/`
- **狀態圖例**：`[ ]` 未驗收 ｜ `[x]` 通過 ｜ `[!]` 失敗
- **驗收總原則**：**任一 P0 失敗皆須修正重測直到全數通過。**

## 重要技術與驗證說明

1. **B6 同線雙四窮舉證明說明**：經 1D 窮舉驗證，連珠規則下可於單一軸線同時形成兩個獨立衝四／活四點（`fours >= 2`）的標準同線雙四家族共有三類四型：**`B_BBB_B`**（長 7，含 `B_XBB_B`／`B_BXB_B`／`B_BBX_B`）、**`BB_BB_BB`**（長 8，含 `BB_XB_BB`／`BB_BX_BB`）與 **`BBB_B_BBB`**（長 9，含 `BBB_X_BBB`）。原始需求文字中出現的 7 格字面寫法 **`BB_B_BB`** 在 7 格內僅有 5 顆黑子，填補任一空格最多僅連成 4 子（0 個成五點），並非雙四，係 8 格 **`BB_BB_BB`** 之簡寫筆誤。單元測試須同時驗證 `B_BBB_B`、`BB_BB_BB`、`BBB_B_BBB` 判為 `double-four`，並驗證字面 `BB_B_BB` 與單一活四 `_BBBB_` 皆屬合法。
2. **B8 遞迴排除假活三說明**：採用國際連珠聯盟（RIF）標準遞迴定義——判斷候選落點是否構成「真活三」，須至少存在一個空位關鍵點 `p` 可使該線形成有效活四，且遞迴判定 **`!checkForbidden(p)`** 為真（遞迴前須將 `p` 還原為空位，並以 `try/finally` 完整復原棋盤狀態與深度上限保護 `MAX_FORBIDDEN_DEPTH = 16` 防止無窮遞迴）。
3. **E2E 與視窗截圖執行環境**：採用預裝 **Python Playwright `1.65.2`**（搭配 `/opt/ms-playwright` 內建 Chromium 與 `Noto Sans CJK TC` 字型，**不**在 `package.json` 安裝 `@playwright/test`），以 `has_touch=True` 實際針對手機 **`390×844`** 與平板 **`768×1024`** 兩種視窗進行互動實測與截圖審查。
4. **E3 觸控門檻對應**：程式實作門檻為長按 `>130ms` 或拖曳 `>6px`；驗收腳本以長按 `>150ms` 或拖曳 `>8px` 測試，明確涵蓋設計門檻。

---

## A. 建置與架構（5 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | P0 | TypeScript 全專案型別檢查 | CLI：`npx tsc --noEmit` | Exit code `0`；根目錄 `tsconfig.json` 直接包含 `src`、`tests/unit`、`vite.config.ts`（無空 `"files": []`） | [ ] | |
| A2 | P0 | 單元測試全數通過 | CLI：`npm test`（`vitest run`） | 所有測試套件全數通過，`0` failed、`0` skipped | [ ] | |
| A3 | P0 | 雙路徑正式建置與資源前綴 | CLI：`npm run build` 與 `VITE_BASE=/Gomoku/ npm run build`，並檢查 `dist/index.html` | 兩次建置皆 exit `0`；後者 `dist/index.html` 內所有 `<script>`／`<link>` 資源路徑皆以 `/Gomoku/` 開頭（或為內嵌 `data:` URI） | [ ] | |
| A4 | P0 | 核心引擎純淨隔離 | 靜態掃描（`grep`）＋ `tests/unit/enginePurity.test.ts` | `src/engine/` 零引用 `react`／`React`／`window`／`document`／`localStorage`（僅 `aiWorker.ts` 允許使用 `self`） | [ ] | |
| A5 | P0 | 抽象 `PlayerPort` 對局介面 | 程式碼審查（`src/game/playerPort.ts`）＋ `tests/unit/gameController.test.ts` | 存在抽象 `PlayerPort` 介面解耦 `HumanLocalPort`、`AiWorkerPort` 與未來雙人／連線對戰擴充，並通過模擬 Port 測試 | [ ] | |

## B. 核心規則與精準連珠禁手（9 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| B1 | P0 | 四向連五、邊界角落與 `winLine` | 單元測試：`tests/unit/rules.test.ts` | `11×11` 與 `15×15` 橫／直／斜（↘／↙）四向及邊界角落 `(0,0)` 正確判勝，並回傳準確的 5 子 `winLine` | [ ] | |
| B2 | P0 | 滿盤和局判定 | 單元測試：`tests/unit/rules.test.ts` | 滿盤無五連正確判定 `draw`（`11×11` 共 `121` 手、`15×15` 共 `225` 手）；最後一手若成五仍優先判勝 | [ ] | |
| B3 | P0 | 無禁手模式規則 | 單元測試：`tests/unit/rules.test.ts` | 無禁手模式下黑、白雙方皆連 `>=5` 子即合法獲勝 | [ ] | |
| B4 | P0 | 專業禁手「五連優先於禁手」 | 單元測試：`tests/unit/renju.test.ts` | 黑棋落點同時形成恰好 5 連與三三／四四／他向長連時，仍判定為合法五連勝 | [ ] | |
| B5 | P0 | 長連禁手與白棋長連豁免 | 單元測試：`tests/unit/renju.test.ts` | 專業禁手下黑棋 6／7 連判 `overline` 禁手；白棋 6 子以上合法獲勝 | [ ] | |
| B6 | P0 | 跨線與同線雙四（含單活四合法） | 單元測試：`tests/unit/renju.test.ts` | 跨線四四與同線雙四家族 `B_BBB_B`、`BB_BB_BB`、`BBB_B_BBB` 皆判 `double-four`；單一活四 `_BBBB_` 及字面 7 格 `BB_B_BB` 合法（詳見上方 B6 說明） | [ ] | |
| B7 | P0 | 雙活三禁手（含跳活三） | 單元測試：`tests/unit/renju.test.ts` | 連活三（`_BBB_`）與跳活三（`_B_BB_`）交叉形成雙活三時判 `double-three` | [ ] | |
| B8 | P0 | 遞迴排除「假活三」 | 單元測試：`tests/unit/renju.test.ts` | 關鍵成活四點本身為禁手（`checkForbidden(p)` 為真）時，依 RIF 遞迴規則 `!checkForbidden(p)` 不計為真活三 → 判定合法（詳見上方 B8 說明） | [ ] | |
| B9 | P0 | 白棋完全豁免所有禁手 | 單元測試：`tests/unit/renju.test.ts` | 專業禁手下白棋對長連、四四、三三皆完全豁免，回傳 `{ forbidden: false }` | [ ] | |

## C. 四級 AI、Web Worker 與提示（6 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | P0 | 難度與棋盤大小固定對應 | 單元測試：`tests/unit/ai.test.ts` ＋ E2E 選單驗證 | 入門／輕鬆固定為 `11×11`，進階／高手固定為 `15×15` | [ ] | |
| C2 | P0 | 立即成五與必擋衝四／活四 | 單元測試：`tests/unit/ai.test.ts` | 四級遇立即成五 100% 落子致勝；輕鬆／進階／高手必擋對手活四／衝四（入門約 80% 擋衝四） | [ ] | |
| C3 | P0 | 多步 VCF 殺棋、防活三與入門變化 | 單元測試：`tests/unit/ai.test.ts` | 進階／高手可解多步 VCF 殺棋題並防範對手活三；入門在非必勝／非必擋局面具備隨機變化 | [ ] | |
| C4 | P0 | 專業禁手下 AI 與提示嚴格避禁 | 單元測試：`tests/unit/ai.test.ts` ＋ `tests/unit/gameController.test.ts` | 專業禁手下 AI 執黑與「提示」絕不回傳禁手點；若無任何合法點則安全回傳 `noLegalMoves: true` 結束不卡死 | [ ] | |
| C5 | P0 | Web Worker、降級保護與取消防過期 | 單元測試：`tests/unit/gameController.test.ts` ＋ E2E | 透過 ES Web Worker 執行並具非 Worker 降級保護；思考中執行悔棋／重來／回主選單皆不產生過期誤落子 | [ ] | |
| C6 | P1 | AI 回應時間與思考狀態提示 | 單元測試計時 ＋ E2E 實測 | 回應時間約落在 `300ms–3s`，畫面不卡頓，並清楚顯示「電腦思考中…」狀態 | [ ] | |

## D. 手機 `390×844` 與平板 `768×1024` 版面（4 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | P0 | 零水平捲動與無截斷重疊 | Python Playwright（`390×844`、`768×1024`）DOM 檢測＋截圖 | 主選單與對局頁皆符合 `scrollWidth <= innerWidth`，無元素遭裁切或重疊 | [ ] | |
| D2 | P0 | 對局頁 `100dvh` 單頁滿版 | Python Playwright（`390×844`、`768×1024`）DOM 框界檢測＋截圖 | 頂部列、狀態列、方形棋盤與底部操作列同屏完整可見（`top >= 0 && bottom <= innerHeight`） | [ ] | |
| D3 | P0 | 觸控按鈕尺寸、字體與全繁體中文 | Python Playwright 按鈕高度掃描＋文字靜態檢查 | 主要按鈕高度皆 `>=44px`、字體清晰、無無文字純圖示按鈕、全介面為繁體中文（零簡體字／不含未完成或示意文字） | [ ] | |
| D4 | P1 | 視覺質感與高對比審查 | 檢視 `390×844`／`768×1024` 實機截圖 | 原木（榧木）紋理棋盤、3D 光澤立體黑白棋子與高辨識度「最後一手」標記皆對比鮮明、美觀耐看 | [ ] | |

## E. 直覺觸控與放大鏡準星（5 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| E1 | P0 | Canvas 防誤觸 CSS 屬性 | Python Playwright `getComputedStyle`（`board-canvas`） | `touch-action` 為 `none`，`user-select` 為 `none` | [ ] | |
| E2 | P0 | 輕點直接落子 | Python Playwright 觸控／指標事件測試 | 短按（`<=130ms` 且位移 `<=6px`）放開後立即於空位交叉點落子 | [ ] | |
| E3 | P0 | 長按／拖曳浮現放大鏡準星 | Python Playwright touch `pointerdown`／`pointermove` | 長按 `>150ms` 或拖曳 `>8px`（程式門檻 `>130ms`／`>6px`）顯示約 `2.1×` 圓形放大鏡（`touch-loupe`）並平滑跟隨手指 | [ ] | |
| E4 | P0 | 準星放開落子與邊界／占格取消 | Python Playwright touch `pointerup` | 有效空位放開精準落子；滑出棋盤邊界或停在已有棋子上放開則靜默取消、不落子 | [ ] | |
| E5 | P1 | 頂端列放大鏡自動避讓翻轉 | Python Playwright touch 長按第 `0–1` 列＋截圖 | `touch-loupe` 自動翻轉顯示於手指下方（`data-placement="below"`），且完整位於視窗內不裁切 | [ ] | |

## F. 完整對局流程與邊界（8 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| F1 | P0 | 執黑先手完整對局與最後一手 | Python Playwright E2E | 可正常執黑先手完成對局，「最後一手」高對比標記隨每手即時更新 | [ ] | |
| F2 | P0 | 執白後手開局與悔棋停用邊界 | Python Playwright E2E ＋ `tests/unit/gameController.test.ts` | 執白時電腦先落天元；玩家尚未落下第一顆白子前，「悔棋」按鈕維持停用（disabled） | [ ] | |
| F3 | P0 | 無限次悔棋行為 | Python Playwright E2E ＋ `tests/unit/gameController.test.ts` | 玩家回合一次退 2 手（雙方各一手）；電腦思考中悔棋則取消運算並退 1 手回到玩家回合 | [ ] | |
| F4 | P0 | AI 提示高亮與自動清除 | Python Playwright E2E ＋ `tests/unit/gameController.test.ts` | 點擊「提示」於棋盤高亮建議點；落子、悔棋、重來或回主選單後自動清除提示 | [ ] | |
| F5 | P0 | 手數顯示開關 | Python Playwright E2E | 切換「顯示手數／隱藏手數」可正確顯示或隱藏棋子手數，且不與最後一手標記互相遮擋衝突 | [ ] | |
| F6 | P0 | 專業禁手互動與提示 UX | Python Playwright E2E ＋ 截圖 | 專業禁手不預先標示禁手點；誤點禁手點時阻止落子、不判負、顯示繁體中文具體原因（`禁手：三三／四四／長連`），並可繼續改下他處 | [ ] | |
| F7 | P0 | 重來防誤觸確認對話框 | Python Playwright E2E ＋ `tests/unit/gameController.test.ts` | 盤面滿 2 手以上點擊「重來」彈出確認對話框（`restart-modal`）；少於 2 手直接重來不彈窗 | [ ] | |
| F8 | P0 | 勝負結果面板與悔一步防重複計分 | Python Playwright E2E ＋ `tests/unit/gameController.test.ts` | 勝負時顯示五子發光連線；結果面板支援「檢視棋盤／再來一局／悔一步再試／回主選單」；悔一步再試後再次結束（含重整頁面後）絕不重複累加戰績 | [ ] | |

## G. 自動續局、戰績與音效（3 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| G1 | P0 | 自動存檔與「繼續上次對局」 | Python Playwright E2E ＋ `tests/unit/storage.test.ts` | 下滿 `>=4` 手重整頁面後，主選單最上方顯示顯眼「繼續上次對局」卡片（含難度、棋盤大小與手數），點擊後精確還原棋盤、手數與回合 | [ ] | |
| G2 | P0 | 戰績累加、完局清除續局與清除確認 | Python Playwright E2E ＋ `tests/unit/storage.test.ts` | 完成對局並重整後不再顯示續局卡片，對應難度勝／負／和 `+1`；點擊「清除戰績」經確認後紀錄歸零 | [ ] | |
| G3 | P1 | 靜音持久化與零 Console／音效／404 錯誤 | Python Playwright E2E ＋ `tests/unit/sound.test.ts` | 靜音開關設定重整後仍保留；整輪測試瀏覽器 Console `0` exception、`0` Web Audio 錯誤、`0` HTTP 404 | [ ] | |

## H. GitHub Pages 線上發布（2 項）

| 編號 | 優先級 | 驗收項目 | 驗證方式 | 通過標準 | 狀態 | 證據 |
| --- | --- | --- | --- | --- | --- | --- |
| H1 | P0 | 倉庫公開狀態與 CI 部署成功 | CLI：`gh repo view benson5816/Gomoku` ＋ `gh run list` | `benson5816/Gomoku` 為 `PUBLIC`，且最新 `.github/workflows/deploy.yml` 執行結果為 `success`（若因權限遇 HTTP 403，須推送程式碼與 workflow 並附完整手動設定指引） | [ ] | |
| H2 | P0 | 正式網址實機瀏覽器對弈驗收 | HTTP 狀態檢查 ＋ Python Playwright 連線 `https://benson5816.github.io/Gomoku/` | 回應 HTTP `200`、零靜態資源或 Worker 404、實測完成至少 2 回合人機對弈，且 Console 無任何錯誤 | [ ] | |

---

## 驗收摘要

- **總項目數**：`42` 項（`P0`：`38` 項 ｜ `P1`：`4` 項）
- **通過／失敗／未驗收**：`0 / 0 / 42`（待獨立驗收角色執行後更新）
- **驗收結論**：待驗收
