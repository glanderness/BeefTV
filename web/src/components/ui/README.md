# Celadon UI 组件层

`web/src/components/ui/` 下的自研组件层。本文是组件目录内的公开速查与维护约定。

## 分层

| 层                   | 目录                       | 内容                                                                                                      |
| -------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------- |
| base                 | `ui/base/`                 | 原语 + 基础件：`badges/`、`buttons/`、`checkbox/`、`dropdown/`、`input/`、`kbd/`、`popconfirm/`、`popover/`、`segmented-control/`、`select/`、`switch/`、`tooltip/` |
| product              | `ui/product/`              | 跨页面模式件：`app-drawer/`、`app-modal/`、`callout/`、`empty-state/`、`feedback/` 及表单/占位辅助件 |
| aceternity（存量特效） | `ui/aceternity/` 及根级特效件 | 存量动效与视觉装饰件（`fx/` 与 `application/` 命名空间尚在规划中，未建目录前不要按规划路径导入）           |

> 动效编排常量统一定义在 `src/lib/motion.ts`（`CELADON_EASE` / `CELADON_DURATION` / `CELADON_SPRING` / `isCeladonMotionReduced`），与 `theme-tokens.css` 同步并遵守 `prefers-reduced-motion` 与 `.no-motion`。
> 视觉数值以仓库内的主题变量和组件 token 为权威源，组件不得依赖仓库外的私有样式包。

## 经典主题的颜色

深浅色各保留五个基础值。页面用 `--ui-page`，侧栏、卡片和对话框用 `--ui-panel`，控件与下拉菜单用 `--ui-control`，辅助文字用 `--ui-muted`，标题和主要操作用 `--ui-ink`。正文、分隔线、悬停、选中、按下和焦点色由色板计算。优先复用组件已有的语义变量。

- 主操作背景和文字配对使用 `--ui-ink` 与 `--ui-inverse`。浅色和深色都检查可读性，包括弹窗、悬浮菜单和键盘焦点。
- 错误、警告、成功等状态、品牌标识、素材本色和轨道类型可以保留有意义的颜色。透明棋盘格、视频和字幕样例等显示环境单独校验。画布独立主题使用 `theme.mode`，不要通过比较色值判断主题。
- 色板源文件是 `src/lib/workspace-palette.ts`。在 `web/` 下运行 `bun scripts/workspace-palette.ts` 同步样式，再运行 `bun run check:palette` 和 `bun test test/workspace-palette*.test.ts`。检查已接入 `bun run lint`，会核对生成文件、全局颜色变量及工作区新增的直接中性色声明。比较已提交的改动可设置 `PALETTE_BASE` 为合并基点。

## 目录与导出

- `base/` 与 `product/` 下按"族"建目录（如 `base/badges/`），族内按文件拆变体，族级 `index.ts` 汇总导出（组件 + `XxxVariants` 类型）；**无全局 barrel**。
- 已成族组件一律深路径导入 `@/components/ui/<layer>/<family>`（零散单文件按实际文件路径导入）；组件 `PascalCase`、文件 `kebab-case.tsx`、目录 `kebab-case/`。
- 变体用 cva（`class-variance-authority`）定义并从 `index.ts` 导出类型；`className` 经 `cn` 合并；ref 转发；根元素 `data-slot`。

## 硬性纪律

1. 样式只消费三层 token（`var(--*)` 或经 `@theme` 映射的工具类，如 `bg-surface`、`text-caption`、`text-status-success`）；**禁止裸 `text-[Npx]`/`rounded-[Npx]`/十六进制色值**。工作区新增代码优先消费规范语义变量（表面/边框 `--user-page-bg` / `--user-surface` / `--user-surface-muted` / `--user-surface-hover` / `--user-border`，文字 `--user-ink` / `--user-ink-muted` / `--user-ink-soft`，圆角 `--r-*`，间距 `--space-*`，字号 `--fs-caption` / `--fs-body` / `--fs-heading` / `--fs-heading-lg`），不新引历史 `--typ-*` 别名或 `7/9/10px` 极小字号（`--fs-nano` / `--fs-micro` / `--fs-tiny`）。
2. 明暗自适应由 CSS 变量完成，不读皮肤 ID；持久切换 `aria-pressed` + `data-active`，保留 `:focus-visible`，尊重 `prefers-reduced-motion`。
3. 图标以 lucide 组件引用传入（`icon={Move}`），尺寸/颜色由宿主组件决定，禁止调用方传 icon className 改尺寸。
4. 组件头注释注明：用途、消费 token 组、对标/接管对象（AntD 组件或参考系统组件）、明暗差异要点。
5. 信息架构约束：导航侧栏保持低噪声分层，全局设置统一走单源设置中心（支持 `⌘,` / `Ctrl+,` 与画布内入口），禁止新增重复的设置子页或底部多层堆叠入口。

