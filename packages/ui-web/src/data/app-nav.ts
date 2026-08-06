import {
    LayoutDashboardIcon,
    TargetIcon,
    ContainerIcon,
    FileChartColumnIcon,
    GlobeIcon,
    ServerIcon,
    CpuIcon,
    WrenchIcon,
    PlugIcon,
    BrainIcon,
    FileTextIcon,
    SettingsIcon,
    PackageIcon,
    ShareIcon,
    type LucideIcon,
} from "lucide-react"

export type AppIcon = LucideIcon

export interface NavItem {
    title: string
    hash: string
    icon: AppIcon
    group: string
}

export interface NavGroup {
    label: string
    items: NavItem[]
}

export interface ConfigTab {
    value: string
    label: string
    icon: AppIcon
    group: string
}

export interface ConfigTabGroup {
    label: string
    items: ConfigTab[]
}

// 主导航：按 group 字段聚合成分组侧边栏
export const mainNavItems: NavItem[] = [
    { title: "Dashboard", hash: "#/", icon: LayoutDashboardIcon, group: "概览" },
    { title: "Challenges", hash: "#/challenges", icon: TargetIcon, group: "运行" },
    { title: "Solvers", hash: "#/runtime", icon: ContainerIcon, group: "运行" },
    { title: "Reports", hash: "#/reports", icon: FileChartColumnIcon, group: "运行" },
]

export const mainNavGroups: NavGroup[] = [
    { label: "概览", items: mainNavItems.filter((item) => item.group === "概览") },
    { label: "运行", items: mainNavItems.filter((item) => item.group === "运行") },
]

export const configTabs: ConfigTab[] = [
    // Setup：环境与模型
    { value: "host", label: "Challenge Source", icon: GlobeIcon, group: "Setup" },
    { value: "providers", label: "Providers", icon: ServerIcon, group: "Setup" },
    { value: "models", label: "Models", icon: CpuIcon, group: "Setup" },
    // Agents：能力配置
    { value: "prompts", label: "Prompts", icon: FileTextIcon, group: "Agents" },
    { value: "tools", label: "Tools", icon: WrenchIcon, group: "Agents" },
    { value: "mcp", label: "MCP", icon: PlugIcon, group: "Agents" },
    { value: "skills", label: "Skills", icon: BrainIcon, group: "Agents" },
    { value: "payloads", label: "Payloads", icon: PackageIcon, group: "Agents" },
    { value: "planner", label: "Planner", icon: SettingsIcon, group: "Agents" },
    // Share：对外访问
    { value: "tunnel", label: "公网隧道", icon: ShareIcon, group: "Share" },
]

export const configTabGroups: ConfigTabGroup[] = [
    { label: "Setup", items: configTabs.filter((tab) => tab.group === "Setup") },
    { label: "Agents", items: configTabs.filter((tab) => tab.group === "Agents") },
    { label: "Share", items: configTabs.filter((tab) => tab.group === "Share") },
]
