import babelParser from "@babel/eslint-parser";
import { hasRegExpLookbehind } from "./webview-compat-syntax.mjs";

// 这不是风格检查。锁住已退场的 AntD 用法和已知会导致旧 WebView 崩溃的 API。
// 用 Babel 解析 TS/TSX：typescript-eslint 8 在 TypeScript 7 上会直接拒绝启动。
const emptyMessage = "列表和面板空态用 @/components/ui/product/empty-state 的 EmptyState，不要再引入 antd Empty。";
const checkboxMessage = "复选框用 @/components/ui/base/checkbox 的 Checkbox / CheckboxGroup，不要再引入 antd Checkbox。";
const switchMessage = "开关用 @/components/ui/base/switch 的 Switch，不要再引入 antd Switch。";
const segmentedMessage = "分段切换用 @/components/ui/base/segmented-control 的 SegmentedControl，不要再引入 antd Segmented。";
const alertMessage = "语义提示横幅用 @/components/ui/product/callout 的 Callout，不要再引入 antd Alert。";
const tooltipMessage = "气泡提示用 @/components/ui/base/tooltip 的 Tooltip，不要再引入 antd Tooltip。";
const appMessage = "全局轻提示与确认框用 @/components/ui/product/feedback 的 FeedbackProvider / useFeedback / feedback，不要再引入 antd App。";
const messageToastMessage = "轻提示用 @/components/ui/product/feedback 的 useFeedback().message 或 feedback.message，不要再引入 antd message。";
const buttonMessage = "按钮用 @/components/ui/base/buttons 的 Button，不要再引入 antd Button。";
const inputMessage = "输入框用 @/components/ui/base/input 的 Input / PasswordInput / SearchInput / TextArea，不要再引入 antd Input。";
const inputNumberMessage = "数字输入框用 @/components/ui/base/input 的 InputNumber，不要再引入 antd InputNumber。";
const modalMessage = "弹窗用 @/components/ui/product/app-modal 的 AppModal / AppNameModal，不要再引入 antd Modal。";
const drawerMessage = "抽屉用 @/components/ui/product/app-drawer 的 AppDrawer / DetailDrawer，不要再引入 antd Drawer。";
const popoverMessage = "气泡浮层用 @/components/ui/base/popover 的 Popover，不要再引入 antd Popover。";
const popconfirmMessage = "气泡确认框用 @/components/ui/base/popconfirm 的 Popconfirm，不要再引入 antd Popconfirm。";
const dropdownMessage = "下拉菜单用 @/components/ui/base/dropdown 的 Dropdown，不要再引入 antd Dropdown。";
const selectMessage = "下拉选择用 @/components/ui/base/select 的 Select，不要再引入 antd Select。";
const autoCompleteMessage = "自动补全用 @/components/ui/base/select 的 AutoComplete，不要再引入 antd AutoComplete。";
const skeletonMessage = "骨架屏用 @/components/ui/base/skeleton 的 Skeleton，不要再引入 antd Skeleton。";
const spinMessage = "加载指示器用 @/components/ui/base/spin 的 Spin，不要再引入 antd Spin。";
const tagMessage = "标签用 @/components/ui/base/tag 的 Tag，不要再引入 antd Tag。";
const sliderMessage = "滑块用 @/components/ui/base/slider 的 Slider，不要再引入 antd Slider。";
const progressMessage = "进度条用 @/components/ui/base/progress 的 Progress，不要再引入 antd Progress。";
const tabsMessage = "页签用 @/components/ui/base/tabs 的 Tabs，不要再引入 antd Tabs。";
const radioMessage = "单选框用 @/components/ui/base/radio 的 Radio / RadioGroup，不要再引入 antd Radio。";
const gridMessage = "响应式断点用 @/hooks/use-breakpoint 的 useBreakpoint，不要再引入 antd Grid。";
const qrCodeMessage = "二维码用 @/components/ui/base/qr-code 的 QRCode，不要再引入 antd QRCode。";
const imageMessage = "图片预览用 AppModal + 原生 <img>，不要再引入 antd Image。";
const typographyMessage = "排版请直接使用语义化 HTML（strong / h1-h4 / p）和 --fs-* token，不要再引入 antd Typography。";
const tableMessage = "表格用 @/components/ui/base/table 的 Table，不要再引入 antd Table。";
const formMessage = "表单用 @/components/ui/base/form 的 Form，不要再引入 antd Form。";
const uploadMessage = "文件上传用 @/components/ui/base/upload 的 Upload，不要再引入 antd Upload。";
const colorPickerMessage = "颜色选择器用 @/components/ui/base/color-picker 的 ColorPicker，不要再引入 antd ColorPicker。";
const confirmMessage = "命令式确认必须走 @/components/ui/product/feedback 的 useFeedback().modal.confirm，静态 Modal.confirm 拿不到主题与反馈上下文。";

const lookbehindMessage = "Safari 15.4–16.3（macOS 12.3–13.2 系统 WKWebView）解析正则后行断言（(?<= / (?<!）会直接报 SyntaxError；请改用捕获前缀或显式边界判断。";

