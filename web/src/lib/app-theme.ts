import type { ThemeConfig } from "antd";
import { theme as antdTheme } from "antd";

import { getSkinAntOverrides, normalizeSkinID } from "@/lib/skin-themes";
import { resolveCanvasControlMetrics } from "@/lib/ui-theme";
import { workspacePalette } from "@/lib/workspace-palette";
import { workspaceControlMetrics } from "@/lib/workspace-control-metrics";

// 主操作、普通选择和开关是不同交互语义，必须各自维护成对的背景/前景色。
const statusColors = {
    light: {
        success: "#16a34a",
        warning: "#d97706",
        danger: "#cf2525",
        dangerHover: "#b91c1c",
        dangerActive: "#991b1b",
        dangerForeground: "#ffffff",
        info: "#2563eb",
    },
    dark: {
        success: "#4ade80",
        warning: "#fbbf24",
        danger: "#f87171",
        dangerHover: "#fca5a5",
        dangerActive: "#ef4444",
        dangerForeground: "#2b0808",
        info: "#60a5fa",
    },
};

export function getAntThemeConfig(dark: boolean, skinID: unknown = "classic"): ThemeConfig {
    const ui = dark ? workspacePalette.dark : workspacePalette.light;
    const baseColor = {
        ...(dark ? statusColors.dark : statusColors.light),
        solidBg: ui.ink, solidHoverBg: ui.actionHover, solidActiveBg: ui.actionPressed, solidFg: ui.inverse,
        checkBg: ui.ink, checkHoverBg: ui.actionHover, checkActiveBg: ui.actionPressed, checkFg: ui.inverse,
        switchCheckedBg: ui.ink, switchCheckedHoverBg: ui.actionHover, switchCheckedHandle: ui.inverse,
        switchOffBg: ui.edge, switchOffHoverBg: ui.focus, switchOffHandle: workspacePalette.light.panel,
        selectedBg: ui.selected, selectedHoverBg: ui.pressed, selectedActiveBg: ui.pressed, selectedFg: ui.ink,
        controlSurface: ui.control, controlBorder: ui.edge, controlFocus: ui.focus,
        controlDisabledBg: ui.selected, controlDisabledFg: ui.muted,
        menuText: ui.ink,
        selectActiveBg: ui.hover, selectSelectedBg: ui.selected, selectText: ui.ink,
        tableSelectedBg: ui.selected, tableSelectedHoverBg: ui.pressed,
    };
    const skin = getSkinAntOverrides(skinID, dark ? "dark" : "light");
    const metrics = resolveCanvasControlMetrics(skin);
    const color = {
        ...baseColor,
        solidBg: skin.primary || baseColor.solidBg,
        solidHoverBg: skin.primaryHover || baseColor.solidHoverBg,
        solidActiveBg: skin.primaryActive || baseColor.solidActiveBg,
        solidFg: skin.primaryForeground || baseColor.solidFg,
        checkBg: skin.primary || baseColor.checkBg,
        checkHoverBg: skin.primaryHover || baseColor.checkHoverBg,
        checkActiveBg: skin.primaryActive || baseColor.checkActiveBg,
        checkFg: skin.primaryForeground || baseColor.checkFg,
        switchCheckedBg: skin.switchChecked || baseColor.switchCheckedBg,
        switchCheckedHoverBg: skin.switchCheckedHover || baseColor.switchCheckedHoverBg,
        switchCheckedHandle: skin.switchCheckedHandle || baseColor.switchCheckedHandle,
        selectedBg: skin.selected || baseColor.selectedBg,
        selectedHoverBg: skin.selectedHover || baseColor.selectedHoverBg,
        selectedActiveBg: skin.selectedActive || baseColor.selectedActiveBg,
        selectedFg: skin.selectedForeground || baseColor.selectedFg,
        controlBorder: skin.controlBorder || baseColor.controlBorder,
        controlFocus: skin.controlFocus || baseColor.controlFocus,
        menuText: skin.menuForeground || baseColor.menuText,
        selectActiveBg: skin.selected || baseColor.selectActiveBg,
        selectSelectedBg: skin.selectedHover || baseColor.selectSelectedBg,
        selectText: skin.selectedForeground || baseColor.selectText,
        tableSelectedBg: skin.selected || baseColor.tableSelectedBg,
        tableSelectedHoverBg: skin.selectedHover || baseColor.tableSelectedHoverBg,
        controlSurface: skin.controlSurface || baseColor.controlSurface,
        controlDisabledBg: skin.controlDisabledBackground || baseColor.controlDisabledBg,
        controlDisabledFg: skin.controlDisabledForeground || baseColor.controlDisabledFg,
        switchOffBg: skin.switchUnchecked || baseColor.switchOffBg,
        switchOffHoverBg: skin.switchUncheckedHover || baseColor.switchOffHoverBg,
        switchOffHandle: skin.switchUncheckedHandle || baseColor.switchOffHandle,
        success: skin.success || baseColor.success,
        warning: skin.warning || baseColor.warning,
        danger: skin.danger || baseColor.danger,
        dangerHover: skin.dangerHover || baseColor.dangerHover,
        dangerActive: skin.dangerActive || baseColor.dangerActive,
        dangerForeground: skin.dangerForeground || baseColor.dangerForeground,
        info: skin.info || baseColor.info,
    };
    // 浮层背景必须不透明（0.96 会透出下层内容）；与侧栏切换器等自定义浮层的实底背景保持一致
    const elevatedBackground = skin.elevatedBackground || ui.control;
    const subtleBackground = skin.subtleBackground || ui.control;
    const interactiveBorder = skin.controlBorder || ui.edge;
    // 信息提示使用独立的浅色/深色表面，不能复用主操作的纯黑/纯白色；
    // 否则 Ant Design 会根据 colorInfo 生成近似纯黑的浅色主题背景，造成文字对比度失效。
    const infoBackground = ui.control;
    const infoBackgroundHover = ui.hover;
    const infoBorder = ui.edge;
    const infoAccent = color.info;
    // 黑白主题使用边框表达焦点，避免输入控件周围出现蓝紫色光圈。
    const focusShadow = "none";

    return {
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        cssVar: { key: `infinite-canvas-${normalizeSkinID(skinID)}-${dark ? "dark" : "light"}` },
        token: {
            colorPrimary: color.solidBg,
            colorPrimaryHover: color.solidHoverBg,
            colorPrimaryActive: color.solidActiveBg,
            colorPrimaryBg: color.selectedBg,
            colorPrimaryBgHover: color.selectedHoverBg,
            colorInfoBg: skin.selected || infoBackground,
            colorInfoBgHover: skin.selectedHover || infoBackgroundHover,
            colorInfoBorder: infoBorder,
            colorInfoBorderHover: infoBorder,
            colorInfo: infoAccent,
            colorInfoHover: ui.actionHover,
            colorInfoActive: ui.actionPressed,
            colorInfoTextHover: ui.ink,
            colorInfoText: ui.body,
            colorInfoTextActive: ui.ink,
            colorLink: color.solidBg,
            colorLinkHover: color.solidHoverBg,
            colorLinkActive: color.solidActiveBg,
            colorTextLightSolid: color.solidFg,
            colorText: skin.text || ui.ink,
            colorTextSecondary: skin.textMuted || ui.body,
            colorIcon: skin.icon || ui.muted,
            colorIconHover: skin.iconHover || ui.ink,
            colorSuccess: color.success,
            colorWarning: color.warning,
            colorError: color.danger,
            colorErrorHover: color.dangerHover,
            colorErrorActive: color.dangerActive,
            colorErrorText: color.danger,
            colorErrorTextHover: color.dangerHover,
            colorErrorTextActive: color.dangerActive,
            colorBgElevated: elevatedBackground,
            colorBgContainer: skin.controlSurface || ui.panel,
            colorTextTertiary: skin.textMuted || ui.muted,
            colorBorder: interactiveBorder,
            colorBorderSecondary: ui.line,
            boxShadowSecondary:
                skin.shadowStyle === "none" ? "none" : skin.shadowStyle === "strong" ? (dark ? "0 28px 84px rgba(0, 0, 0, 0.68)" : "0 26px 72px rgba(15, 23, 42, 0.22)") : dark ? "0 24px 72px rgba(0, 0, 0, 0.48)" : "0 22px 64px rgba(15, 23, 42, 0.14)",
            borderRadius: metrics.borderRadius,
            borderRadiusLG: metrics.cardRadius,
            borderRadiusSM: metrics.borderRadiusSM,
            lineWidth: skin.borderWidth || 1,
            controlHeight: metrics.height,
            controlHeightLG: metrics.heightLarge,
            controlHeightSM: metrics.heightSmall,
            fontSize: 13,
            fontSizeSM: 12,
            motionDurationFast: `${skin.motionFast ?? 120}ms`,
            motionDurationMid: `${skin.motionNormal ?? 180}ms`,
            motionDurationSlow: `${Math.max(skin.motionNormal ?? 180, 240)}ms`,
        },
        components: {
            Tag: {
                defaultBg: skin.subtleBackground || color.selectedBg,
                defaultColor: skin.text || color.selectedFg,
            },
            Slider: {
                railBg: dark ? "rgba(255, 255, 255, 0.16)" : "rgba(17, 17, 17, 0.12)",
                railHoverBg: dark ? "rgba(255, 255, 255, 0.24)" : "rgba(17, 17, 17, 0.18)",
                trackBg: color.solidBg,
                trackHoverBg: color.solidHoverBg,
                handleColor: color.solidBg,
                handleActiveColor: color.solidHoverBg,
                dotActiveBorderColor: color.solidBg,
                handleActiveOutlineColor: color.controlFocus,
            },
            Button: {
                primaryShadow: "none",
                dangerShadow: "none",
                dangerColor: color.dangerForeground,
                fontWeight: metrics.buttonFontWeight,
                borderRadius: metrics.buttonRadius,
                paddingInline: 14,
                paddingInlineLG: 16,
                paddingInlineSM: 10,
                colorPrimary: "var(--btn-solid-bg)",
                colorPrimaryHover: "var(--btn-solid-hover-bg)",
                colorPrimaryActive: "var(--btn-solid-active-bg)",
                primaryColor: "var(--btn-solid-fg)",
                defaultBg: skin.controlSurface || "transparent",
                defaultColor: color.selectedFg,
                defaultBorderColor: color.controlBorder,
                defaultHoverBg: skin.controlHover || color.selectedBg,
                defaultHoverColor: color.selectedFg,
                defaultHoverBorderColor: color.controlBorder,
                defaultActiveBg: skin.controlActive || color.selectedHoverBg,
                defaultActiveColor: color.selectedFg,
                defaultActiveBorderColor: color.controlBorder,
            },
            Input: {
                borderRadius: metrics.inputRadius,
                paddingInline: 11,
                activeBg: skin.controlSurface || elevatedBackground,
                hoverBg: skin.controlHover || elevatedBackground,
                activeBorderColor: interactiveBorder,
                hoverBorderColor: interactiveBorder,
                activeShadow: focusShadow,
            },
            InputNumber: {
                borderRadius: metrics.inputRadius,
                activeBg: skin.controlSurface || elevatedBackground,
                hoverBg: skin.controlHover || elevatedBackground,
                activeBorderColor: interactiveBorder,
                hoverBorderColor: interactiveBorder,
                activeShadow: focusShadow,
            },
            Switch: {
                handleBg: color.switchOffHandle,
                handleShadow: dark ? "0 1px 4px rgba(0, 0, 0, 0.42)" : "0 1px 2px rgba(0, 0, 0, 0.2)",
                colorPrimary: color.switchCheckedBg,
                colorPrimaryActive: color.switchCheckedBg,
                colorPrimaryHover: color.switchCheckedHoverBg,
                colorTextQuaternary: color.switchOffBg,
                colorTextTertiary: color.switchOffHoverBg,
                controlOutline: color.controlFocus,
            },
            Checkbox: {
                colorWhite: color.checkFg,
                borderRadiusSM: metrics.checkboxRadius,
                colorBgContainer: color.controlSurface,
                colorBgContainerDisabled: color.controlDisabledBg,
                colorBorder: color.controlBorder,
                colorPrimary: color.checkBg,
                colorPrimaryActive: color.checkActiveBg,
                colorPrimaryHover: color.checkHoverBg,
                controlOutline: color.controlFocus,
            },
            Radio: {
                radioSize: 16,
                dotSize: 6,
                buttonBg: color.controlSurface,
                buttonCheckedBg: color.selectedBg,
                buttonCheckedBgDisabled: color.controlDisabledBg,
                buttonCheckedColorDisabled: color.controlDisabledFg,
                buttonSolidCheckedColor: color.checkFg,
                buttonSolidCheckedActiveBg: color.checkActiveBg,
                buttonSolidCheckedBg: color.checkBg,
                buttonSolidCheckedHoverBg: color.checkHoverBg,
                colorBgContainer: color.controlSurface,
                colorBgContainerDisabled: color.controlDisabledBg,
                colorBorder: color.controlBorder,
                colorPrimary: color.checkBg,
                colorPrimaryActive: color.checkActiveBg,
                colorPrimaryHover: color.checkHoverBg,
                controlOutline: color.controlFocus,
            },
            Menu: {
                itemBorderRadius: metrics.menuRadius,
                subMenuItemBorderRadius: metrics.menuRadius,
                itemHeight: 40,
                itemMarginBlock: 2,
                itemActiveBg: skin.menuBackground || ui.pressed,
                itemHoverBg: skin.menuBackground || ui.hover,
                itemSelectedBg: skin.menuBackground || ui.selected,
                itemSelectedColor: color.menuText,
                darkItemHoverBg: workspacePalette.dark.hover,
                darkItemSelectedBg: workspacePalette.dark.selected,
                darkItemSelectedColor: workspacePalette.dark.ink,
            },
            Select: {
                borderRadius: metrics.inputRadius,
                selectorBg: elevatedBackground,
                optionHeight: 34,
                optionPadding: "7px 10px",
                multipleItemHeight: 26,
                activeBorderColor: interactiveBorder,
                hoverBorderColor: interactiveBorder,
                activeOutlineColor: "transparent",
                optionActiveBg: color.selectActiveBg,
                optionSelectedBg: color.selectSelectedBg,
                optionSelectedColor: color.selectText,
            },
            Table: {
                // 固定列会覆盖滚动内容，表头与行状态都必须使用实底色。
                colorBgContainer: elevatedBackground,
                headerBg: skin.subtleBackground || ui.control,
                headerColor: skin.textMuted || ui.body,
                headerBorderRadius: 0,
                rowHoverBg: skin.controlHover || ui.hover,
                borderColor: skin.controlBorder || ui.line,
                cellPaddingBlockMD: 13,
                cellPaddingInlineMD: 14,
                rowSelectedBg: color.tableSelectedBg,
                rowSelectedHoverBg: color.tableSelectedHoverBg,
            },
            Pagination: {
                itemBg: "transparent",
                itemLinkBg: "transparent",
                itemActiveBg: color.solidBg,
                itemActiveColor: color.solidFg,
                itemActiveColorHover: color.solidFg,
            },
            Segmented: {
                borderRadius: metrics.inputRadius,
                trackBg: subtleBackground,
                trackPadding: 3,
                itemColor: color.controlDisabledFg,
                itemHoverColor: color.selectedFg,
                itemHoverBg: color.selectedBg,
                itemActiveBg: color.selectedActiveBg,
                itemSelectedBg: color.selectedBg,
                itemSelectedColor: color.selectedFg,
            },
            Modal: {
                borderRadiusLG: metrics.overlayRadius,
                headerBg: "transparent",
                contentBg: skin.elevatedBackground || ui.panel,
                footerBg: "transparent",
                titleFontSize: 16,
            },
            Form: {
                itemMarginBottom: 18,
                labelFontSize: 12,
                verticalLabelPadding: "0 0 6px",
            },
            Dropdown: {
                paddingBlock: 6,
            },
            Skeleton: {
                gradientFromColor: ui.control,
                gradientToColor: ui.selected,
            },
            Card: {
                borderRadiusLG: metrics.cardRadius,
                headerBg: "transparent",
                headerFontSize: 15,
                bodyPadding: 18,
            },
            Message: {
                contentBg: elevatedBackground,
                contentPadding: "10px 18px",
                zIndexPopup: 2000,
            },
            Notification: {
                colorBgElevated: elevatedBackground,
                zIndexPopup: 2000,
            },
            Tooltip: {
                colorBgSpotlight: elevatedBackground,
                colorTextLightSolid: color.selectedFg,
            },
            Popover: {
                colorBgElevated: elevatedBackground,
            },
        },
    };
}

