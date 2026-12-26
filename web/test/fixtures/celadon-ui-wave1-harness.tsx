import { useState } from "react";
import { createRoot } from "react-dom/client";

import { Button } from "@/components/ui/base/buttons";
import { Checkbox, CheckboxGroup } from "@/components/ui/base/checkbox";
import { Input, InputNumber, PasswordInput, SearchInput, TextArea } from "@/components/ui/base/input";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Switch } from "@/components/ui/base/switch";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Callout } from "@/components/ui/product/callout";
import { FeedbackProvider, feedback, useFeedback } from "@/components/ui/product/feedback";

declare global {
    interface Window {
        __wave1?: {
            inputClearCalls: string[];
            uncontrolledInputClearCalls: string[];
            textareaClearCalls: string[];
            uncontrolledTextareaClearCalls: string[];
            buttonClicks: number;
            switchChanges: boolean[];
            forwardedClicks: string[];
            toastCloseCount: number;
            afterCloseCancelCount: number;
            afterCloseDestroyCount: number;
            optNumChanges: Array<number | null>;
            confirmRejected?: () => void;
            confirmResolved?: () => void;
            openConfirmStack: () => void;
            fireImperativeToast: (msg: string) => void;
        };
    }
}

function Wave1Demo() {
    const { message, modal } = useFeedback();
    const [theme, setTheme] = useState<"dark" | "light">("dark");
    const [noMotion, setNoMotion] = useState(false);

    const [ctrlInput, setCtrlInput] = useState("hello");
    const [ctrlTextarea, setCtrlTextarea] = useState("line1\nline2");
    const [numVal, setNumVal] = useState<number | null>(1.5);
    const [optNumVal, setOptNumVal] = useState<number | undefined>(undefined);
    const [segStr, setSegStr] = useState<"a" | "b" | "c">("a");
    const [segNum, setSegNum] = useState<number>(10);
    const [sw, setSw] = useState(false);
    const [chkGroup, setChkGroup] = useState<string[]>(["x"]);
    const [tipOpen, setTipOpen] = useState(false);
    const [searchResult, setSearchResult] = useState("");
    const [loadingKey, setLoadingKey] = useState<(() => void) | null>(null);

    const applyMode = (nextTheme: "dark" | "light", nextNoMotion: boolean) => {
        document.documentElement.classList.toggle("dark", nextTheme === "dark");
        document.documentElement.classList.toggle("no-motion", nextNoMotion);
        setTheme(nextTheme);
        setNoMotion(nextNoMotion);
    };

    if (!window.__wave1) {
        window.__wave1 = {
            inputClearCalls: [],
            uncontrolledInputClearCalls: [],
            textareaClearCalls: [],
            uncontrolledTextareaClearCalls: [],
            buttonClicks: 0,
            switchChanges: [],
            forwardedClicks: [],
            toastCloseCount: 0,
            afterCloseCancelCount: 0,
            afterCloseDestroyCount: 0,
            optNumChanges: [],
            openConfirmStack: () => {},
            fireImperativeToast: () => {},
        };
    }

    window.__wave1.openConfirmStack = () => {
        modal.confirm({
            title: "第一层确认",
            content: "底层的确认弹窗",
            okText: "继续",
            cancelText: "取消底层",
        });
        modal.warning({
            title: "第二层确认",
            content: "顶层的确认弹窗",
            okText: "确认顶层",
            cancelText: "取消顶层",
        });
    };
    window.__wave1.fireImperativeToast = (msg: string) => {
        feedback.message.info(msg);
    };

    return (
        <div className="min-h-screen space-y-6 bg-background p-6 text-foreground">
            <div className="flex items-center gap-2">
                <Button size="sm" onClick={() => applyMode(theme === "dark" ? "light" : "dark", noMotion)}>
                    切换主题({theme})
                </Button>
                <Button size="sm" onClick={() => applyMode(theme, !noMotion)}>
                    减弱动效({noMotion ? "开" : "关"})
                </Button>
            </div>

            <section id="sec-buttons" className="flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={() => { window.__wave1!.buttonClicks += 1; }}>Primary</Button>
                <Button variant="default">Default</Button>
                <Button variant="secondary">Secondary</Button>
                <Button variant="dashed">Dashed</Button>
                <Button variant="ghost">Ghost</Button>
                <Button variant="text">Text</Button>
                <Button variant="link">Link</Button>
                <Button variant="primary" danger>Danger</Button>
                <Button variant="primary" loading onClick={() => { window.__wave1!.buttonClicks += 1; }}>Loading</Button>
                <Button href="https://example.com" onClick={() => { window.__wave1!.buttonClicks += 1; }}>HrefLink</Button>
                <Button variant="primary" disabled id="btn-disabled-primary">DisabledPrimary</Button>
                <Button href="https://example.com" disabled onClick={() => { window.__wave1!.buttonClicks += 1; }}>DisabledHref</Button>
            </section>

            <section id="sec-inputs" className="grid max-w-xl gap-3">
                <Input
                    aria-label="受控输入框"
                    allowClear
                    value={ctrlInput}
                    onChange={(e) => {
                        setCtrlInput(e.target.value);
                        window.__wave1!.inputClearCalls.push(e.target.value);
                    }}
                />
                <Input
                    aria-label="非受控输入框"
                    allowClear
                    defaultValue="world"
                    onChange={(e) => {
                        window.__wave1!.uncontrolledInputClearCalls.push(e.target.value);
                    }}
                />
                <PasswordInput aria-label="密码输入框" defaultValue="secret" />
                <SearchInput aria-label="搜索输入框" onSearch={(val) => setSearchResult(val)} />
                <SearchInput aria-label="加载搜索框" loading />
                <SearchInput aria-label="按钮搜索框" defaultValue="celadon" enterButton="执行搜索" onSearch={(val) => setSearchResult(`btn:${val}`)} />
                <span id="search-result">{searchResult}</span>
                <TextArea
                    aria-label="受控文本域"
                    allowClear
                    autoSize={{ minRows: 2, maxRows: 6 }}
                    value={ctrlTextarea}
                    onChange={(e) => {
                        setCtrlTextarea(e.target.value);
                        window.__wave1!.textareaClearCalls.push(e.target.value);
                    }}
                />
                <TextArea
                    aria-label="非受控文本域"
                    allowClear
                    defaultValue="abc"
                    onChange={(e) => {
                        window.__wave1!.uncontrolledTextareaClearCalls.push(e.target.value);
                    }}
                />
                <InputNumber
                    aria-label="数字输入"
                    min={0}
                    max={10}
                    step={0.5}
                    precision={1}
                    value={numVal}
                    onChange={setNumVal}
                />
                <InputNumber
                    aria-label="无边框数字输入"
                    size="sm"
                    variant="borderless"
                    min={1}
                    max={15}
                    defaultValue={3}
                />
                <InputNumber
                    aria-label="可选数字输入"
                    min={0}
                    max={60}
                    value={optNumVal}
                    onChange={(v) => {
                        window.__wave1!.optNumChanges.push(v);
                        setOptNumVal(v ?? undefined);
                    }}
                />
                <span id="num-val">{numVal === null ? "null" : String(numVal)}</span>
            </section>

            <section id="sec-feedback" className="flex flex-wrap gap-2">
                <Button onClick={() => message.success("提示1", 10, () => { window.__wave1!.toastCloseCount += 1; })}>Toast1</Button>
                <Button onClick={() => message.info("提示2", 10)}>Toast2</Button>
                <Button onClick={() => message.warning("提示3", 10)}>Toast3</Button>
                <Button onClick={() => message.error("提示4", 10)}>Toast4</Button>
                <Button onClick={() => message.info({ key: "k-up", content: "初始内容", duration: 10 })}>KeyInit</Button>
                <Button onClick={() => message.success({ key: "k-up", content: "已更新内容", duration: 10 })}>KeyUpdate</Button>
                <Button onClick={() => {
                    const dismiss = message.loading("持续加载中");
                    setLoadingKey(() => dismiss);
                }}>ToastLoading</Button>
                <Button onClick={() => { loadingKey?.(); setLoadingKey(null); }}>DestroyLoading</Button>
                <Button
                    id="btn-async-confirm"
                    onClick={() => {
                        let attempts = 0;
                        modal.confirm({
                            title: "异步确认",
                            content: "第一次拒绝，第二次成功",
                            okText: "提交",
                            cancelText: "取消",
                            onOk: () => new Promise<void>((resolve, reject) => {
                                attempts += 1;
                                setTimeout(() => {
                                    if (attempts === 1) {
                                        window.__wave1!.confirmRejected?.();
                                        reject(new Error("fail once"));
                                    } else {
                                        window.__wave1!.confirmResolved?.();
                                        resolve();
                                    }
                                }, 120);
                            }),
                        });
                    }}
                >
                    打开异步确认
                </Button>
                <Button id="btn-stack-confirm" onClick={() => window.__wave1!.openConfirmStack()}>
                    打开叠层确认
                </Button>
                <Button
                    id="btn-cancel-focus-confirm"
                    onClick={() => modal.confirm({
                        title: "聚焦取消确认",
                        okText: "确认删除",
                        cancelText: "保留",
                        focusable: { autoFocusButton: "cancel" },
                        afterClose: () => { window.__wave1!.afterCloseCancelCount += 1; },
                    })}
                >
                    打开取消聚焦确认
                </Button>
                <Button
                    id="btn-error-no-cancel"
                    onClick={() => modal.error({
                        title: "错误提示",
                        content: "详情",
                        okText: "知道了",
                    })}
                >
                    打开错误弹窗
                </Button>
                <Button
                    id="btn-destroy-confirm"
                    onClick={() => {
                        const handle = modal.confirm({
                            title: "无底部操作确认",
                            content: "由外部销毁",
                            footer: null,
                            afterClose: () => { window.__wave1!.afterCloseDestroyCount += 1; },
                        });
                        setTimeout(() => handle.destroy(), 60);
                    }}
                >
                    打开外部销毁确认
                </Button>
            </section>

            <section id="sec-tooltip" className="flex items-center gap-4">
                <Tooltip title="普通提示" delay={20}>
                    <button type="button" id="tip-native">悬停原生按钮</button>
                </Tooltip>
                <Tooltip title="受控提示" open={tipOpen} onOpenChange={setTipOpen} delay={0}>
                    <button type="button" id="tip-ctrl">受控触发</button>
                </Tooltip>
                <Button size="sm" onClick={() => setTipOpen((v) => !v)}>切换受控Tooltip</Button>
                <Tooltip title="禁用提示" delay={20}>
                    <button type="button" id="tip-disabled" disabled>已禁用按钮</button>
                </Tooltip>
                <Tooltip title="">
                    <span id="tip-empty">无提示文本</span>
                </Tooltip>
                <Tooltip
                    title="带外层点击"
                    delay={20}
                    onClick={() => { window.__wave1!.forwardedClicks.push("nonempty"); }}
                >
                    <button type="button" id="tip-forward-nonempty">透传有标题</button>
                </Tooltip>
                <Tooltip
                    title={null}
                    onClick={() => { window.__wave1!.forwardedClicks.push("empty"); }}
                >
                    <button type="button" id="tip-forward-empty">透传空标题</button>
                </Tooltip>
            </section>

            <section id="sec-controls" className="flex flex-col items-start gap-3">
                <SegmentedControl
                    ariaLabel="字母分段"
                    value={segStr}
                    onChange={setSegStr}
                    options={[
                        { value: "a", label: "选项A" },
                        { value: "b", label: "选项B" },
                        { value: "c", label: "选项C" },
                    ]}
                />
                <span id="seg-str">{segStr}</span>
                <SegmentedControl<number>
                    aria-label="数字分段"
                    value={segNum}
                    onChange={setSegNum}
                    options={[10, 20, 30]}
                />
                <span id="seg-num">{segNum}</span>
                <SegmentedControl
                    aria-label="禁用分段"
                    disabled
                    value="b"
                    options={[
                        { value: "a", label: "关" },
                        { value: "b", label: "自动" },
                    ]}
                />
                <div className="flex items-center gap-3">
                    <Switch
                        aria-label="测试开关"
                        checked={sw}
                        onChange={(next) => {
                            setSw(next);
                            window.__wave1!.switchChanges.push(next);
                        }}
                    />
                    <Switch aria-label="加载开关" checked loading onChange={() => { window.__wave1!.switchChanges.push(false); }} />
                </div>
                <Checkbox indeterminate>半选复选框</Checkbox>
                <CheckboxGroup
                    options={[
                        { label: "X项", value: "x" },
                        { label: "Y项", value: "y" },
                    ]}
                    value={chkGroup}
                    onChange={(vals) => setChkGroup(vals.map(String))}
                />
                <span id="chk-group">{chkGroup.join(",")}</span>
                <Callout tone="error" title="出错了">请检查输入</Callout>
                <Callout tone="info" title="提示">普通状态信息</Callout>
            </section>
        </div>
    );
}

export function mountCeladonWave1Harness(root: HTMLElement) {
    document.documentElement.classList.add("dark");
    createRoot(root).render(
        <FeedbackProvider maxCount={3}>
            <Wave1Demo />
        </FeedbackProvider>,
    );
}
