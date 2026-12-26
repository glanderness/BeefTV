import { useState } from "react";
import { Moon, Plus, Search, SlidersHorizontal, Sparkles, Sun } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { Checkbox, CheckboxGroup } from "@/components/ui/base/checkbox";
import { ColorPicker } from "@/components/ui/base/color-picker";
import { Dropdown } from "@/components/ui/base/dropdown";
import { Form } from "@/components/ui/base/form";
import { Input, InputNumber, PasswordInput, SearchInput, TextArea } from "@/components/ui/base/input";
import { Popconfirm } from "@/components/ui/base/popconfirm";
import { Popover } from "@/components/ui/base/popover";
import { Progress } from "@/components/ui/base/progress";
import { QRCode } from "@/components/ui/base/qr-code";
import { Radio } from "@/components/ui/base/radio";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { AutoComplete, Select } from "@/components/ui/base/select";
import { Skeleton } from "@/components/ui/base/skeleton";
import { Slider } from "@/components/ui/base/slider";
import { Spin } from "@/components/ui/base/spin";
import { Switch } from "@/components/ui/base/switch";
import { Table } from "@/components/ui/base/table";
import { Tabs } from "@/components/ui/base/tabs";
import { Tag } from "@/components/ui/base/tag";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Upload, type UploadFile } from "@/components/ui/base/upload";
import { useBreakpoint } from "@/hooks/use-breakpoint";
import { AppDrawer, DetailDrawer } from "@/components/ui/product/app-drawer";
import { AppModal, AppNameModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { useFeedback } from "@/components/ui/product/feedback";

export default function CeladonUiShowcase() {
    const { message, modal } = useFeedback();
    const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
    const [reducedMotion, setReducedMotion] = useState(() => document.documentElement.classList.contains("no-motion"));
    const [checked, setChecked] = useState(true);
    const [groupValue, setGroupValue] = useState<string[]>(["script", "video"]);
    const [enabled, setEnabled] = useState(true);
    const [mode, setMode] = useState<"fast" | "balanced" | "quality">("balanced");
    const [text, setText] = useState("");
    const [count, setCount] = useState<number | null>(4);
    const [searchResult, setSearchResult] = useState("");
    const [modalOpen, setModalOpen] = useState(false);
    const [nameModalOpen, setNameModalOpen] = useState(false);
    const [draftName, setDraftName] = useState("示例分镜");
    const [drawerOpen, setDrawerOpen] = useState(false);
    const [detailDrawerOpen, setDetailDrawerOpen] = useState(false);
    const [singleVal, setSingleVal] = useState<string>("1080p");
    const [searchVal, setSearchVal] = useState<string>("seedance-2.5");
    const [multiVal, setMultiVal] = useState<string[]>(["cinematic", "warm"]);
    const [tagVal, setTagVal] = useState<string[]>(["夜景", "雨声"]);
    const [groupVal, setGroupVal] = useState<string>("hero");
    const [autoVal, setAutoVal] = useState<string>("");
    const [sliderVal, setSliderVal] = useState<number>(64);
    const [radioVal, setRadioVal] = useState<string>("new");
    const [tabKey, setTabKey] = useState<string>("overview");
    const [selectedTableKeys, setSelectedTableKeys] = useState<Array<string | number>>(["1"]);
    const [pickedColor, setPickedColor] = useState<string>("#2563eb");
    const [uploadedFiles, setUploadedFiles] = useState<UploadFile[]>([]);
    const [demoForm] = Form.useForm<{ title: string; link?: string }>();
    const screens = useBreakpoint();

    const toggleTheme = () => {
        const next = !dark;
        setDark(next);
        document.documentElement.classList.toggle("dark", next);
        document.documentElement.style.colorScheme = next ? "dark" : "light";
    };

    const toggleMotion = () => {
        const next = !reducedMotion;
        setReducedMotion(next);
        document.documentElement.classList.toggle("no-motion", next);
    };

    return (
        <div
            className="app-user-workspace app-product-workspace h-dvh overflow-y-auto px-8 py-8"
            style={{ background: "var(--ui-page)", color: "var(--ui-ink)" }}
        >
            <div data-showcase-content="true" className="mx-auto flex max-w-5xl flex-col gap-6">
                <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--ui-line)] pb-5">
                    <div>
                        <h1 className="m-0 text-xl font-semibold tracking-tight" style={{ color: "var(--ui-ink)" }}>
                            Celadon UI 组件陈列台
                        </h1>
                        <p className="mt-1 mb-0 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            仅开发模式可见：集中检查 Wave 1–5 自研原语的深浅主题、禁用态对比度与交互动效。
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            size="sm"
                            variant="default"
                            icon={dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                            onClick={toggleTheme}
                        >
                            {dark ? "切到浅色" : "切到深色"}
                        </Button>
                        <Button
                            size="sm"
                            variant={reducedMotion ? "primary" : "default"}
                            onClick={toggleMotion}
                        >
                            {reducedMotion ? "已关闭动效" : "动效已开启"}
                        </Button>
                    </div>
                </header>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">按钮原语（Button）</h2>
                    <div className="flex flex-wrap items-center gap-3">
                        <Button variant="primary">主按钮</Button>
                        <Button variant="default">默认按钮</Button>
                        <Button variant="secondary">次级按钮</Button>
                        <Button variant="dashed">虚线按钮</Button>
                        <Button variant="ghost">幽灵按钮</Button>
                        <Button variant="text">文字按钮</Button>
                        <Button variant="link">链接按钮</Button>
                        <Button variant="primary" danger>危险主按钮</Button>
                        <Button variant="default" danger>危险描边</Button>
                        <Button variant="primary" disabled>禁用主按钮</Button>
                        <Button variant="primary" loading>提交中</Button>
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                        <Button size="xs" variant="default">超小 xs</Button>
                        <Button size="sm" variant="default">小号 sm</Button>
                        <Button size="md" variant="default">默认 md</Button>
                        <Button size="lg" variant="default">大号 lg</Button>
                        <Button shape="round" variant="primary" icon={<Sparkles className="size-3.5" />}>胶囊按钮</Button>
                        <Button shape="circle" variant="default" aria-label="添加" icon={<Plus className="size-4" />} />
                        <Button size="sm" variant="default" aria-label="搜索" icon={<Search className="size-3.5" />} />
                    </div>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">输入族（Input / Password / Search / TextArea / InputNumber）</h2>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <Input
                            placeholder="普通输入框（支持清空与计数）"
                            allowClear
                            showCount
                            maxLength={40}
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                        />
                        <PasswordInput placeholder="密钥输入（点击右侧眼睛切换）" defaultValue="demo-secret" />
                        <SearchInput placeholder="搜索素材或技能…" allowClear onSearch={(v) => setSearchResult(v)} />
                        <SearchInput
                            readOnly
                            value="https://docs.beeftv.cn/skills/example"
                            enterButton="复制链接"
                            onSearch={() => message.success("已触发 enterButton 搜索回调")}
                        />
                        <InputNumber
                            aria-label="镜头数量"
                            min={1}
                            max={24}
                            value={count}
                            onChange={setCount}
                        />
                        <div className="flex items-center gap-3">
                            <span className="text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>无边框数字输入：</span>
                            <InputNumber aria-label="无边框份数" size="sm" variant="borderless" min={1} max={15} defaultValue={1} />
                        </div>
                        <div className="md:col-span-2">
                            <TextArea
                                placeholder="多行提示词（自动增高 + 清空 + 计数）"
                                autoSize={{ minRows: 2, maxRows: 5 }}
                                allowClear
                                showCount
                                maxLength={200}
                            />
                        </div>
                    </div>
                    {searchResult ? (
                        <p className="mt-3 mb-0 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            最近搜索：{searchResult}
                        </p>
                    ) : null}
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">选择与开关（Wave 1）</h2>
                    <div className="flex flex-wrap items-center gap-6">
                        <Checkbox checked={checked} onChange={(event) => setChecked(event.target.checked)}>
                            自动保存草稿
                        </Checkbox>
                        <CheckboxGroup
                            value={groupValue}
                            onChange={setGroupValue}
                            options={[
                                { label: "剧本", value: "script" },
                                { label: "图像", value: "image" },
                                { label: "视频", value: "video" },
                            ]}
                        />
                        <Switch checked={enabled} onChange={setEnabled} checkedChildren="开" unCheckedChildren="关" />
                        <SegmentedControl
                            value={mode}
                            onChange={setMode}
                            options={[
                                { label: "极速", value: "fast" },
                                { label: "均衡", value: "balanced" },
                                { label: "精修", value: "quality" },
                            ]}
                        />
                        <Tooltip title="零依赖 fixed portal 气泡提示">
                            <Button size="sm" variant="secondary">悬停看 Tooltip</Button>
                        </Tooltip>
                    </div>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">提示与确认（Callout / Toast / Confirm）</h2>
                    <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                        <Callout tone="info" title="信息提示">这是一条使用语义 token 的默认提示横幅。</Callout>
                        <Callout tone="success" title="操作成功">所有变更已安全保存。</Callout>
                        <Callout tone="warning" title="注意检查">提交前请确认当前画布参数与预算。</Callout>
                        <Callout tone="error" title="读取失败">网络超时，请稍后重试。</Callout>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button size="sm" onClick={() => message.success("已保存当前设置")}>成功 Toast</Button>
                        <Button size="sm" onClick={() => message.info("正在准备预览素材")}>信息 Toast</Button>
                        <Button size="sm" onClick={() => message.warning("当前剩余额度偏低")}>警告 Toast</Button>
                        <Button size="sm" onClick={() => message.error("操作失败，请重试")}>错误 Toast</Button>
                        <Button
                            size="sm"
                            variant="default"
                            onClick={() => modal.confirm({
                                title: "确认应用这套参数？",
                                content: "应用后将立即同步到当前画布中的选中节点。",
                                okText: "确认应用",
                                cancelText: "取消",
                            })}
                        >
                            标准确认框
                        </Button>
                        <Button
                            size="sm"
                            danger
                            onClick={() => modal.confirm({
                                title: "删除这条草稿？",
                                content: "删除后无法恢复，默认聚焦「取消」以防误触。",
                                okText: "删除",
                                cancelText: "取消",
                                focusable: { autoFocusButton: "cancel" },
                                okButtonProps: { danger: true },
                            })}
                        >
                            危险确认框（默认聚焦取消）
                        </Button>
                    </div>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">弹窗与抽屉（Wave 2B：零 AntD）</h2>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <Button size="sm" variant="primary" onClick={() => setModalOpen(true)}>打开 AppModal</Button>
                        <Button size="sm" variant="default" onClick={() => setNameModalOpen(true)}>打开 AppNameModal</Button>
                        <Button size="sm" variant="secondary" onClick={() => setDrawerOpen(true)}>打开 AppDrawer</Button>
                        <Button size="sm" variant="default" onClick={() => setDetailDrawerOpen(true)}>打开 DetailDrawer</Button>
                    </div>
                    <AppModal
                        open={modalOpen}
                        variant="form"
                        title="Celadon 弹窗演示"
                        okText="保存"
                        cancelText="取消"
                        onOk={() => {
                            setModalOpen(false);
                            message.success("弹窗已提交");
                        }}
                        onCancel={() => setModalOpen(false)}
                    >
                        <p className="m-0 text-[var(--fs-body)]" style={{ color: "var(--ui-muted)" }}>
                            支持 Escape LIFO 栈、Tab 焦点锁定、遮罩拖出防误关与 210ms 弹簧入场。
                        </p>
                    </AppModal>
                    <AppNameModal
                        open={nameModalOpen}
                        title="重命名分镜"
                        label="名称"
                        value={draftName}
                        onChange={setDraftName}
                        onSave={() => {
                            setNameModalOpen(false);
                            message.success(`已保存：${draftName}`);
                        }}
                        onCancel={() => setNameModalOpen(false)}
                    />
                    <AppDrawer
                        open={drawerOpen}
                        title="Celadon 抽屉演示"
                        onClose={() => setDrawerOpen(false)}
                        footer={
                            <div className="flex justify-end gap-2">
                                <Button size="sm" onClick={() => setDrawerOpen(false)}>关闭</Button>
                                <Button size="sm" variant="primary" onClick={() => {
                                    setDrawerOpen(false);
                                    message.success("抽屉配置已应用");
                                }}>应用</Button>
                            </div>
                        }
                    >
                        <p className="m-0 text-[var(--fs-body)]" style={{ color: "var(--ui-muted)" }}>
                            260ms 弹簧滑入滑出，关闭动画期间保持可见，按 Escape 优先于底层弹窗。
                        </p>
                    </AppDrawer>
                    <DetailDrawer
                        open={detailDrawerOpen}
                        title="详情抽屉演示"
                        icon={<SlidersHorizontal className="size-4" />}
                        onClose={() => setDetailDrawerOpen(false)}
                    >
                        <p className="m-0 text-[var(--fs-body)]" style={{ color: "var(--ui-muted)" }}>
                            复用 AppDrawer 的标准详情侧栏壳。
                        </p>
                    </DetailDrawer>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">浮层与菜单（Wave 3A：Popover / Popconfirm / Dropdown）</h2>
                    <div className="flex flex-wrap items-center gap-3">
                        <Popover
                            trigger="click"
                            title="点击气泡浮层"
                            content={<p className="m-0 max-w-60 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>帧 1 视口定位，支持 Escape 收起与容器相对挂载。</p>}
                        >
                            <Button size="sm" variant="default">点击 Popover</Button>
                        </Popover>
                        <Popover
                            trigger="hover"
                            placement="bottom"
                            content={<span className="text-[var(--fs-caption)]">悬停延迟 100ms 展开，移入浮层保持显示。</span>}
                        >
                            <Button size="sm" variant="secondary">悬停 Popover</Button>
                        </Popover>
                        <Popconfirm
                            title="确认清理这张草稿？"
                            description="模拟 600ms 异步请求加载态。"
                            okText="确认清理"
                            cancelText="取消"
                            okType="danger"
                            onConfirm={() => new Promise((resolve) => window.setTimeout(() => {
                                message.success("已模拟异步清理");
                                resolve(undefined);
                            }, 600))}
                        >
                            <Button size="sm" danger>异步 Popconfirm</Button>
                        </Popconfirm>
                        <Dropdown
                            trigger={["click"]}
                            menu={{
                                items: [
                                    { key: "open", label: "打开节点" },
                                    {
                                        key: "export",
                                        label: "导出为",
                                        children: [
                                            { key: "png", label: "PNG 图片" },
                                            { key: "mp4", label: "MP4 视频" },
                                        ],
                                    },
                                    { type: "divider" },
                                    { key: "delete", label: "删除", danger: true },
                                ],
                                onClick: ({ key }) => message.info(`已选择菜单项：${key}`),
                            }}
                        >
                            <Button size="sm" variant="default">点击 Dropdown（含子菜单）</Button>
                        </Dropdown>
                        <Dropdown
                            trigger={["contextMenu"]}
                            menu={{
                                items: [
                                    { key: "rename", label: "重命名" },
                                    { key: "duplicate", label: "创建副本" },
                                    { type: "divider" },
                                    { key: "remove", label: "移除", danger: true },
                                ],
                                onClick: ({ key }) => message.info(`右键操作：${key}`),
                            }}
                        >
                            <div
                                className="inline-flex h-8 cursor-context-menu items-center rounded-[var(--r-md)] border border-dashed border-[var(--ui-line)] px-3 text-[var(--fs-caption)]"
                                style={{ color: "var(--ui-muted)" }}
                            >
                                在此右键打开菜单
                            </div>
                        </Dropdown>
                    </div>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">下拉与自动补全（Wave 3B：Select / AutoComplete）</h2>
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label className="grid gap-1.5 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            <span>单选（支持清空）</span>
                            <Select
                                allowClear
                                aria-label="演示分辨率"
                                value={singleVal}
                                onChange={(val) => setSingleVal(val ?? "")}
                                options={[
                                    { value: "720p", label: "720P 预览" },
                                    { value: "1080p", label: "1080P 高清" },
                                    { value: "4k", label: "4K 超清（即将上线）", disabled: true },
                                ]}
                            />
                        </label>
                        <label className="grid gap-1.5 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            <span>可搜索单选（自定义 optionRender）</span>
                            <Select
                                showSearch={{ optionFilterProp: "searchLabel" }}
                                aria-label="演示模型搜索"
                                value={searchVal}
                                onChange={setSearchVal}
                                options={[
                                    { value: "seedance-2.5", label: "Seedance 2.5", searchLabel: "Seedance 2.5 官方", channel: "BeefTV" },
                                    { value: "happywan", label: "HappyWan", searchLabel: "HappyWan 长镜头", channel: "BeefTV" },
                                    { value: "kling-4.5", label: "Kling 4.5 Preview", searchLabel: "Kling 可灵 4.5", channel: "BeefTV" },
                                ]}
                                optionRender={({ data }) => (
                                    <div className="flex items-center justify-between gap-2">
                                        <span>{data.label}</span>
                                        <span className="text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>{String(data.channel || "")}</span>
                                    </div>
                                )}
                            />
                        </label>
                        <label className="grid gap-1.5 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            <span>分组选项</span>
                            <Select
                                showSearch
                                aria-label="演示分组选择"
                                value={groupVal}
                                onChange={setGroupVal}
                                options={[
                                    { label: "画布定妆节点", options: [{ value: "hero", label: "主角定妆图" }, { value: "alley", label: "雨夜小巷" }] },
                                    { label: "资产库参考", options: [{ value: "prop-watch", label: "怀表特写" }] },
                                ]}
                            />
                        </label>
                        <label className="grid gap-1.5 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            <span>多选</span>
                            <Select
                                mode="multiple"
                                allowClear
                                aria-label="演示风格多选"
                                placeholder="选择风格标签"
                                value={multiVal}
                                onChange={setMultiVal}
                                options={[
                                    { value: "cinematic", label: "电影感" },
                                    { value: "warm", label: "暖色调" },
                                    { value: "handheld", label: "手持纪实" },
                                    { value: "noir", label: "暗黑悬疑" },
                                ]}
                            />
                        </label>
                        <label className="grid gap-1.5 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            <span>标签输入（回车或逗号添加）</span>
                            <Select
                                mode="tags"
                                open={false}
                                suffixIcon={null}
                                tokenSeparators={[",", "，"]}
                                aria-label="演示标签输入"
                                placeholder="输入标签按回车"
                                value={tagVal}
                                onChange={setTagVal}
                            />
                        </label>
                        <label className="grid gap-1.5 text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                            <span>自动补全（AutoComplete）</span>
                            <AutoComplete
                                allowClear
                                aria-label="演示模型补全"
                                placeholder="输入或选择推荐模型"
                                value={autoVal}
                                onChange={setAutoVal}
                                options={[
                                    { value: "seedance-2.5", label: "Seedance 2.5" },
                                    { value: "seedream-5.0-pro", label: "Seedream 5.0 Pro" },
                                    { value: "seed-audio-1.5", label: "Seed Audio 1.5" },
                                ]}
                            />
                        </label>
                    </div>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">数据展示与表单控件（Wave 4A：零 AntD）</h2>
                    <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                        <div className="grid gap-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <Tag>默认标签</Tag>
                                <Tag variant="filled">填充</Tag>
                                <Tag color="blue" bordered={false}>Blue</Tag>
                                <Tag color="geekblue">Geekblue</Tag>
                                <Tag color="success">成功</Tag>
                                <Tag color="warning">警告</Tag>
                                <Tag color="error">错误</Tag>
                            </div>
                            <div className="flex items-center gap-4">
                                <Spin size="small" />
                                <Spin size="default" />
                                <Spin size="large" tip="加载中" />
                                <span className="text-[var(--fs-caption)]" style={{ color: "var(--ui-muted)" }}>
                                    断点：sm={String(Boolean(screens.sm))} lg={String(Boolean(screens.lg))}
                                </span>
                            </div>
                            <Progress percent={sliderVal} status={sliderVal >= 100 ? "success" : "active"} aria-label="演示进度" />
                            <Slider
                                min={0}
                                max={100}
                                value={sliderVal}
                                ariaLabelForHandle="演示滑块"
                                tooltip={{ formatter: (value) => `${value ?? 0}%` }}
                                onChange={setSliderVal}
                            />
                            <Radio.Group
                                block
                                optionType="button"
                                buttonStyle="solid"
                                value={radioVal}
                                onChange={(event) => setRadioVal(String(event.target.value))}
                                options={[
                                    { value: "new", label: "发布新技能" },
                                    { value: "existing", label: "更新已有技能" },
                                ]}
                            />
                        </div>
                        <div className="grid gap-3">
                            <Tabs
                                activeKey={tabKey}
                                onChange={setTabKey}
                                items={[
                                    { key: "overview", label: "概览", children: <Skeleton active paragraph={{ rows: 2 }} /> },
                                    {
                                        key: "qr",
                                        label: "二维码",
                                        children: <QRCode value="https://beeftv.cn" size={112} bordered={false} />,
                                    },
                                ]}
                            />
                            <Table
                                rowKey="id"
                                size="small"
                                bordered
                                sticky
                                dataSource={[
                                    { id: "1", shot: 1, title: "雨夜开场", duration: 5 },
                                    { id: "2", shot: 2, title: "推镜特写", duration: 4 },
                                ]}
                                rowSelection={{
                                    selectedRowKeys: selectedTableKeys,
                                    onChange: (keys) => setSelectedTableKeys(keys as Array<string | number>),
                                }}
                                columns={[
                                    { title: "镜号", dataIndex: "shot", key: "shot", width: 64, fixed: "left" },
                                    { title: "镜头描述", dataIndex: "title", key: "title" },
                                    { title: "时长(s)", dataIndex: "duration", key: "duration", width: 72, fixed: "right" },
                                ]}
                            />
                        </div>
                    </div>
                </section>

                <section className="rounded-[var(--r-xl)] border border-[var(--ui-line)] p-5" style={{ background: "var(--ui-panel)" }}>
                    <h2 className="mt-0 mb-4 text-[var(--fs-heading)] font-medium">表单、上传与取色（Wave 4B：Form / Upload / ColorPicker）</h2>
                    <div className="grid gap-5 md:grid-cols-2">
                        <div className="grid gap-3">
                            <div className="flex items-center gap-3">
                                <ColorPicker value={pickedColor} onChange={(_, hex) => setPickedColor(hex)} aria-label="演示取色器" />
                                <span className="text-[var(--fs-caption)] tabular-nums" style={{ color: "var(--ui-muted)" }}>{pickedColor.toUpperCase()}</span>
                            </div>
                            <Upload.Dragger
                                multiple
                                accept=".md,.txt,.png"
                                fileList={uploadedFiles}
                                beforeUpload={() => false}
                                onChange={({ fileList }) => setUploadedFiles(fileList)}
                            >
                                <div className="text-sm font-medium">拖入或选择演示文件</div>
                                <p className="m-0 mt-1 text-xs" style={{ color: "var(--ui-muted)" }}>支持 .md / .txt / .png</p>
                            </Upload.Dragger>
                        </div>
                        <Form
                            form={demoForm}
                            layout="vertical"
                            initialValues={{ title: "夜雨镜头" }}
                            onFinish={(values) => message.success(`表单校验通过：${values.title}`)}
                        >
                            <Form.Item name="title" label="镜头名称" rules={[{ required: true, whitespace: true, message: "请填写镜头名称" }]}>
                                <Input placeholder="例如：雨夜开场" />
                            </Form.Item>
                            <Form.Item name="link" label="参考链接（可选）" rules={[{ type: "url", message: "请输入有效链接" }]}>
                                <Input placeholder="https://example.com" />
                            </Form.Item>
                            <Button variant="primary" size="sm" htmlType="submit">校验提交</Button>
                        </Form>
                    </div>
                </section>
            </div>
        </div>
    );
}