## 进库门槛

新组件必须满足其一：① ≥2 处真实重复（PR 附 grep 证据）；② 隔离明确协议/交互契约。纯透传壳不进库。

## 当前族目录

- `base/kbd/` — Kbd（快捷键提示键帽）
- `base/badges/` — StatusBadge（状态点徽章；NodeTypeBadge 规划中）
- `base/buttons/` — Button（主/默认/次级/虚线/幽灵/文字/链接变体、danger、loading、href；样式在 `button.css` `@layer components`，主按钮禁用态保持 `--ui-selected`/`--ui-muted` 不透明对比度）/ IconButton / ToolButton（已替代 `antd` Button 并锁定 ESLint）
- `base/input/` — Input / PasswordInput / SearchInput（含 `enterButton`）/ TextArea / InputNumber（支持 `allowClear`、`showCount`、`autoSize`、`min/max/precision`、`variant="borderless"`、`onStep`、`status`；样式在 `input.css` `@layer components`；已替代 `antd` Input 与 InputNumber 并锁定 ESLint）
- `base/segmented-control/` — SegmentedControl（分段单选，thumb 滑动，泛型 + block/size）
- `base/checkbox/` — Checkbox + CheckboxGroup（原生 input + 自绘 glyph，checked/indeterminate/bare）
- `base/select/` — Select / AutoComplete（自研零依赖下拉与自动补全原语：单选/多选/标签输入/搜索过滤/分组选项/`optionRender`/`labelRender`；样式在 `select.css` `@layer components`；已替代并锁定 ESLint 禁引 `antd` `Select` 与 `AutoComplete`，Wave 3B–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，Wave 5 移除）
- `base/tooltip/` — Tooltip（零依赖 fixed portal 浮层，AntD 8 向 placement 映射，title 空不渲染）
- `base/popover/` — Popover（视口感知 12 向翻转定位、click/hover/focus/contextMenu、getPopupContainer、Escape LIFO 栈；样式在 `popover.css` `@layer components`；已替代并锁定 ESLint 禁引 `antd` `Popover`，Wave 3A–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，Wave 5 移除）
- `base/popconfirm/` — Popconfirm（基于 `Popover` + `Button` 的轻量确认气泡，支持异步 `onConfirm` 加载态与失败保留打开；样式在 `popconfirm.css` `@layer components`；已替代并锁定 ESLint 禁引 `antd` `Popconfirm`）
- `base/dropdown/` — Dropdown + `MenuProps` / `DropdownMenuProps` / `MenuItemType`（支持 click/hover/contextMenu 虚拟锚点、分组/分割线/子菜单、`popupRender` 与完整键盘导航；样式在 `dropdown.css` `@layer components`；已替代并锁定 ESLint 禁引 `antd` `Dropdown`，Wave 3A–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，Wave 5 移除）
- `base/switch/` — Switch（button role=switch + data-state，checkedChildren 文本轨、loading、Form.Item 注入）
- `base/skeleton/` — Skeleton（脉冲骨架屏，支持 title/paragraph rows & width、active；已替代并锁定 ESLint 禁引 `antd` `Skeleton`）
- `base/spin/` — Spin（加载指示器，支持 small/default/large、tip、delay、嵌套容器模式；已替代并锁定 ESLint 禁引 `antd` `Spin`）
- `base/tag/` — Tag / CheckableTag（高对比语义标签，支持 outlined/filled、color、bordered、closable；已替代并锁定 ESLint 禁引 `antd` `Tag`）
- `base/slider/` — Slider（基于原生 `<input type="range">` 覆盖层的无障碍滑块，支持 pointer-drag/keyboard `onChangeComplete` 与悬浮气泡；已替代并锁定 ESLint 禁引 `antd` `Slider`）
- `base/progress/` — Progress（线性进度条，支持 active/success/exception、size、custom format；已替代并锁定 ESLint 禁引 `antd` `Progress`）
- `base/tabs/` — Tabs（WAI-ARIA 键盘导航、`ResizeObserver` + `useLayoutEffect` 墨条对齐、`forceRender`；已替代并锁定 ESLint 禁引 `antd` `Tabs`）
- `base/radio/` — Radio / RadioGroup（原生 radio + button/solid/block 模式；已替代并锁定 ESLint 禁引 `antd` `Radio`）
- `base/qr-code/` — QRCode（基于 `qrcode.react` `QRCodeSVG` 薄封装；已替代并锁定 ESLint 禁引 `antd` `QRCode`）
- `base/table/` — Table / ColumnsType（sticky 表头、不透明 fixed 左右列、checkbox rowSelection、`table-layout: fixed`；已替代并锁定 ESLint 禁引 `antd` `Table`）
- `base/color-picker/` — ColorPicker（基于 `Popover` 的零依赖 HSVA 色板、色相/透明度滑块、HEX 输入与色板预设；已替代并锁定 ESLint 禁引 `antd` `ColorPicker`）
- `base/upload/` — Upload / `Upload.Dragger` / `Upload.LIST_IGNORE`（拖拽/点击上传、文件类型过滤与列表移除；已替代并锁定 ESLint 禁引 `antd` `Upload`）
- `base/form/` — Form / `Form.Item` / `Form.List` / `Form.useForm` / `Form.useWatch`（自研外部 store、异步校验、`scrollToField` 与无障碍 `aria-invalid`/`aria-describedby`；已替代并锁定 ESLint 禁引 `antd` `Form`）
- `hooks/use-breakpoint.ts` — `useBreakpoint`（`matchMedia` 监听 `xs/sm/md/lg/xl/xxl`；已替代并锁定 ESLint 禁引 `antd` `Grid`）
- `product/feedback/` — FeedbackProvider / useFeedback / feedback / ToastViewport / ConfirmHost（样式在 `feedback.css` `@layer components`；已替代 `antd` `App.useApp()` 轻提示/确认框与静态 `message.*` 并锁定 ESLint）
- 开发预览：仅 `import.meta.env.DEV` 可达的 `/dev/celadon-ui-showcase` 集中展示 Wave 1 / 2A / 2B / 3A / 3B / 4A / 4B 原语明暗主题、禁用态与动效，生产构建完全摇树移除。
- `product/empty-state/` — EmptyState（空态占位）
- `product/callout/` — Callout
- `product/app-modal/` — 弹窗壳 `AppModal` / `AppNameModal`（样式在 `app-modal.css` `@layer components`，`overlay-scroll-lock.ts` 共享滚动锁 / `OverlayClassContext` / `isTopmostOverlay`；已完全替代并锁定 ESLint 禁引 `antd` `Modal`，Wave 2B–4 共存期暂留 `antd/es/_util/zindexContext` 桥接以同步 AntD 弹层层级，Wave 5 随卸载移除）。简短确认用 `variant="confirm"`，多字段用 `variant="form"`，复杂编辑器保留 `flush`。
- `product/app-drawer/` — 侧栏壳 `AppDrawer` / `DetailDrawer`（样式在 `app-drawer.css` `@layer components`，260ms 弹簧滑入滑出、Escape 优先于底层弹窗；已完全替代并锁定 ESLint 禁引 `antd` `Drawer`，Wave 2B–4 共存期暂留 `antd/es/_util/zindexContext` 桥接，Wave 5 移除）。
- `product/media-placeholder.tsx`、`product/workspace-form.tsx` — 媒体占位与工作区表单辅助单文件组件