function staticStringValue(node) {
    if (!node) return null;
    if (node.type === "Literal" && typeof node.value === "string") return node.value;
    if (node.type === "TemplateLiteral") {
        return node.quasis.map((q) => q.value.raw ?? q.value.cooked ?? "").join("");
    }
    if (node.type === "TaggedTemplateExpression") {
        return node.quasi.quasis.map((q) => q.value.raw ?? q.value.cooked ?? "").join("");
    }
    return null;
}

const webviewCompatPlugin = {
    rules: {
        "no-regexp-lookbehind": {
            meta: { type: "problem" },
            create(context) {
                return {
                    Literal(node) {
                        if (node.regex && hasRegExpLookbehind(node.regex.pattern)) {
                            context.report({ node, message: lookbehindMessage });
                        }
                    },
                    NewExpression(node) {
                        if (node.callee?.type === "Identifier" && node.callee.name === "RegExp" && hasRegExpLookbehind(staticStringValue(node.arguments[0]))) {
                            context.report({ node, message: lookbehindMessage });
                        }
                    },
                    CallExpression(node) {
                        if (node.callee?.type === "Identifier" && node.callee.name === "RegExp" && hasRegExpLookbehind(staticStringValue(node.arguments[0]))) {
                            context.report({ node, message: lookbehindMessage });
                        }
                    },
                };
            },
        },
    },
};

// 源码里还有 react-hooks/exhaustive-deps 的 disable 注释。本闸门不启用 hooks 规则，
// 只挂一个空规则，避免 ESLint 把未知规则名当成错误。
const commentCompatPlugin = {
    rules: {
        "exhaustive-deps": {
            meta: { type: "problem" },
            create() {
                return {};
            },
        },
    },
};