/**
 * 管理后台使用更高密度的控件节奏；只在 AdminShell 内挂载，避免改变创作端的视觉契约。
 */
/** 用户端与后台共享业务控件，但使用独立的产品尺寸和柔和表面。 */
export function getWorkspaceAntThemeConfig(): ThemeConfig {
    return {
        token: {
            borderRadius: workspaceControlMetrics.radius.normal, borderRadiusLG: workspaceControlMetrics.radius.card, borderRadiusSM: workspaceControlMetrics.radius.small,
            controlHeight: workspaceControlMetrics.height.normal, controlHeightSM: workspaceControlMetrics.height.small, controlHeightLG: workspaceControlMetrics.height.large,
            motionDurationFast: "0.12s", motionDurationMid: "0.18s", motionDurationSlow: "0.36s",
            motionEaseInOut: "cubic-bezier(0.16, 1, 0.3, 1)",
            motionEaseOut: "cubic-bezier(0.16, 1, 0.3, 1)",
        },
        components: {
            Button: {
                borderRadius: workspaceControlMetrics.radius.normal, borderRadiusSM: workspaceControlMetrics.radius.small, borderRadiusLG: workspaceControlMetrics.radius.large, fontWeight: workspaceControlMetrics.buttonWeight,
                colorPrimary: "var(--user-action-bg)", colorPrimaryHover: "var(--user-action-bg-hover)",
                colorPrimaryActive: "var(--user-action-bg-active)", primaryColor: "var(--user-action-foreground)",
                defaultBg: "var(--user-surface-muted)", defaultColor: "var(--user-ink)", defaultBorderColor: "transparent",
                defaultHoverBg: "var(--user-surface-hover)", defaultHoverColor: "var(--user-ink)", defaultHoverBorderColor: "transparent",
                defaultActiveBg: "var(--user-control-pressed)", defaultActiveColor: "var(--user-ink)", defaultActiveBorderColor: "transparent",
                defaultShadow: "none", primaryShadow: "none", dangerShadow: "none",
                paddingInline: workspaceControlMetrics.buttonPadding.normal, paddingInlineSM: workspaceControlMetrics.buttonPadding.small,
            },
            Input: { borderRadius: workspaceControlMetrics.radius.normal, activeShadow: "0 0 0 2px var(--user-accent-soft)", paddingInline: workspaceControlMetrics.inputPadding },
            Select: { borderRadius: workspaceControlMetrics.radius.normal, optionSelectedBg: "var(--user-accent-soft)", optionSelectedColor: "var(--user-ink)", optionActiveBg: "var(--user-surface-hover)", optionHeight: 34, optionPadding: "7px 10px" },
            Dropdown: { borderRadiusLG: workspaceControlMetrics.overlayRadius.dropdown, controlItemBgHover: "var(--user-surface-hover)", paddingBlock: 6 },
            Modal: { borderRadiusLG: workspaceControlMetrics.overlayRadius.modal },
            Popconfirm: { borderRadiusLG: workspaceControlMetrics.overlayRadius.popconfirm },
            Message: { borderRadiusLG: workspaceControlMetrics.overlayRadius.message, contentPadding: "10px 18px", zIndexPopup: 2000 },
            Notification: { borderRadiusLG: workspaceControlMetrics.overlayRadius.notification, zIndexPopup: 2000 },
            Tooltip: { borderRadius: workspaceControlMetrics.overlayRadius.tooltip },
        },
    };
}

