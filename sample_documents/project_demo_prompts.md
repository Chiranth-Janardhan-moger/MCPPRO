# Demo Prompts for Live Presentation

Upload the other three `.md` files in this folder into MCPPro Chat (or Admin Knowledge Base) before presenting.

## 1. Direct Fast-Path (0 ms Router)
- Prompt: `Explain binary search in Python`
- Expected route: `DIRECT` (no tool calls)

## 2. Single-Document RAG
- Prompt: `According to my documents, how many annual leave days do employees get and what is the carryover limit?`
- Expected route: `RAG` -> **24 days**, **10 days** carryover

## 3. Multi-Document / Multi-Hop RAG
- Prompt: `Compare the HR reimbursement approval SLA and the Severity 1 backup RPO and RTO from my uploaded documents.`
- Expected route: `RAG` -> HR SLA **5 business days**, Backup **RPO 15 minutes / RTO 1 hour**

## 4. Permission-Gated Local Weather
- Prompt: `What is the weather today here and compare to the last 7 days?`
- Expected route: `ONLINE` (`local-weather-fast-path`, asks for location permission)

## 5. Online Web Search
- Prompt: `What are the latest news headlines about AI today?`
- Expected route: `ONLINE` (`tavilySearch`)

## 6. Chart Generation
- Prompt: `Create a bar chart comparing RPO target (15 min), RTO target (60 min), and Sev-1 acknowledgment SLA (15 min).`
- Expected tool: `generateChart`