export default [
    {
        ignores: ["dist/**", "node_modules/**", "coverage/**"],
    },
    {
        files: ["src/**/*.{ts,tsx}"],
        plugins: {
            "webview-compat": webviewCompatPlugin,
        },
        rules: {
            "no-restricted-properties": ["error", {
                property: "toSorted",
                message: "桌面 WebView 可能不支持 toSorted；对 filter/map 等新数组使用 sort，原数组需先复制。",
            }],
            "webview-compat/no-regexp-lookbehind": "error",
        },
    },
    {
        files: ["src/**/*.{ts,tsx}", "test/**/*.{ts,tsx,mjs}"],
        plugins: {
            "react-hooks": commentCompatPlugin,
        },
        linterOptions: {
            reportUnusedDisableDirectives: "off",
        },
        languageOptions: {
            parser: babelParser,
            parserOptions: {
                requireConfigFile: false,
                sourceType: "module",
                babelOptions: {
                    babelrc: false,
                    configFile: false,
                    presets: [["@babel/preset-typescript", { allExtensions: true, isTSX: true, allowDeclareFields: true }]],
                },
            },
        },
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    paths: [
                        { name: "antd", importNames: ["Empty"], message: emptyMessage },
                        { name: "antd/es/empty", message: emptyMessage },
                        { name: "antd/lib/empty", message: emptyMessage },
                        { name: "antd", importNames: ["Checkbox"], message: checkboxMessage },
                        { name: "antd/es/checkbox", message: checkboxMessage },
                        { name: "antd/lib/checkbox", message: checkboxMessage },
                        { name: "antd", importNames: ["Switch"], message: switchMessage },
                        { name: "antd/es/switch", message: switchMessage },
                        { name: "antd/lib/switch", message: switchMessage },
                        { name: "antd", importNames: ["Segmented"], message: segmentedMessage },
                        { name: "antd/es/segmented", message: segmentedMessage },
                        { name: "antd/lib/segmented", message: segmentedMessage },
                        { name: "antd", importNames: ["Alert"], message: alertMessage },
                        { name: "antd/es/alert", message: alertMessage },
                        { name: "antd/lib/alert", message: alertMessage },
                        { name: "antd", importNames: ["Tooltip"], message: tooltipMessage },
                        { name: "antd/es/tooltip", message: tooltipMessage },
                        { name: "antd/lib/tooltip", message: tooltipMessage },
                        { name: "antd", importNames: ["App"], message: appMessage },
                        { name: "antd/es/app", message: appMessage },
                        { name: "antd/lib/app", message: appMessage },
                        { name: "antd/es/app/context", message: appMessage },
                        { name: "antd/lib/app/context", message: appMessage },
                        { name: "antd", importNames: ["message"], message: messageToastMessage },
                        { name: "antd/es/message", message: messageToastMessage },
                        { name: "antd/lib/message", message: messageToastMessage },
                        { name: "antd/es/message/interface", message: messageToastMessage },
                        { name: "antd/lib/message/interface", message: messageToastMessage },
                        { name: "antd", importNames: ["Button"], message: buttonMessage },
                        { name: "antd/es/button", message: buttonMessage },
                        { name: "antd/lib/button", message: buttonMessage },
                        { name: "antd", importNames: ["Input"], message: inputMessage },
                        { name: "antd/es/input", message: inputMessage },
                        { name: "antd/lib/input", message: inputMessage },
                        { name: "antd", importNames: ["InputNumber"], message: inputNumberMessage },
                        { name: "antd/es/input-number", message: inputNumberMessage },
                        { name: "antd/lib/input-number", message: inputNumberMessage },
                        { name: "antd", importNames: ["Modal"], message: modalMessage },
                        { name: "antd/es/modal", message: modalMessage },
                        { name: "antd/lib/modal", message: modalMessage },
                        { name: "antd", importNames: ["Drawer"], message: drawerMessage },
                        { name: "antd/es/drawer", message: drawerMessage },
                        { name: "antd/lib/drawer", message: drawerMessage },
                        { name: "antd", importNames: ["Popover"], message: popoverMessage },
                        { name: "antd/es/popover", message: popoverMessage },
                        { name: "antd/lib/popover", message: popoverMessage },
                        { name: "antd", importNames: ["Popconfirm"], message: popconfirmMessage },
                        { name: "antd/es/popconfirm", message: popconfirmMessage },
                        { name: "antd/lib/popconfirm", message: popconfirmMessage },
                        { name: "antd", importNames: ["Dropdown"], message: dropdownMessage },
                        { name: "antd/es/dropdown", message: dropdownMessage },
                        { name: "antd/lib/dropdown", message: dropdownMessage },
                        { name: "antd", importNames: ["Select"], message: selectMessage },
                        { name: "antd/es/select", message: selectMessage },
                        { name: "antd/lib/select", message: selectMessage },
                        { name: "antd", importNames: ["AutoComplete"], message: autoCompleteMessage },
                        { name: "antd/es/auto-complete", message: autoCompleteMessage },
                        { name: "antd/lib/auto-complete", message: autoCompleteMessage },
                        { name: "antd", importNames: ["Skeleton"], message: skeletonMessage },
                        { name: "antd/es/skeleton", message: skeletonMessage },
                        { name: "antd/lib/skeleton", message: skeletonMessage },
                        { name: "antd", importNames: ["Spin"], message: spinMessage },
                        { name: "antd/es/spin", message: spinMessage },
                        { name: "antd/lib/spin", message: spinMessage },
                        { name: "antd", importNames: ["Tag"], message: tagMessage },
                        { name: "antd/es/tag", message: tagMessage },
                        { name: "antd/lib/tag", message: tagMessage },
                        { name: "antd", importNames: ["Slider"], message: sliderMessage },
                        { name: "antd/es/slider", message: sliderMessage },
                        { name: "antd/lib/slider", message: sliderMessage },
                        { name: "antd", importNames: ["Progress"], message: progressMessage },
                        { name: "antd/es/progress", message: progressMessage },
                        { name: "antd/lib/progress", message: progressMessage },
                        { name: "antd", importNames: ["Tabs"], message: tabsMessage },
                        { name: "antd/es/tabs", message: tabsMessage },
                        { name: "antd/lib/tabs", message: tabsMessage },
                        { name: "antd", importNames: ["Radio"], message: radioMessage },
                        { name: "antd/es/radio", message: radioMessage },
                        { name: "antd/lib/radio", message: radioMessage },
                        { name: "antd", importNames: ["Grid"], message: gridMessage },
                        { name: "antd/es/grid", message: gridMessage },
                        { name: "antd/lib/grid", message: gridMessage },
                        { name: "antd", importNames: ["QRCode"], message: qrCodeMessage },
                        { name: "antd/es/qr-code", message: qrCodeMessage },
                        { name: "antd/lib/qr-code", message: qrCodeMessage },
                        { name: "antd/es/qrcode", message: qrCodeMessage },
                        { name: "antd/lib/qrcode", message: qrCodeMessage },
                        { name: "antd", importNames: ["Image"], message: imageMessage },
                        { name: "antd/es/image", message: imageMessage },
                        { name: "antd/lib/image", message: imageMessage },
                        { name: "antd", importNames: ["Typography"], message: typographyMessage },
                        { name: "antd/es/typography", message: typographyMessage },
                        { name: "antd/lib/typography", message: typographyMessage },
                        { name: "antd", importNames: ["Table"], message: tableMessage },
                        { name: "antd/es/table", message: tableMessage },
                        { name: "antd/lib/table", message: tableMessage },
                        { name: "antd", importNames: ["Form"], message: formMessage },
                        { name: "antd/es/form", message: formMessage },
                        { name: "antd/lib/form", message: formMessage },
                        { name: "antd", importNames: ["Upload"], message: uploadMessage },
                        { name: "antd/es/upload", message: uploadMessage },
                        { name: "antd/lib/upload", message: uploadMessage },
                        { name: "antd", importNames: ["ColorPicker"], message: colorPickerMessage },
                        { name: "antd/es/color-picker", message: colorPickerMessage },
                        { name: "antd/lib/color-picker", message: colorPickerMessage },
                    ],
                },
            ],
            "no-restricted-syntax": [
                "error",
                {
                    selector: "CallExpression[callee.object.name='Modal'][callee.property.name='confirm']",
                    message: confirmMessage,
                },
            ],
        },
    },
];
