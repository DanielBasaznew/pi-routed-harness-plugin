import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type Scope = "ordinary" | "sensitive" | "unknown";
const pathTools = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const recursiveTools = new Set(["grep", "find", "ls"]);

export function validPath(value: unknown): value is string {
  return typeof value === "string" && !/[\\:\x00-\x1f\x7f]/.test(value)
    && value.split("/").every((part) => part.trim() === part && part !== "" && part !== "." && part !== "..");
}

function contains(root: string, path: string): boolean {
  const prefix = root.toLowerCase();
  const child = path.toLowerCase();
  return child === prefix || child.startsWith(prefix + "/");
}

/**
 * True when the prefix names a directory anywhere on the path: `payments` matches `payments/x`, `src/payments/x` and
 * `services/api/payments`. Whole segments only, so `author/x` does not match `auth`.
 */
export function containsSegments(prefix: string, path: string): boolean {
  const wanted = prefix.toLowerCase().split("/");
  const parts = path.toLowerCase().split("/");
  for (let start = 0; start + wanted.length <= parts.length; start++) {
    if (wanted.every((segment, offset) => parts[start + offset] === segment)) return true;
  }
  return false;
}

export function classifyScope(paths: readonly string[] | null, prefixes: readonly string[]): Scope {
  if (!paths?.length || !paths.every(validPath)) return "unknown";
  return paths.some((path) => prefixes.some((prefix) => containsSegments(prefix, path))) ? "sensitive" : "ordinary";
}

export function classifyConfinedScope(
  paths: readonly string[] | null,
  prefixes: readonly string[],
  directoryRoots: readonly string[] = [],
): Scope {
  if (!paths?.length || !paths.every(validPath) || !directoryRoots.every(validPath)) return "unknown";
  const hasSensitive = paths.some((path) => prefixes.some((prefix) => containsSegments(prefix, path)))
    || directoryRoots.some((root) => prefixes.some((prefix) => containsSegments(prefix, root) || contains(root, prefix)));
  return hasSensitive ? "sensitive" : "ordinary";
}

/** The fixed integration probe may read only the workspace README. */
export function isProbeRead(tool: string, input: Record<string, unknown>, cwd: string): boolean {
  if (tool !== "read" || typeof input.path !== "string") return false;
  const absolute = resolve(cwd, input.path);
  if (absolute !== resolve(cwd, "README.md")) return false;
  try {
    return realpathSync(absolute) === resolve(realpathSync(cwd), "README.md");
  } catch {
    return false;
  }
}

/** Real path of `path`, resolving the nearest existing ancestor when the target does not exist. Null on any other failure. */
function canonicalPath(path: string): string | null {
  const missing: string[] = [];
  let probe = path;
  for (let depth = 0; depth < 64; depth++) {
    try {
      return join(realpathSync(probe), ...missing.reverse());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return null;
      const parent = dirname(probe);
      if (parent === probe) return null;
      missing.push(basename(probe));
      probe = parent;
    }
  }
  return null;
}

export class ScopeTracker {
  private scope: Scope;
  private observedActions = 0;
  private opaqueActions = 0;
  private prefixes: readonly string[];
  private confinedPaths: readonly string[] | null;

  constructor(prefixes: readonly string[], confinedPaths: readonly string[] | null = null) {
    this.prefixes = prefixes;
    this.confinedPaths = confinedPaths;
    this.scope = classifyScope(confinedPaths, prefixes);
  }

  observe(tool: string, input: Record<string, unknown>, cwd: string): void {
    this.observedActions++;
    if (!pathTools.has(tool) || typeof input.path !== "string" || !input.path.trim()) {
      this.markUnknown();
      return;
    }
    const absolute = resolve(cwd, input.path);
    const lexical = relative(cwd, absolute).split(sep).join("/");
    const coversSensitive = (path: string) => this.prefixes.some((prefix) =>
      containsSegments(prefix, path) || (recursiveTools.has(tool) && contains(path, prefix)));
    if (validPath(lexical) && coversSensitive(lexical)) this.scope = "sensitive";
    try {
      const real = canonicalPath(absolute);
      if (real === null) { this.markUnknown(); return; }
      const canonical = relative(realpathSync(cwd), real).split(sep).join("/");
      if (isAbsolute(canonical) || !validPath(canonical)) {
        this.markUnknown();
      } else if (coversSensitive(canonical)) {
        this.scope = "sensitive";
      } else if (this.confinedPaths && !this.confinedPaths.some((path) => contains(path, lexical) && contains(path, canonical))) {
        this.markUnknown();
      }
    } catch {
      this.markUnknown();
    }
  }

  observeVerified(paths: readonly string[] | null): void {
    this.observedActions++;
    const classification = classifyScope(paths, this.prefixes);
    if (classification === "sensitive") this.scope = "sensitive";
    else if (classification === "unknown") this.markUnknown();
    else if (this.scope !== "sensitive" && this.opaqueActions === 0) this.scope = "ordinary";
  }

  private markUnknown(): void {
    this.opaqueActions++;
    if (this.scope !== "sensitive") this.scope = "unknown";
  }

  snapshot() {
    return { classification: this.scope, observedActions: this.observedActions, opaqueActions: this.opaqueActions };
  }
}
