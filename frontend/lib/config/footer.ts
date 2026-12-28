export interface FooterLink {
  href: string
  label: string
}

export interface FooterSection {
  title: string
  links: FooterLink[]
}

export interface FooterConfig {
  brand: {
    title: string
    description: string
  }
  sections: FooterSection[]
  copyright: string
}

export const footerConfig: FooterConfig = {
  brand: {
    title: "MCPPRO",
    description: "Model Context Protocol & frontier AI orchestration platform."
  },
  sections: [
    {
      title: "Platform",
      links: [
        { href: "/chat", label: "Chat Studio" },
        { href: "/mcp", label: "MCP Hub" },
        { href: "/about", label: "About" }
      ]
    },
    {
      title: "Models",
      links: [
        { href: "/chat", label: "Anthropic Claude 3.7" },
        { href: "/chat", label: "OpenAI GPT-4o & o3" },
        { href: "/chat", label: "Google Gemini 3.6 Flash" },
        { href: "/chat", label: "Groq LPU (Llama 3.3)" }
      ]
    },
    {
      title: "Architecture",
      links: [
        { href: "/#features", label: "Platform Features" },
        { href: "/#architecture", label: "System Flow" },
        { href: "/about", label: "Semantic Vector RAG" },
        { href: "/mcp", label: "Model Context Protocol" }
      ]
    },
    {
      title: "Open Source",
      links: [
        { href: "https://github.com/Chiranth-Janardhan-moger/MCPPRO", label: "GitHub Repository" },
        { href: "https://github.com/Chiranth-Janardhan-moger/MCPPRO#readme", label: "Documentation" }
      ]
    }
  ],
  copyright: `© ${new Date().getFullYear()} MCPPRO. All rights reserved.`
}
