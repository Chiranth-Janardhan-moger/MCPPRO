import { LucideIcon } from "lucide-react"

export interface HeaderLink {
  href: string
  label: string
  icon?: LucideIcon
  description?: string
}

export interface HeaderConfig {
  brand: {
    title: string
    icon: string
  }
  navigationLinks: HeaderLink[]
}

export const headerConfig: HeaderConfig = {
  brand: {
    title: "MCPPro",
    icon: "/logo.svg"
  },
  navigationLinks: [
    { href: "/#features", label: "Features" },
    { href: "/#architecture", label: "Architecture" },
    { href: "/about", label: "About" },
    { href: "/mcp", label: "MCP Hub" },
    { href: "/chat", label: "Chat" }
  ]
}