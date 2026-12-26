import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Progress } from "../src/components/ui/base/progress";
import { QRCode } from "../src/components/ui/base/qr-code";
import { Radio } from "../src/components/ui/base/radio";
import { Skeleton } from "../src/components/ui/base/skeleton";
import { Slider } from "../src/components/ui/base/slider";
import { Spin } from "../src/components/ui/base/spin";
import { Table } from "../src/components/ui/base/table";
import { Tabs } from "../src/components/ui/base/tabs";
import { Tag } from "../src/components/ui/base/tag";

describe("Celadon Wave 4A primitives SSR & structure", () => {
    test("Skeleton renders active title and paragraph rows", () => {
        const html = renderToStaticMarkup(<Skeleton active title={{ width: "50%" }} paragraph={{ rows: 3 }} />);
        expect(html).toContain('data-slot="skeleton"');
        expect(html).toContain('data-active="true"');
        expect(html).toContain('width:50%');
        expect(html.match(/data-slot="skeleton-row"/g)?.length).toBe(3);
    });

    test("Spin renders standalone and nested tip modes", () => {
        const standalone = renderToStaticMarkup(<Spin size="small" />);
        expect(standalone).toContain('data-size="small"');
        expect(standalone).toContain('role="status"');

        const nested = renderToStaticMarkup(<Spin tip="正在加载"><div className="body" /></Spin>);
        expect(nested).toContain('data-slot="spin-nested"');
        expect(nested).toContain("正在加载");
    });

    test("Tag supports color, bordered=false, and filled variant", () => {
        const html = renderToStaticMarkup(<Tag color="blue" bordered={false}>Blue</Tag>);
        expect(html).toContain('data-slot="tag"');
        expect(html).toContain('data-color="blue"');
        expect(html).toContain('data-bordered="false"');

        const filled = renderToStaticMarkup(<Tag variant="filled">Filled</Tag>);
        expect(filled).toContain('data-variant="filled"');
        expect(filled).toContain('data-bordered="false"');
    });

    test("Slider exposes range role, aria label, and formatted valuetext", () => {
        const html = renderToStaticMarkup(
            <Slider
                min={0}
                max={100}
                value={40}
                ariaLabelForHandle="音量"
                ariaValueTextFormatterForHandle={(v) => `${v}%`}
            />,
        );
        expect(html).toContain('type="range"');
        expect(html).toContain('aria-label="音量"');
        expect(html).toContain('aria-valuenow="40"');
        expect(html).toContain('aria-valuetext="40%"');
    });

    test("Progress clamps percent and renders custom format", () => {
        const html = renderToStaticMarkup(<Progress percent={140} status="active" format={() => "完成"} />);
        expect(html).toContain('aria-valuenow="100"');
        expect(html).toContain('width:100%');
        expect(html).toContain("完成");
    });

    test("Tabs renders tablist, ink-bar, and forceRender panels", () => {
        const html = renderToStaticMarkup(
            <Tabs
                activeKey="b"
                items={[
                    { key: "a", label: "甲", forceRender: true, children: <span>内容A</span> },
                    { key: "b", label: "乙", children: <span>内容B</span> },
                ]}
            />,
        );
        expect(html).toContain('role="tablist"');
        expect(html).toContain('data-slot="tabs-ink-bar"');
        expect(html).toContain("内容A");
        expect(html).toContain("内容B");
    });

    test("Radio.Group renders solid block button group", () => {
        const html = renderToStaticMarkup(
            <Radio.Group
                block
                optionType="button"
                buttonStyle="solid"
                value="new"
                options={[
                    { value: "new", label: "新建" },
                    { value: "old", label: "已有" },
                ]}
            />,
        );
        expect(html).toContain('role="radiogroup"');
        expect(html).toContain('data-block="true"');
        expect(html).toContain('data-button-style="solid"');
        expect(html).toContain('data-checked="true"');
    });

    test("QRCode renders SVG with zero padding when bordered=false", () => {
        const html = renderToStaticMarkup(<QRCode value="https://beeftv.cn" size={184} bordered={false} />);
        expect(html).toContain("<svg");
        expect(html).toContain('data-bordered="false"');
        expect(html).toContain("padding:0");
    });

    test("Table renders sticky header, fixed columns, and selection checkboxes", () => {
        const html = renderToStaticMarkup(
            <Table
                rowKey="id"
                sticky
                bordered
                dataSource={[{ id: "1", name: "镜头1" }]}
                rowSelection={{ selectedRowKeys: ["1"], onChange: () => {} }}
                columns={[
                    { title: "名称", dataIndex: "name", key: "name", fixed: "left", width: 120 },
                ]}
            />,
        );
        expect(html).toContain('data-slot="table-head"');
        expect(html).toContain('data-fixed="left"');
        expect(html).toContain('type="checkbox"');
        expect(html).toContain('data-selected="true"');
    });

    test("Tag.CheckableTag is keyboard focusable and Radio.Group forwards Form.Item a11y props", () => {
        const tagHtml = renderToStaticMarkup(<Tag.CheckableTag checked={false}>筛选</Tag.CheckableTag>);
        expect(tagHtml).toContain('role="checkbox"');
        expect(tagHtml).toContain('tabindex="0"');

        const radioHtml = renderToStaticMarkup(
            <Radio.Group id="pub-target" aria-required="true" aria-invalid="true" options={["a", "b"]} />,
        );
        expect(radioHtml).toContain('id="pub-target"');
        expect(radioHtml).toContain('aria-required="true"');
        expect(radioHtml).toContain('aria-invalid="true"');
    });
});
