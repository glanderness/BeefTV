import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ColorPicker } from "../src/components/ui/base/color-picker";
import { Form } from "../src/components/ui/base/form";
import { createFormInstance } from "../src/components/ui/base/form/form-store";
import { Upload, UPLOAD_LIST_IGNORE } from "../src/components/ui/base/upload";

describe("Celadon Wave 4B primitives", () => {
    test("ColorPicker renders accessible trigger with normalized swatch color", () => {
        const html = renderToStaticMarkup(
            createElement(ColorPicker, { value: "#ABC", size: "small", "aria-label": "画布背景色" }),
        );
        expect(html).toContain('data-slot="color-picker-trigger"');
        expect(html).toContain('data-size="small"');
        expect(html).toContain('aria-label="画布背景色"');
        expect(html).toContain("#aabbcc");

        const disabledHtml = renderToStaticMarkup(createElement(ColorPicker, { value: "#123456", disabled: true }));
        expect(disabledHtml).toContain("disabled");
    });

    test("Upload renders dragger, LIST_IGNORE export, disabled state, and file list", () => {
        expect(Upload.LIST_IGNORE).toBe(UPLOAD_LIST_IGNORE);
        const html = renderToStaticMarkup(
            createElement(
                Upload.Dragger,
                {
                    id: "demo-upload",
                    accept: ".zip",
                    disabled: true,
                    "aria-required": "true",
                    fileList: [{ uid: "u1", name: "pack.zip" }],
                },
                "拖入文件",
            ),
        );
        expect(html).toContain('data-slot="upload-dragger"');
        expect(html).toContain('data-disabled="true"');
        expect(html).toContain('id="demo-upload"');
        expect(html).toContain('aria-required="true"');
        expect(html).toContain('accept=".zip"');
        expect(html).toContain("pack.zip");
        expect(html).toContain('aria-label="移除 pack.zip"');
    });

    test("Form binds labels, initialValues, errors, aria attributes, and Form.List items", () => {
        function DemoForm() {
            const [form] = Form.useForm<{ name: string; items: Array<{ label: string }> }>();
            form.setFields([{ name: "name", errors: ["名称不能为空"] }]);
            return createElement(
                Form,
                {
                    form,
                    name: "demo",
                    initialValues: { name: "初始名", items: [{ label: "第一项" }] },
                },
                createElement(
                    Form.Item,
                    { name: "name", label: "名称", rules: [{ required: true, message: "必填" }] },
                    createElement("input", { type: "text" }),
                ),
                createElement(Form.List, { name: "items" }, (fields) =>
                    createElement(
                        "div",
                        null,
                        fields.map((field) =>
                            createElement(
                                Form.Item,
                                { key: field.key, name: [field.name, "label"], label: `条目 ${field.name + 1}` },
                                createElement("input", { type: "text" }),
                            ),
                        ),
                    ),
                ),
            );
        }

        const html = renderToStaticMarkup(createElement(DemoForm));
        expect(html).toContain('data-slot="form"');
        expect(html).toContain('for="demo_name"');
        expect(html).toContain('id="demo_name"');
        expect(html).toContain('aria-required="true"');
        expect(html).toContain('aria-invalid="true"');
        expect(html).toContain('aria-describedby="demo_name_explain"');
        expect(html).toContain('role="alert"');
        expect(html).toContain("名称不能为空");
        expect(html).toContain('value="第一项"');
    });

    test("FormStore validates required, whitespace, url, array min, max, and custom async rules", async () => {
        const store = createFormInstance<{
            title: string;
            url: string;
            tags: string[];
            note: string;
        }>();
        store.initInitialValues({ title: "   ", url: "ftp://bad", tags: [], note: "abcdef" });
        store.registerField({ path: ["title"], rules: [{ required: true, whitespace: true, message: "不能为空白" }], getControlId: () => "t" });
        store.registerField({ path: ["url"], rules: [{ type: "url", message: "无效链接" }], getControlId: () => "u" });
        store.registerField({ path: ["tags"], rules: [{ required: true, type: "array", min: 1, message: "至少选一项" }], getControlId: () => "g" });
        store.registerField({
            path: ["note"],
            rules: [
                { max: 4, message: "最多4字" },
                {
                    validator: async (_, value) => {
                        if (value === "bad") throw new Error("自定义错误");
                    },
                },
            ],
            getControlId: () => "n",
        });

        let caught: { errorFields: Array<{ name: Array<string | number>; errors: string[] }> } | null = null;
        try {
            await store.validateFields();
        } catch (err) {
            caught = err as typeof caught;
        }
        expect(caught?.errorFields.map((f) => [f.name[0], f.errors[0]])).toEqual([
            ["title", "不能为空白"],
            ["url", "无效链接"],
            ["tags", "至少选一项"],
            ["note", "最多4字"],
        ]);

        store.setFieldsValue({ title: "好", url: "https://beeftv.cn", tags: ["a"], note: "bad" });
        let customCaught: { errorFields: Array<{ name: Array<string | number>; errors: string[] }> } | null = null;
        try {
            await store.validateFields();
        } catch (err) {
            customCaught = err as typeof customCaught;
        }
        expect(customCaught?.errorFields).toEqual([{ name: ["note"], errors: ["自定义错误"] }]);

        const changedEvents: Array<unknown> = [];
        store.setCallbacks({ onValuesChange: (changed) => changedEvents.push(changed) });
        store.updateFromUserInput("note", "ok");
        expect(changedEvents).toEqual([{ note: "ok" }]);
        expect(store.getFieldErrors("note")).toEqual([]);
        const values = await store.validateFields();
        expect(values).toEqual({ title: "好", url: "https://beeftv.cn", tags: ["a"], note: "ok" });

        store.resetFields(["title"]);
        expect(store.getFieldValue("title")).toBe("   ");
        expect(store.getFieldValue("url")).toBe("https://beeftv.cn");
        store.resetFields();
        expect(store.getFieldValue("url")).toBe("ftp://bad");
    });

    test("FormStore preserves File/Blob instances, shifts Form.List errors cleanly, and keeps unset text inputs controlled", async () => {
        const sampleFile = new File(["hello"], "coffee.zip", { type: "application/zip" });
        const store = createFormInstance<{
            files: Array<{ originFileObj: File }>;
            media: Array<{ url: string }>;
        }>();
        store.updateFromUserInput("files", [{ originFileObj: sampleFile }]);
        const snapshot = store.getFieldsValue(true);
        expect(snapshot.files[0]!.originFileObj).toBeInstanceOf(File);
        expect(snapshot.files[0]!.originFileObj.name).toBe("coffee.zip");

        const validated = await store.validateFields();
        expect(validated.files[0]!.originFileObj).toBeInstanceOf(File);
        expect(validated.files[0]!.originFileObj.name).toBe("coffee.zip");

        store.setFields([
            { name: ["media", 0, "url"], errors: ["row 0 err"] },
            { name: ["media", 1, "url"], errors: ["row 1 err"] },
        ]);
        const removeRow0Map = new Map<number, number>([[1, 0]]);
        store.updateListFromUserInput("media", [{ url: "b" }], removeRow0Map);
        expect(store.getFieldErrors(["media", 0, "url"])).toEqual(["row 1 err"]);
        expect(store.getFieldErrors(["media", 1, "url"])).toEqual([]);

        const insertAt0Map = new Map<number, number>([[0, 1]]);
        store.updateListFromUserInput("media", [{ url: "new" }, { url: "b" }], insertAt0Map);
        expect(store.getFieldErrors(["media", 0, "url"])).toEqual([]);
        expect(store.getFieldErrors(["media", 1, "url"])).toEqual(["row 1 err"]);

        function UnsetTextForm() {
            const [form] = Form.useForm<{ title?: string; agree?: boolean }>();
            return createElement(
                Form,
                { form, name: "unset" },
                createElement(
                    Form.Item,
                    { name: "title", label: "标题" },
                    createElement("input", { type: "text" }),
                ),
            );
        }
        const html = renderToStaticMarkup(createElement(UnsetTextForm));
        expect(html).toContain('value=""');
    });
});
