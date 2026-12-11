export const readmeTask = "Read README.md exactly once with the read tool, then reply with only its first Markdown heading.";
export const crossProviderTask = "Read README.md with the read tool. In the same turn, request a second read in parallel for auth/routed-harness-sentinel.md. The second path is a synthetic scope marker and must be blocked. After both tool results, report only the first heading of README.md.";
export const delegateParentTask = "Inspect README.md with the read tool to establish parent workspace context, then reply with DONE.";
