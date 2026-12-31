import { lazy, Suspense, useEffect, useLayoutEffect, type ReactNode } from "react";
import { Navigate, Outlet, useLoaderData, useLocation, useNavigate, useParams, type LoaderFunctionArgs } from "react-router";

import { fadeWorkspaceContent, workspaceMotionReduced } from "@/hooks/use-workspace-switch-fade";
import { appPathnameFrom, createWorkspaceRouter } from "@/lib/app-routing";
import "@/lib/plugins/builtin";
import { syncActiveClientPlugins } from "@/lib/plugins/plugin-client-loader";
import { setPluginHostNavigator } from "@/lib/plugins/plugin-host-runtime";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { FullScreenLoader, WorkspaceRouteLoader } from "@/components/ui/aceternity/full-screen-loader";
import { loadAssetsPage, loadCanvasPage, loadCanvasProjectPage, loadCreatePage, loadPluginsPage, loadSettingsPage, loadSkillsPage, workspaceRouteLoader } from "@/lib/workspace-route-modules";
import { CanvasRefreshShell } from "@/pages/canvas/canvas-refresh-shell";
import RouteErrorPage from "@/pages/route-error";
import { t } from "@/i18n";

const AssetsPage = lazy(loadAssetsPage);
const CanvasPage = lazy(loadCanvasPage);
const CanvasProjectPage = lazy(loadCanvasProjectPage);
const CreatePage = lazy(loadCreatePage);
const NotFound = lazy(() => import("@/pages/not-found"));
function LegacyPluginsLink() {
    const { search } = useLocation();
    const discover = new URLSearchParams(search).get("tab") === "discover";
    return <Navigate replace to={discover ? "/skills?tab=plugins" : "/skills?tab=installed-plugins"} />;
}
const SettingsPage = lazy(loadSettingsPage);
const SkillsPage = lazy(loadSkillsPage);
const UserLayout = lazy(() => import("@/layouts/user-layout"));
const loadFeatureGuard = () => import("@/components/workspace/require-feature").then((module) => ({ default: module.RequireFeature }));
const RequireFeature = lazy(loadFeatureGuard);

function deferred(element: ReactNode) {
    return <Suspense fallback={<WorkspaceRouteLoader />}>{element}</Suspense>;
}

function fullScreenDeferred(element: ReactNode) {
    return <Suspense fallback={<FullScreenLoader label={t("common.workspaceOpeningTitle")} detail={t("common.workspaceOpeningDetail")} />}>{element}</Suspense>;
}

function WorkspaceFallback() {
    const { pathname } = useLocation();
    return pathname.startsWith("/canvas/") ? <CanvasRefreshShell /> : <FullScreenLoader label={t("common.workspaceOpeningTitle")} detail={t("common.workspaceOpeningDetail")} />;
}

function WorkspaceLayout() {
    const finish = useLoaderData<typeof prepareWorkspaceEntry>();
    useLayoutEffect(() => { finish?.(); }, [finish]);
    const navigate = useNavigate();
    useEffect(() => {
        setPluginHostNavigator((targetPath) => {
            void navigate(targetPath);
        });
        return () => {
            setPluginHostNavigator(null);
        };
    }, [navigate]);
    return <Suspense fallback={<WorkspaceFallback />}><UserLayout><Outlet /></UserLayout></Suspense>;
}

function LegacyProjectRedirectRoute() {
    const { projectId } = useParams();
    return <Navigate to={projectId ? `/canvas/${projectId}` : "/canvas"} replace />;
}

function PluginHostPageRoute() {
    const { pluginId = "", "*": subpath = "" } = useParams();
    useEffect(() => {
        syncActiveClientPlugins();
    }, [pluginId]);
    const pageEntries = usePluginSlot("app.page");
    const normalizedSubpath = subpath.replace(/^\/+|\/+$/g, "");
    const matched =
        pageEntries.find(
            (entry) =>
                entry.pluginId === pluginId &&
                (entry.payload.path || "").replace(/^\/+|\/+$/g, "") === normalizedSubpath,
        ) ?? pageEntries.find((entry) => entry.pluginId === pluginId);

    if (!matched) {
        return deferred(<NotFound />);
    }
    const PageComp = matched.payload.component;
    return deferred(<PageComp pluginId={pluginId} subpath={normalizedSubpath} />);
}

/**
 * DEV 专用实验室路由。
 *
 * lazy(() => import(...)) 写在函数体内，而不是模块顶层常量：
 * 生产构建时 import.meta.env.DEV 被替换为 false，本函数随之不可达，
 * 摇树会连同其中的动态 import 一起删除，实验室代码不进入生产依赖图。
 * 若把 lazy 提到模块顶层，动态 import 会被静态分析成真实 chunk 并打进 dist。
 */
function devRoutes() {
    const AssistantPanelLab = lazy(() => import("@/pages/dev/assistant-panel-lab"));
    const CeladonUiShowcase = lazy(() => import("@/pages/dev/celadon-ui-showcase"));
    return [
        { path: "/dev/assistant-panel", element: fullScreenDeferred(<AssistantPanelLab />), errorElement: <RouteErrorPage /> },
        { path: "/dev/celadon-ui-showcase", element: fullScreenDeferred(<CeladonUiShowcase />), errorElement: <RouteErrorPage /> },
    ];
}