export function getAdminAntThemeConfig(dark: boolean, skinID: unknown = "classic"): ThemeConfig {
    const base = getAntThemeConfig(dark, skinID);
    const mutedForeground = dark ? workspacePalette.dark.muted : workspacePalette.light.muted;

    return {
        ...base,
        token: {
            ...base.token,
            colorBgContainer: "var(--color-surface)",
            colorBorder: "var(--color-border)",
            fontFamily: "var(--font-sans)",
            padding: 12,
            paddingSM: 8,
            fontSize: 13,
        },
        components: {
            ...base.components,
            Card: {
                ...base.components?.Card,
                boxShadow: "none",
                boxShadowTertiary: "none",
            },
            Drawer: {
                ...base.components?.Drawer,
                colorBgElevated: "var(--color-surface)",
            },
            Form: {
                ...base.components?.Form,
                itemMarginBottom: 16,
            },
            Menu: {
                ...base.components?.Menu,
                itemHeight: 34,
                itemSelectedBg: "transparent",
            },
            Table: {
                ...base.components?.Table,
                cellPaddingBlock: 8,
                cellPaddingBlockMD: 8,
                cellPaddingBlockSM: 6,
                cellPaddingInline: 12,
                cellPaddingInlineMD: 12,
                cellPaddingInlineSM: 8,
                headerBg: "transparent",
                headerColor: mutedForeground,
                headerSplitColor: "transparent",
                borderColor: "var(--color-border)",
            },
        },
    };
}