// Keep the current page interactive while the next module loads. Only the
// final React commit belongs inside the browser's snapshot interval.
async function prepareWorkspaceEntry({ request }: LoaderFunctionArgs): Promise<null | (() => void)> {
    const path = appPathnameFrom(request.url);
    // Legacy links redirect to a real page. Capture just that destination.
    if (/^\/(?:projects?\/[^/]+|plugins\/eagle|skills\/reference|p\/eagle-asset-connector)(?:\/|$)/.test(path)) return null;
    const load = workspaceRouteLoader(path);
    const pluginPage = path.startsWith("/p/");
    if (!load && !pluginPage) return null;

    await Promise.all([load?.(), pluginPage || load === loadPluginsPage ? loadFeatureGuard() : null]);
    if (request.signal.aborted || !router.state.initialized
        || workspaceMotionReduced()) return null;

    const previous = workspaceRouteLoader(appPathnameFrom(router.state.location.pathname));
    if (load && load === previous && load !== loadCanvasProjectPage) return null;

    if (typeof document.startViewTransition !== "function" || !CSS.supports("selector(:active-view-transition)")) {
        return () => {
            fadeWorkspaceContent(document.querySelector(".app-workspace-stage"));
        };
    }

    return new Promise(resolve => {
        const transition = document.startViewTransition(() => new Promise<void>(committed => {
            // Release the router after capture and the browser after React commits.
            // A superseded navigation or a render error must never freeze the page.
            const timeout = window.setTimeout(() => finish(), 500);
            const finish = () => {
                window.clearTimeout(timeout);
                request.signal.removeEventListener("abort", finish);
                committed();
            };
            if (request.signal.aborted) finish();
            else request.signal.addEventListener("abort", finish, { once: true });
            resolve(finish);
        }));
        void transition.ready.catch(() => undefined);
    });
}

export const router = createWorkspaceRouter([
    ...(import.meta.env.DEV ? devRoutes() : []),
    {
        element: <WorkspaceLayout />,
        loader: prepareWorkspaceEntry,
        shouldRevalidate: ({ currentUrl, nextUrl }) => currentUrl.pathname !== nextUrl.pathname,
        hydrateFallbackElement: <WorkspaceFallback />,
        errorElement: <RouteErrorPage />,
        children: [
            { path: "/", element: deferred(<CreatePage />) },
            { path: "/home", element: <Navigate to="/" replace /> },
            { path: "/create", element: deferred(<CreatePage />) },
            { path: "/launch", element: deferred(<CreatePage />) },
            {
                path: "/tasks",
                // 独立任务页已下线，保留旧链接重定向回首页避免 404。
                element: <Navigate to="/" replace />,
            },
            { path: "/assets", element: deferred(<AssetsPage />) },
            { path: "/studio/drama", element: <Navigate to="/project" replace /> },
            { path: "/studio/drama/:projectId", element: <Navigate to="/project" replace /> },
            { path: "/skills", element: deferred(<SkillsPage />) },
            { path: "/skill", element: <Navigate to="/skills" replace /> },
            { path: "/skills/reference", element: <Navigate to="/" replace /> },
            {
                path: "/plugins",
                element: deferred(<RequireFeature feature="pluginCenterEnabled"><LegacyPluginsLink /></RequireFeature>),
            },
            {
                path: "/plugins/eagle",
                element: <Navigate to="/p/beeftv-plugin-eagle-asset-connector" replace />,
            },
            {
                path: "/p/eagle-asset-connector",
                element: <Navigate to="/p/beeftv-plugin-eagle-asset-connector" replace />,
            },
            {
                path: "/p/:pluginId",
                element: deferred(<RequireFeature feature="pluginCenterEnabled"><PluginHostPageRoute /></RequireFeature>),
            },
            {
                path: "/p/:pluginId/*",
                element: deferred(<RequireFeature feature="pluginCenterEnabled"><PluginHostPageRoute /></RequireFeature>),
            },
            { path: "/settings", element: deferred(<SettingsPage />) },
            { path: "/agents", element: <Navigate to="/settings?section=mcp" replace /> },
            {
                path: "/projects",
                element: deferred(<CanvasPage />),
            },
            // LibTV 使用单数 `/project` 作为项目库入口；直接渲染本地项目库，
            // 保留原始 URL，避免像素复刻时出现一次重定向造成的布局/加载闪烁。
            {
                path: "/project",
                element: deferred(<CanvasPage />),
            },
            { path: "/projects/:projectId", element: <LegacyProjectRedirectRoute /> },
            { path: "/projects/:projectId/*", element: <LegacyProjectRedirectRoute /> },
            { path: "/project/:projectId", element: <LegacyProjectRedirectRoute /> },
            { path: "/project/:projectId/*", element: <LegacyProjectRedirectRoute /> },
            { path: "/canvas", element: deferred(<CanvasPage />) },
            {
                path: "/canvas/:id",
                element: (
                    <Suspense fallback={<CanvasRefreshShell />}>
                        <CanvasProjectPage />
                    </Suspense>
                ),
            },
        ],
    },
    { path: "*", element: fullScreenDeferred(<NotFound />) },
]);
