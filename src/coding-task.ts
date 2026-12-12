import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import type { Writable } from "node:stream";
import {
  closeSync, constants, fchmodSync, fstatSync, lstatSync, type Stats, mkdtempSync, mkdirSync, openSync, opendirSync, renameSync,
  readFileSync, readSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { classifyConfinedScope, containsSegments, validPath } from "./scope.ts";
import { harborTestSeccomp } from "./harbor-test-seccomp.ts";

const maxFileBytes = 64 * 1024;
const maxBatchReads = 16;
const maxBatchReadBytes = maxFileBytes;
const maxTestDiagnosticChars = 1800;
const maxTestOutputPageLines = 200;
const maxTestFailureReports = 32;
const maxFailedTestLabels = 64;
/** A single test run is capped so one hung run cannot consume the whole task deadline. */
const minTestRunMs = 60_000;
const maxSnapshotFileBytes = 2 * 1024 * 1024;
const maxSnapshotBytes = 32 * 1024 * 1024;
const maxEntries = 8192;
const maxAuditEntries = 200_000;
const maxResults = 100;
const denied = "Coding task file access denied.";
const protectedPart = /^(?:\.|.*(?:verif|secret|credential|token|password|private[-_]?key|api[-_]?key)|auth(?:[-_.]|$)|(?:verifiers?|node_modules|__pycache__|site-packages|venv)$|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx)$)/i;
const safePath = (path: unknown): path is string =>
  validPath(path) && path.length <= 1024 && !isAbsolute(path)
  && !path.split("/").some((part) => part.length > 255 || protectedPart.test(part));
export const codingTools = ["task_read", "task_read_many", "task_edit", "task_test", "task_test_output", "task_list", "task_search", "task_patch", "task_delegate"];
export const localCodingApi = "routed-harness-local-coding";

export type FailurePhase =
  | "pre_edit_reproduction"
  | "post_edit_repair_failure"
  | "repeated_no_progress"
  | "newly_introduced_regression"
  | "environment_failure"
  | "genuine_recovery";

export type ScopeAudit = { result: "ordinary" | "sensitive" | "unknown"; entries: number; matched: string[]; basis?: string };
export type CodingToolFailureCategory = "policy_rejected" | "validation_error" | "execution_failed" | "runtime_limit";
export type CodingToolOutcome = {
  category: CodingToolFailureCategory | "passed";
  tool: "task_read" | "task_read_many" | "task_edit" | "task_list" | "task_search" | "task_patch" | "task_test" | "task_test_output" | "task_delegate";
  executed: boolean;
  testName?: string;
  exitCode?: number | null;
  failureId?: string;
  workspaceRevision?: number;
  failureFingerprint?: string;
  failedTests?: readonly string[];
  phase?: FailurePhase;
};

export class CodingToolError extends Error {
  readonly outcome: CodingToolOutcome;
  readonly observedPaths?: readonly string[] | null;

  constructor(message: string, outcome: CodingToolOutcome, observedPaths?: readonly string[] | null) {
    super(message);
    this.outcome = outcome;
    this.observedPaths = observedPaths;
  }
}

type NamedTest = { runner: "node" | "python" | "pytest"; path: string; include?: string[]; pythonPath?: string[] };
type PythonRuntime = { executable: string; stdlib: string; packages?: string; libraries: string[] };
type Change =
  | { path: string; create: string }
  | { path: string; oldText: string; newText: string }
  | { path: string; startLine: number; endLine: number; newText: string; expectedRevision?: number; expectedSha256?: string };

function fileDigest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}
type Manifest = {
  verifiedScope?: "ordinary";
  read: string[];
  edit: string[];
  repository?: { readRoots: string[]; editRoots: string[] };
  tests: Record<string, string | NamedTest>;
  pythonRuntime?: PythonRuntime;
  nodePackages?: string;
  deadlineMs: number;
  maxTurns: number;
};

const within = (path: string, root: string) => path === root || path.startsWith(root + "/");
const validPaths = (paths: unknown): paths is string[] =>
  Array.isArray(paths) && paths.length <= 128 && paths.every(safePath);
const testArgs = (test: string | NamedTest): NamedTest => typeof test === "string"
  ? { runner: "node", path: test }
  : test;

function runtimeDirectory(root: string, path: string, name: string): string {
  if (typeof path !== "string" || !isAbsolute(path) || basename(path) !== name) throw new Error(denied);
  const real = realpathSync(path);
  const overlaps = (base: string, target: string) => {
    const difference = relative(base, target);
    return difference !== ".." && !difference.startsWith(".." + sep) && !isAbsolute(difference);
  };
  if (basename(real) !== name || !lstatSync(real).isDirectory() || overlaps(root, real) || overlaps(real, root)) {
    throw new Error(denied);
  }
  return real;
}

function pythonRuntime(root: string, runtime: PythonRuntime): PythonRuntime {
  const checked = (path: string, pattern: RegExp, directory: boolean): string => {
    if (typeof path !== "string" || !isAbsolute(path) || !pattern.test(basename(path))) throw new Error(denied);
    const real = realpathSync(path);
    if (directory && !pattern.test(basename(real))) throw new Error(denied);
    const enclosed = (base: string, target: string) => {
      const path = relative(base, target);
      return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
    };
    if (enclosed(root, real) || (directory && enclosed(real, root))) throw new Error(denied);
    const stat = lstatSync(real);
    if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error(denied);
    return real;
  };
  if (!Array.isArray(runtime.libraries) || !runtime.libraries.length || runtime.libraries.length > 64) throw new Error(denied);
  const executable = checked(runtime.executable, /^python3(?:\.\d+)?$/, false);
  const stdlib = checked(runtime.stdlib, /^python3\.\d+$/, true);
  const packages = runtime.packages && checked(runtime.packages, /^site-packages$/, true);
  const systemLibrary = (path: string) => /^\/(?:usr\/)?lib(?:64)?\//.test(path);
  const libraryRoot = dirname(stdlib);
  const libraries = runtime.libraries.map((path) => {
    if (!isAbsolute(path) || !validPath(path.slice(1))) throw new Error(denied);
    const real = checked(path, /\.so(?:\.[\w.-]+)?$/, false);
    if (systemLibrary(path) && systemLibrary(real)) return path;
    if (dirname(path) === libraryRoot && dirname(real) === libraryRoot) return path;
    throw new Error(denied);
  });
  if (basename(stdlib) !== basename(executable)) throw new Error(denied);
  return { executable, stdlib, packages, libraries };
}

type ReadRequest = { path: string; start?: number; end?: number };
type FailureReport = { testName: string; exitCode: number; lines: string[] };

export function summarizeTestFailure(failureId: string, testName: string, exitCode: number, output: string) {
  const normalized = output.replace(/\r\n?/g, "\n").trimEnd();
  const lines = normalized ? normalized.split("\n") : [];
  const summary: { total?: number; passed?: number; failed?: number; skipped?: number } = {};
  const failedTests: string[] = [];
  const seenFailed = new Set<string>();
  let failedTestsTruncated = false;
  const addFailedTest = (label: string) => {
    // pytest appends the assertion message after " - ". A changed message is not a different test.
    const trimmed = label.trim().replace(/\s+-\s+.*$/, "").slice(0, 160);
    if (!trimmed || seenFailed.has(trimmed)) return;
    if (failedTests.length >= maxFailedTestLabels) { failedTestsTruncated = true; return; }
    seenFailed.add(trimmed);
    failedTests.push(trimmed);
  };

  const priority: string[] = [];
  const fallback: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) continue;

    const tapCount = trimmed.match(/^#\s+(tests|pass|fail|skipped)\s+(\d+)$/);
    if (tapCount) {
      const value = Number.parseInt(tapCount[2]!, 10);
      if (tapCount[1] === "tests") summary.total = value;
      else if (tapCount[1] === "pass") summary.passed = value;
      else if (tapCount[1] === "fail") summary.failed = value;
      else if (tapCount[1] === "skipped") summary.skipped = value;
    }
    const pytestBanner = trimmed.match(/^=+\s*(.+?)\s+in\s+[\d.]+s\s*=+$/);
    if (pytestBanner) {
      for (const match of pytestBanner[1]!.matchAll(/(\d+)\s+(failed|passed|skipped|errors?)/g)) {
        const value = Number.parseInt(match[1]!, 10);
        const kind = match[2]!;
        if (kind === "passed") summary.passed = value;
        else if (kind === "skipped") summary.skipped = value;
        else summary.failed = (summary.failed ?? 0) + value;
      }
    }
    const unittestRan = trimmed.match(/^Ran\s+(\d+)\s+tests?\s+in\b/);
    if (unittestRan) summary.total = Number.parseInt(unittestRan[1]!, 10);

    const tapCross = trimmed.match(/^✖\s+(.+)$/);
    if (tapCross) addFailedTest(tapCross[1]!);
    const tapNotOk = trimmed.match(/^not ok \d+\s*-\s*(.+)$/);
    if (tapNotOk) addFailedTest(tapNotOk[1]!);
    const pyFail = trimmed.match(/^(?:FAILED|ERROR)\s+(.+)$/);
    if (pyFail) addFailedTest(pyFail[1]!);
    const unittestFail = trimmed.match(/^(?:FAIL|ERROR):\s+(.+)$/);
    if (unittestFail) addFailedTest(unittestFail[1]!);

    if (/^(?:ok \d+\b|TAP version\b|# Subtest:|---|\.\.\.|duration_ms:|#\s+(?:tests|pass|fail|cancelled|skipped|todo)\b)/.test(trimmed)) {
      continue;
    }
    const clipped = line.length > 220 ? `${line.slice(0, 217)}...` : line;
    if (/(?:AssertionError|Error:|FAILED|ERROR|Exception:|assert\b|Expected\b|Actual\b|strictEqual|deepStrictEqual|^[+\-!✖]|^E\s)/.test(clipped)) {
      priority.push(clipped);
    } else {
      fallback.push(clipped);
    }
  }
  const sourceExcerpts = priority.length ? priority : fallback;
  const excerpts: string[] = [];
  let excerptChars = 0;
  for (const line of sourceExcerpts) {
    if (excerpts.length >= 16 || excerptChars + line.length + 1 > 1100) break;
    excerpts.push(line);
    excerptChars += line.length + 1;
  }
  const sortedFailed = [...failedTests].sort();
  const normalizedExcerpts = excerpts.map((line) => line.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/g, "<dur>"));
  const failureFingerprint = createHash("sha256")
    .update(JSON.stringify({ testName, exitCode, summary, failedTests: sortedFailed, normalizedExcerpts }))
    .digest("hex")
    .slice(0, 16);
  const compact = {
    status: "execution_failed" as const,
    testName,
    exitCode,
    failureId,
    failureFingerprint,
    totalLines: lines.length,
    ...(Object.keys(summary).length ? { summary } : {}),
    ...(failedTests.length ? { failedTests } : {}),
    excerpts,
    truncated: lines.length > excerpts.length || output.length > maxTestDiagnosticChars,
    hint: `Call task_test_output with failureId "${failureId}" to inspect numbered output lines.`,
  };
  while (JSON.stringify(compact).length > maxTestDiagnosticChars && compact.excerpts.length > 1) {
    compact.excerpts.pop();
    compact.truncated = true;
  }
  return { compact, lines, failureFingerprint, failedTests, failedTestsTruncated };
}

type TrackedTestState = {
  lastRevision: number;
  lastFingerprint: string | null;
  failedSubtests: Set<string>;
  failedTestsTruncated?: boolean;
  openFailure: boolean;
};

export class CodingTask {
  private readonly rootFd: number;
  private readonly deadline: number;
  private turns = 0;
  private workspaceRevision = 0;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private failureSequence = 0;
  private readonly failureReports = new Map<string, FailureReport>();
  private readonly passedTests = new Set<string>();
  private readonly testStates = new Map<string, TrackedTestState>();
  readonly root: string;
  private readonly manifest: Manifest;
  private readonly testFilter: Buffer | undefined;
  private readonly observe: (paths: readonly string[] | null) => void;
  readonly repositoryMode: boolean;

  constructor(root: string, manifest: Manifest, harborDocker = false,
    observe: (paths: readonly string[] | null) => void = () => {}) {
    const repository = manifest.repository;
    if (process.platform !== "linux" || !isAbsolute(root) || realpathSync(root) !== root || root === "/"
      || (manifest.verifiedScope !== undefined && manifest.verifiedScope !== "ordinary")
      || !validPaths(manifest.read) || !validPaths(manifest.edit)
      || (repository !== undefined && (!repository || !validPaths(repository.readRoots) || !validPaths(repository.editRoots)))
      || !manifest.tests || typeof manifest.tests !== "object" || Array.isArray(manifest.tests)
      || Object.keys(manifest.tests).length > 64
      || !Object.entries(manifest.tests).every(([name, value]) => {
        const test = testArgs(value);
        return /^[a-z0-9_-]+$/i.test(name) && test && safePath(test.path)
          && (manifest.read.includes(test.path) || repository?.readRoots.some((root) => within(test.path, root)))
          && (test.include === undefined || validPaths(test.include))
          && (test.pythonPath === undefined || (test.runner !== "node" && validPaths(test.pythonPath)))
          && (test.runner === "node" ? /\.[cm]?js$/.test(test.path)
            : manifest.pythonRuntime && (test.runner === "pytest" || (test.runner === "python" && test.path.endsWith(".py"))));
      })
      || !Number.isSafeInteger(manifest.deadlineMs) || manifest.deadlineMs < 1 || manifest.deadlineMs > 2_147_483_647
      || !Number.isSafeInteger(manifest.maxTurns) || manifest.maxTurns < 1) {
      throw new Error("Invalid coding task workspace or manifest.");
    }
    this.root = root;
    this.manifest = structuredClone(manifest);
    if (manifest.nodePackages !== undefined) this.manifest.nodePackages = runtimeDirectory(root, manifest.nodePackages, "node_modules");
    if (manifest.pythonRuntime) this.manifest.pythonRuntime = pythonRuntime(root, manifest.pythonRuntime);
    if (Object.values(manifest.tests).some((entry) => testArgs(entry).runner === "pytest")) {
      const packages = this.manifest.pythonRuntime?.packages;
      if (!packages || !lstatSync(join(packages, "pytest", "__main__.py")).isFile()) throw new Error("Pytest runtime is unavailable.");
    }
    this.repositoryMode = repository !== undefined;
    this.observe = this.repositoryMode ? observe : () => {};
    this.testFilter = harborDocker ? harborTestSeccomp() : undefined;
    this.rootFd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    this.deadline = performance.now() + manifest.deadlineMs;
  }

  start(abort: () => void) {
    this.checkTime();
    const expire = () => {
      const remaining = this.remainingMs();
      if (remaining <= 0) abort();
      else this.timer = setTimeout(expire, Math.ceil(remaining)).unref();
    };
    if (!this.timer) expire();
  }

  checkTime() {
    if (this.closed || this.remainingMs() <= 0) throw new Error("Coding task deadline reached or task closed.");
  }

  takeTurn() {
    this.checkTime();
    if (this.turns >= this.manifest.maxTurns) throw new Error("Coding task turn limit reached.");
    this.turns++;
  }

  currentWorkspaceRevision(): number {
    return this.workspaceRevision;
  }

  snapshot() {
    return {
      turns: this.turns,
      maxTurns: this.manifest.maxTurns,
      deadlineMs: this.manifest.deadlineMs,
      workspaceRevision: this.workspaceRevision,
    };
  }

  testNames(): string[] {
    return Object.keys(this.manifest.tests);
  }

  private scopeAuditResult: ScopeAudit | null = null;

  /** Evidence behind the starting scope, for the trace. Null before any audit ran. */
  scopeEvidence(): ScopeAudit | null {
    return this.scopeAuditResult;
  }

  /**
   * Lists directory and file names (never contents) under the manifest roots and reports whether any path
   * contains a sensitive segment anywhere. Fails closed to "unknown" on any error, symlink escape or size overflow.
   */
  auditScope(prefixes: readonly string[]): ScopeAudit {
    const roots = [...(this.manifest.repository?.readRoots ?? []), ...(this.manifest.repository?.editRoots ?? [])];
    const matched: string[] = [];
    const skipped = new Set(["node_modules", ".git", "__pycache__", "site-packages", "venv", ".venv"]);
    let entries = 0;
    let failed = false;
    const visit = (path: string, depth: number) => {
      if (failed || depth > 24) { failed = true; return; }
      let names: { name: string; directory: boolean; symlink: boolean }[] = [];
      try {
        this.inDirectory(path.split("/"), (dir) => {
          const handle = opendirSync(dir, { bufferSize: 64 });
          try {
            let entry;
            while ((entry = handle.readSync()) !== null) {
              names.push({ name: entry.name, directory: entry.isDirectory(), symlink: entry.isSymbolicLink() });
            }
          } finally {
            handle.closeSync();
          }
        });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return;
        failed = true;
        return;
      }
      for (const { name, directory, symlink } of names) {
        if (++entries > maxAuditEntries) { failed = true; return; }
        const child = `${path}/${name}`;
        if (prefixes.some((prefix) => containsSegments(prefix, child))) {
          if (matched.length < 5) matched.push(child);
          continue;
        }
        if (symlink) { failed = true; return; }
        if (directory && !skipped.has(name)) visit(child, depth + 1);
        if (failed) return;
      }
    };
    for (const root of roots) {
      if (prefixes.some((prefix) => containsSegments(prefix, root))) { matched.push(root); continue; }
      visit(root, 0);
    }
    const result: ScopeAudit["result"] = matched.length ? "sensitive" : failed ? "unknown" : "ordinary";
    return { result, entries, matched };
  }

  /**
   * Paths that are verified ordinary at the start of the task, or null. A manifest may attest `verifiedScope: "ordinary"`;
   * with `audit` the router also verifies the workspace itself. Either way the audit must find no sensitive path.
   */
  verifiedOrdinaryPaths(prefixes: readonly string[], audit = false): string[] | null {
    if (this.manifest.verifiedScope !== "ordinary" && !audit) return null;
    const roots = [
      ...(this.manifest.repository?.readRoots ?? []),
      ...(this.manifest.repository?.editRoots ?? []),
    ];
    const testEntries = Object.values(this.manifest.tests).map(testArgs);
    const pythonPaths = testEntries.flatMap((entry) => entry.pythonPath ?? []);
    const allPaths = [
      ...this.manifest.read,
      ...this.manifest.edit,
      ...roots,
      ...testEntries.flatMap((entry) => [entry.path, ...(entry.include ?? []), ...(entry.pythonPath ?? [])]),
    ];
    if (classifyConfinedScope(allPaths, prefixes, [...roots, ...pythonPaths]) !== "ordinary") return null;
    this.scopeAuditResult = { ...this.auditScope(prefixes), basis: this.manifest.verifiedScope === "ordinary" ? "manifest_attested_and_audited" : "workspace_audited" };
    if (this.scopeAuditResult.result !== "ordinary") return null;
    return allPaths;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.failureReports.clear();
    closeSync(this.rootFd);
  }

  private remainingMs() {
    return this.deadline - performance.now();
  }

  private inDirectory<T>(parts: readonly string[], action: (directory: string) => T): T {
    const handles: number[] = [];
    try {
      let fd = this.rootFd;
      for (const part of parts) {
        fd = openSync(`/proc/self/fd/${fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        handles.push(fd);
      }
      return action(`/proc/self/fd/${fd}`);
    } finally {
      for (const fd of handles.reverse()) closeSync(fd);
    }
  }

  private withTarget<T>(path: string, action: (target: string) => T): T {
    return this.inDirectory(path.split("/").slice(0, -1), (dir) => action(join(dir, basename(path))));
  }

  private permitted(path: string, mode: "read" | "edit"): boolean {
    const roots = mode === "read" ? this.manifest.repository?.readRoots : this.manifest.repository?.editRoots;
    return safePath(path) && (this.manifest[mode].includes(path) || roots?.some((root) => within(path, root)) === true);
  }

  private bytes(path: string, limit: number): Buffer {
    if (!this.permitted(path, "read")) throw new Error(denied);
    return this.withTarget(path, (target) => {
      if (!lstatSync(target).isFile()) throw new Error(denied);
      const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error(denied);
        const buffer = Buffer.alloc(stat.size + 1);
        let size = 0;
        while (size < buffer.length) {
          const count = readSync(fd, buffer, size, buffer.length - size, null);
          if (!count) break;
          size += count;
        }
        if (size > stat.size) throw new Error(denied);
        return buffer.subarray(0, size);
      } finally {
        closeSync(fd);
      }
    });
  }

  private observed<T>(
    operation: () => { value: T; paths: readonly string[] },
    tool: CodingToolOutcome["tool"] = "task_read",
    requested?: readonly string[],
  ): T {
    this.checkTime();
    let result;
    try {
      result = operation();
    } catch (error) {
      if (error instanceof CodingToolError) {
        this.observe(error.observedPaths === undefined ? null : error.observedPaths);
        throw error;
      }
      // A permitted, well-formed path that does not exist is a mistake, not a probe, so it must not poison the scope.
      const code = (error as NodeJS.ErrnoException)?.code;
      const mistake = (code === "ENOENT" || code === "ENOTDIR") && requested?.length
        && requested.every((path) => this.permitted(path, "read") || this.permitted(path, "edit"));
      this.observe(mistake ? requested : null);
      throw new CodingToolError(denied, { category: "policy_rejected", tool, executed: false });
    }
    this.observe(result.paths);
    return result.value;
  }

  private sliceTextLines(text: string, start?: number, end?: number) {
    if ((start !== undefined && (!Number.isSafeInteger(start) || start < 1))
      || (end !== undefined && (!Number.isSafeInteger(end) || end < (start ?? 1)))) throw new Error(denied);
    const lines = text.split("\n");
    const effectiveStart = start ?? 1;
    const sliced = start === undefined && end === undefined ? lines : lines.slice(effectiveStart - 1, end);
    return {
      text: sliced.join("\n"),
      start: effectiveStart,
      end: Math.min(lines.length, end ?? lines.length),
      totalLines: lines.length,
    };
  }

  read(path: string, start?: number, end?: number): string {
    return this.observed(() => {
      const value = this.sliceTextLines(this.text(path), start, end).text;
      return { value, paths: [path] };
    }, "task_read", [path]);
  }

  readWithMeta(path: string, start?: number, end?: number) {
    return this.observed(() => {
      const full = this.text(path);
      const sliced = this.sliceTextLines(full, start, end);
      return {
        paths: [path],
        value: { ...sliced, workspaceRevision: this.workspaceRevision, fileSha256: fileDigest(full) },
      };
    }, "task_read", [path]);
  }

  readMany(requests: readonly ReadRequest[]) {
    return this.observed(() => {
      if (!Array.isArray(requests) || !requests.length || requests.length > maxBatchReads) {
        throw new CodingToolError(
          `Coding task file access denied: supply between 1 and ${maxBatchReads} read requests.`,
          { category: "validation_error", tool: "task_read_many", executed: false },
          null,
        );
      }
      const checkedPaths: string[] = [];
      for (const req of requests) {
        if (!req || typeof req !== "object" || !this.permitted(req.path, "read")) throw new Error(denied);
        if ((req.start !== undefined && (!Number.isSafeInteger(req.start) || req.start < 1))
          || (req.end !== undefined && (!Number.isSafeInteger(req.end) || req.end < (req.start ?? 1)))) {
          throw new Error(denied);
        }
        this.withTarget(req.path, (target) => {
          const stat = lstatSync(target);
          if (!stat.isFile() || stat.nlink !== 1) throw new Error(denied);
        });
        checkedPaths.push(req.path);
      }
      let totalBytes = 0;
      const results = requests.map((req) => {
        const full = this.text(req.path);
        const sliced = this.sliceTextLines(full, req.start, req.end);
        totalBytes += Buffer.byteLength(sliced.text);
        if (totalBytes > maxBatchReadBytes) {
          throw new CodingToolError(
            `Coding task file access denied: batch read exceeds ${maxBatchReadBytes} bytes; supply narrower line ranges or fewer files.`,
            { category: "validation_error", tool: "task_read_many", executed: false },
            checkedPaths,
          );
        }
        return {
          path: req.path,
          ...sliced,
          workspaceRevision: this.workspaceRevision,
          fileSha256: fileDigest(full),
        };
      });
      return { paths: checkedPaths, value: results };
    }, "task_read_many");
  }

  private text(path: string): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(this.bytes(path, maxFileBytes));
  }

  private walk(selection: readonly string[] | undefined, visit: (path: string, size: number) => void): string[] {
    const seen = new Set<string>();
    const paths: string[] = [];
    let visited = 0;
    const walkPath = (path: string, stat: Stats) => {
      this.checkTime();
      if (path.split("/").length > 32) throw new Error(denied);
      if (!safePath(path) || seen.has(path) || !this.permitted(path, "read")) return;
      seen.add(path);
      if (stat.isFile() && stat.nlink === 1) {
        paths.push(path);
        visit(path, Number(stat.size));
      } else if (stat.isDirectory() && this.manifest.repository?.readRoots.some((root) => within(path, root))) {
        paths.push(path);
        this.inDirectory(path.split("/"), (dir) => {
          const entries = opendirSync(dir, { bufferSize: 32 });
          try {
            let entry;
            while ((entry = entries.readSync()) !== null) {
              const child = `${path}/${entry.name}`;
              if (++visited > maxEntries) throw new Error(denied);
              if (safePath(child)) walkPath(child, lstatSync(join(dir, entry.name)));
            }
          } finally {
            entries.closeSync();
          }
        });
      }
    };
    for (const path of selection ?? [...this.manifest.read, ...(this.manifest.repository?.readRoots ?? [])]) {
      if (++visited > maxEntries) throw new Error(denied);
      if (!this.permitted(path, "read")) throw new Error(denied);
      this.withTarget(path, (target) => {
        let stat;
        try {
          stat = lstatSync(target);
        } catch (error) {
          if (!selection && (error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        if (selection && !stat.isDirectory() && !(stat.isFile() && stat.nlink === 1)) throw new Error(denied);
        walkPath(path, stat);
      });
    }
    return paths.sort();
  }

  list(path?: string) {
    return this.observed(() => {
      const files: string[] = [];
      const paths = this.walk(path === undefined ? undefined : [path], (file) => files.push(file));
      return { paths, value: { files: files.sort().slice(0, maxResults), truncated: files.length > maxResults } };
    });
  }

  listDetailed(path?: string) {
    return this.observed(() => {
      const entries: { path: string; read: true; edit: boolean; bytes: number }[] = [];
      const paths = this.walk(path === undefined ? undefined : [path], (file, size) => {
        entries.push({ path: file, read: true, edit: this.permitted(file, "edit"), bytes: size });
      });
      entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
      const sliced = entries.slice(0, maxResults);
      return {
        paths,
        value: {
          files: sliced.map((entry) => entry.path),
          entries: sliced,
          truncated: entries.length > maxResults,
          workspaceRevision: this.workspaceRevision,
        },
      };
    });
  }

  search(query: string, path?: string) {
    return this.observed(() => {
      if (typeof query !== "string" || !query.length || query.length > 256 || /[\x00-\x1f]/.test(query)) throw new Error(denied);
      const matches: { path: string; line: number; text: string }[] = [];
      let scanned = 0;
      let truncated = false;
      const paths = this.walk(path === undefined ? undefined : [path], (file, size) => {
        if (size > maxFileBytes || (scanned += size) > maxSnapshotBytes || matches.length >= maxResults) {
          truncated = true;
          return;
        }
        let text;
        try {
          text = this.text(file);
        } catch (error) {
          if (error instanceof TypeError && (error as NodeJS.ErrnoException).code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
            truncated = true;
            return;
          }
          throw error;
        }
        if (text.includes("\0")) { truncated = true; return; }
        for (const [index, line] of text.split("\n").entries()) {
          const start = line.indexOf(query);
          if (start === -1) continue;
          if (matches.length >= maxResults) { truncated = true; break; }
          matches.push({ path: file, line: index + 1, text: line.slice(Math.max(0, start - 100), start + 412) });
        }
      });
      return { paths, value: { matches, truncated } };
    });
  }

  edit(path: string, text: string): void {
    this.observed(() => {
      this.applyEdits([{ path, text, createOnly: false }]);
      return { value: undefined, paths: [path] };
    });
  }

  patch(changes: readonly Change[]): void {
    this.observed(() => {
      if (!Array.isArray(changes) || !changes.length || changes.length > 32) {
        throw new CodingToolError(denied, { category: "validation_error", tool: "task_patch", executed: false }, null);
      }
      const checkedPaths: string[] = [];
      const groups = new Map<string, { path: string; changes: Change[] }>();
      for (const change of changes) {
        if (!change || typeof change !== "object" || !this.permitted(change.path, "edit")) throw new Error(denied);
        // Verify each target resolves inside the workspace root before classifying batch mistakes as non-security validation errors.
        let resolvedTarget = "";
        this.withTarget(change.path, (target) => {
          const stat = lstatSync(target, { throwIfNoEntry: false });
          if ("create" in change) {
            if (stat && !stat.isFile()) throw new Error(denied);
          } else if (!stat?.isFile()) {
            throw new Error(denied);
          }
          resolvedTarget = target;
        });
        checkedPaths.push(change.path);
        const existing = groups.get(resolvedTarget);
        if (existing) existing.changes.push(change);
        else groups.set(resolvedTarget, { path: change.path, changes: [change] });
      }
      const validationError = (message: string) =>
        new CodingToolError(message, { category: "validation_error", tool: "task_patch", executed: false }, checkedPaths);
      const edits = [...groups.values()].map(({ path, changes: fileChanges }) => {
        if (fileChanges.some((change) => "create" in change)) {
          if (fileChanges.length > 1) {
            throw validationError("Coding task file access denied: cannot combine file creation with multiple edits for the same path.");
          }
          const [creation] = fileChanges;
          if (!creation || !("create" in creation)) throw validationError(denied);
          if ("oldText" in creation || "newText" in creation || "startLine" in creation || "endLine" in creation
            || "expectedRevision" in creation || "expectedSha256" in creation) {
            throw validationError(
              `Coding task file access denied: editing methods for ${path} are mutually exclusive — file creation must provide only { path, create }, without oldText, newText, startLine, endLine, or revision guards.`,
            );
          }
          if (typeof creation.create !== "string") {
            throw validationError(denied);
          }
          return { path, text: creation.create, createOnly: true };
        }
        const original = this.text(path);
        const currentSha = fileDigest(original);
        const lines = original.split("\n");
        const lineStarts: number[] = [];
        let charOffset = 0;
        for (const line of lines) {
          lineStarts.push(charOffset);
          charOffset += line.length + 1;
        }
        const lineOf = (charIndex: number) => original.slice(0, charIndex).split("\n").length;
        const spans = fileChanges.map((change) => {
          if ("create" in change) throw validationError(denied);
          const hasOldText = "oldText" in change && change.oldText !== undefined;
          const hasLineBounds = ("startLine" in change && change.startLine !== undefined)
            || ("endLine" in change && change.endLine !== undefined);
          const hasRevisionGuards = ("expectedRevision" in change && change.expectedRevision !== undefined)
            || ("expectedSha256" in change && change.expectedSha256 !== undefined);
          if (hasOldText && (hasLineBounds || hasRevisionGuards)) {
            throw validationError(
              `Coding task file access denied: editing methods for ${path} are mutually exclusive — use either { path, oldText, newText } OR { path, startLine, endLine, newText, expectedRevision/expectedSha256 }; never combine oldText with startLine, endLine, expectedRevision, or expectedSha256 (currentRevision=${this.workspaceRevision}, sha256=${currentSha}).`,
            );
          }
          if ("startLine" in change || "endLine" in change) {
            if ("oldText" in change || typeof change.newText !== "string"
              || !Number.isSafeInteger(change.startLine) || !Number.isSafeInteger(change.endLine)
              || change.startLine < 1 || change.endLine < change.startLine || change.endLine > lines.length) {
              throw validationError(
                `Coding task file access denied: invalid line range ${String((change as { startLine?: unknown }).startLine)}..${String((change as { endLine?: unknown }).endLine)} for ${path} (${lines.length} lines, sha256=${currentSha}).`,
              );
            }
            const hasRev = change.expectedRevision !== undefined;
            const hasSha = change.expectedSha256 !== undefined;
            if (!hasRev && !hasSha) {
              throw validationError(
                `Coding task file access denied: line-range edit on ${path} requires expectedRevision or expectedSha256 (currentRevision=${this.workspaceRevision}, sha256=${currentSha}).`,
              );
            }
            if (hasRev && (!Number.isSafeInteger(change.expectedRevision) || change.expectedRevision !== this.workspaceRevision)) {
              throw validationError(
                `Coding task file access denied: stale revision for ${path} (expected ${String(change.expectedRevision)}, current ${this.workspaceRevision}, sha256=${currentSha}); re-read before patching.`,
              );
            }
            if (hasSha && (typeof change.expectedSha256 !== "string" || change.expectedSha256.toLowerCase() !== currentSha)) {
              throw validationError(
                `Coding task file access denied: stale file fingerprint for ${path} (expected ${String(change.expectedSha256)}, current ${currentSha}); re-read before patching.`,
              );
            }
            const start = lineStarts[change.startLine - 1]!;
            const end = lineStarts[change.endLine - 1]! + lines[change.endLine - 1]!.length;
            return { start, end, newText: change.newText };
          }
          if (typeof change.oldText !== "string" || !change.oldText || typeof change.newText !== "string") {
            throw validationError(`Coding task file access denied: invalid edit entry for ${path}.`);
          }
          const start = original.indexOf(change.oldText);
          if (start < 0) {
            throw validationError(
              `Coding task file access denied: oldText not found in ${path} (${lines.length} lines, sha256=${currentSha}). Re-read lines with task_read or supply startLine/endLine.`,
            );
          }
          const second = original.indexOf(change.oldText, start + 1);
          if (second !== -1) {
            throw validationError(
              `Coding task file access denied: oldText matched multiple spans in ${path} (lines ${lineOf(start)}, ${lineOf(second)}, sha256=${currentSha}); supply a unique snippet or startLine/endLine.`,
            );
          }
          return { start, end: start + change.oldText.length, newText: change.newText };
        }).sort((left, right) => left.start - right.start || left.end - right.end);
        for (let index = 1; index < spans.length; index++) {
          if (spans[index - 1]!.end > spans[index]!.start) {
            throw validationError(
              `Coding task file access denied: overlapping edits on ${path} (${lines.length} lines, sha256=${currentSha}); combine adjacent changes into one hunk.`,
            );
          }
        }
        let cursor = 0;
        let text = "";
        for (const span of spans) {
          text += original.slice(cursor, span.start) + span.newText;
          cursor = span.end;
        }
        text += original.slice(cursor);
        return { path, text, createOnly: false };
      });
      this.applyEdits(edits);
      return { value: undefined, paths: checkedPaths };
    }, "task_patch");
  }

  private applyEdits(edits: readonly { path: string; text: string; createOnly: boolean }[]) {
    const staged: { path: string; temporary: string; backup?: string; applied: boolean }[] = [];
    try {
      for (const { path, text, createOnly } of edits) {
        this.checkTime();
        if (!this.permitted(path, "edit") || typeof text !== "string" || Buffer.byteLength(text) > maxFileBytes) throw new Error(denied);
        this.withTarget(path, (target) => {
          const stat = lstatSync(target, { throwIfNoEntry: false });
          if (stat && (createOnly || !stat.isFile() || stat.nlink !== 1 || stat.size > maxFileBytes)) throw new Error(denied);
          const record = { path, temporary: `.routed-${randomUUID()}`, backup: stat ? `.routed-${randomUUID()}` : undefined, applied: false };
          const dir = dirname(target);
          const fd = openSync(join(dir, record.temporary), "wx", stat ? stat.mode & 0o777 : 0o600);
          staged.push(record);
          try {
            writeFileSync(fd, text);
            if (stat) fchmodSync(fd, stat.mode & 0o777);
          } finally {
            closeSync(fd);
          }
        });
      }
      for (const record of staged) this.withTarget(record.path, (target) => {
        const dir = dirname(target);
        if (record.backup) renameSync(target, join(dir, record.backup));
        else if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(denied);
        try {
          renameSync(join(dir, record.temporary), target);
        } catch (error) {
          if (record.backup) renameSync(join(dir, record.backup), target);
          throw error;
        }
        record.applied = true;
      });
      if (staged.length) this.workspaceRevision++;
    } catch (error) {
      for (const record of [...staged].reverse()) {
        if (record.applied) this.withTarget(record.path, (target) => {
          if (record.backup) renameSync(join(dirname(target), record.backup), target);
          else unlinkSync(target);
          record.applied = false;
        });
      }
      throw error;
    } finally {
      for (const record of staged) this.withTarget(record.path, (target) => {
        const dir = dirname(target);
        rmSync(join(dir, record.temporary), { force: true });
        if (record.applied && record.backup) rmSync(join(dir, record.backup), { force: true });
      });
    }
  }

  async test(name: string, signal?: AbortSignal): Promise<string> {
    const { output } = await this.testWithOutcome(name, signal);
    return output;
  }

  async testWithOutcome(name: string, signal?: AbortSignal): Promise<{ output: string; outcome: CodingToolOutcome }> {
    this.checkTime();
    if (!Object.hasOwn(this.manifest.tests, name)) {
      if (typeof name !== "string" || !/^[a-z0-9_-]+$/i.test(name)) this.observe(null);
      throw new CodingToolError("Coding task test is not allowed.", {
        category: "policy_rejected",
        tool: "task_test",
        executed: false,
        ...(typeof name === "string" ? { testName: name } : {}),
      });
    }
    const test = testArgs(this.manifest.tests[name]);
    const snapshot = mkdtempSync(join(tmpdir(), "routed-coding-"));
    try {
      this.observed(() => {
        let size = 0;
        const selection = test.include ? [...test.include, test.path] : this.repositoryMode ? undefined : this.manifest.read;
        const paths = this.walk(selection, (path, bytes) => {
          size += bytes;
          if (size > maxSnapshotBytes) throw new Error(denied);
          const content = this.bytes(path, Math.min(maxSnapshotFileBytes, maxSnapshotBytes - size + bytes));
          size += content.length - bytes;
          const dest = join(snapshot, path);
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, content);
        });
        if (!paths.includes(test.path)) throw new Error(denied);
        for (const path of test.pythonPath ?? []) {
          if (!paths.includes(path) || !lstatSync(join(snapshot, path)).isDirectory()) throw new Error(denied);
        }
        const entry = lstatSync(join(snapshot, test.path));
        if (!entry.isFile() && !(test.runner === "pytest" && entry.isDirectory())) throw new Error(denied);
        return { value: undefined, paths };
      });
      const libraries = (process.report!.getReport() as { sharedObjects: string[] }).sharedObjects
        .filter((path) => /^\/(?:usr\/)?lib(?:64)?\//.test(path));
      const python = this.manifest.pythonRuntime;
      const namespaceLock = this.testFilter ? ["--assert-userns-disabled", "--seccomp", "3"] : ["--disable-userns"];
      const args = ["--unshare-all", "--unshare-user", ...namespaceLock, "--die-with-parent", "--clearenv",
        "--ro-bind", snapshot, "/task", "--chdir", "/task"];
      if (test.runner === "node") {
        args.push("--ro-bind", process.execPath, "/runtime/node",
          ...libraries.flatMap((path) => ["--ro-bind", path, path]));
        if (this.manifest.nodePackages) args.push("--ro-bind", this.manifest.nodePackages, "/node_modules");
        args.push("--", "/runtime/node", `/task/${test.path}`);
      } else {
        if (!python) throw new Error("Python runtime is unavailable.");
        args.push("--ro-bind", python.executable, "/runtime/python/bin/python3",
          "--ro-bind", python.stdlib, `/runtime/python/lib/${basename(python.stdlib)}`,
          ...python.libraries.flatMap((path) => ["--ro-bind", path,
            dirname(path) === dirname(python.stdlib) ? `/runtime/python/lib/${basename(path)}` : path]),
          "--setenv", "PYTHONHOME", "/runtime/python", "--setenv", "PYTHONNOUSERSITE", "1", "--setenv", "HOME", "/tmp",
          "--setenv", "PYTEST_DISABLE_PLUGIN_AUTOLOAD", "1", "--size", "16777216", "--tmpfs", "/tmp",
          "--dev-bind", "/dev/null", "/dev/null");
        if (python.packages) args.push("--ro-bind", python.packages, "/runtime/site-packages");
        // Import only the selected runtime packages and the confined project.
        const imports = [...(python.packages ? ["/runtime/site-packages"] : []),
          ...(test.pythonPath ?? []).map((path) => `/task/${path}`), "/task"];
        args.push("--setenv", "PYTHONPATH", imports.join(":"), "--", "/runtime/python/bin/python3", "-B", "-P");
        if (test.runner === "pytest") args.push("-m", "pytest", "-p", "no:cacheprovider", "--rootdir=/task", "--");
        args.push(`/task/${test.path}`);
      }
      this.checkTime();
      const child = spawn("/usr/bin/bwrap", args, {
        cwd: "/", env: {}, signal, killSignal: "SIGKILL",
        timeout: Math.max(1, Math.ceil(Math.min(this.remainingMs(), Math.max(minTestRunMs, this.manifest.deadlineMs / 2)))),
        stdio: this.testFilter ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      });
      return await new Promise<string>((resolve, reject) => {
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let size = 0;
        let failed = false;
        let outputTruncated = false;
        // Verbose-but-valid runs must not be misread as sandbox failures: keep the first bytes, drain the rest
        // (so the pipe never blocks) and decide the outcome from the exit code.
        const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
          const room = maxFileBytes - size;
          size += chunk.length;
          if (room > 0) chunks.push(room >= chunk.length ? chunk : chunk.subarray(0, room));
          if (size > maxFileBytes) outputTruncated = true;
        };
        child.stdout!.on("data", collect(stdout));
        child.stderr!.on("data", collect(stderr));
        child.on("error", () => { failed = true; });
        child.on("close", (code) => {
          const diagnostics = Buffer.concat(stderr).toString("utf8");
          const output = Buffer.concat(stdout).toString("utf8") + diagnostics
            + (outputTruncated ? "\n[output truncated at 64 KiB; the exit code decides the result]" : "");
          // Launcher diagnostics can include host paths. Never retry without the sandbox.
          if (failed || code === null || diagnostics.startsWith("bwrap:")) {
            reject(new CodingToolError("Sandboxed test could not run or exceeded its time or output limit.", {
              category: "runtime_limit",
              tool: "task_test",
              executed: false,
              testName: name,
              exitCode: code,
              workspaceRevision: this.workspaceRevision,
              phase: "environment_failure",
            }));
          } else if (code !== 0) {
            const failureId = `test-${++this.failureSequence}`;
            const { compact, lines, failureFingerprint, failedTests, failedTestsTruncated } = summarizeTestFailure(failureId, name, code, output);
            const prev = this.testStates.get(name);
            const wasPassed = this.passedTests.has(name);
            // A set difference is only evidence of a regression when neither list was cut short.
            const complete = !failedTestsTruncated && !prev?.failedTestsTruncated;
            const newSubtests = complete ? failedTests.filter((item) => !prev?.failedSubtests.has(item)) : [];
            // Before any edit the failure is the bug being reproduced, however many times it is re-run.
            const phase: FailurePhase = this.workspaceRevision === 0
              ? "pre_edit_reproduction"
              : wasPassed || (prev?.openFailure && newSubtests.length > 0)
                ? "newly_introduced_regression"
                // "Repeated" needs an earlier failed repair: the pre-edit reproduction (revision 0) is only the baseline.
                : prev?.openFailure && prev.lastRevision > 0
                    && (prev.lastRevision === this.workspaceRevision || prev.lastFingerprint === failureFingerprint)
                  ? "repeated_no_progress"
                  : "post_edit_repair_failure";
            this.testStates.set(name, {
              lastRevision: this.workspaceRevision,
              lastFingerprint: failureFingerprint,
              failedSubtests: new Set([...(prev?.failedSubtests ?? []), ...failedTests]),
              failedTestsTruncated: failedTestsTruncated || Boolean(prev?.failedTestsTruncated),
              openFailure: true,
            });
            if (this.failureReports.size >= maxTestFailureReports) {
              const oldest = this.failureReports.keys().next().value;
              if (oldest !== undefined) this.failureReports.delete(oldest);
            }
            this.failureReports.set(failureId, { testName: name, exitCode: code, lines });
            const enriched = { ...compact, workspaceRevision: this.workspaceRevision, phase };
            reject(new CodingToolError(`Test failed (exit ${code}).\n${JSON.stringify(enriched)}`, {
              category: "execution_failed",
              tool: "task_test",
              executed: true,
              testName: name,
              exitCode: code,
              failureId,
              workspaceRevision: this.workspaceRevision,
              failureFingerprint,
              failedTests,
              phase,
            }));
          } else {
            const prev = this.testStates.get(name);
            const phase: FailurePhase | undefined = prev?.openFailure ? "genuine_recovery" : undefined;
            if (prev) prev.openFailure = false;
            this.passedTests.add(name);
            resolve({
              output: output.trim() || "Test passed.",
              outcome: {
                category: "passed",
                tool: "task_test",
                executed: true,
                testName: name,
                exitCode: 0,
                workspaceRevision: this.workspaceRevision,
                ...(phase ? { phase } : {}),
              },
            });
          }
        });
        if (this.testFilter) {
          const filterPipe = child.stdio[3] as Writable;
          filterPipe.on("error", () => { failed = true; });
          filterPipe.end(this.testFilter);
        }
      });
    } finally {
      rmSync(snapshot, { recursive: true, force: true });
    }
  }

  testOutput(failureId: string, start?: number, end?: number) {
    this.checkTime();
    if (typeof failureId !== "string" || !/^test-\d+$/.test(failureId)
      || (start !== undefined && (!Number.isSafeInteger(start) || start < 1))
      || (end !== undefined && (!Number.isSafeInteger(end) || end < (start ?? 1)))) {
      throw new CodingToolError(
        "Invalid test failure output request.",
        { category: "validation_error", tool: "task_test_output", executed: false },
      );
    }
    const report = this.failureReports.get(failureId);
    if (!report) {
      throw new CodingToolError(
        `Unknown test failure ID: ${failureId}.`,
        { category: "validation_error", tool: "task_test_output", executed: false, failureId },
      );
    }
    const effectiveStart = start ?? 1;
    const boundedEnd = Math.min(report.lines.length, end ?? report.lines.length, effectiveStart + maxTestOutputPageLines - 1);
    const chosen: string[] = [];
    let bytes = 0;
    for (let index = effectiveStart - 1; index < boundedEnd; index += 1) {
      const line = report.lines[index]!;
      const lineBytes = Buffer.byteLength(line) + 1;
      if (chosen.length > 0 && bytes + lineBytes > maxFileBytes) break;
      chosen.push(line);
      bytes += lineBytes;
    }
    const slicedEnd = chosen.length ? effectiveStart + chosen.length - 1 : effectiveStart - 1;
    return {
      failureId,
      testName: report.testName,
      exitCode: report.exitCode,
      totalLines: report.lines.length,
      startLine: effectiveStart,
      endLine: slicedEnd,
      truncated: slicedEnd < report.lines.length,
      output: chosen.join("\n"),
    };
  }
}

export function installTaskTestTool(pi: ExtensionAPI, getTask: () => CodingTask, approvedTestNames: readonly string[] = []) {
  const namesSuffix = approvedTestNames.length ? ` Approved test names: ${approvedTestNames.join(", ")}.` : "";
  const parameterDescription = approvedTestNames.length
    ? `Approved test name (one of: ${approvedTestNames.join(", ")}).`
    : "Operator-approved test name from the task manifest.";
  pi.registerTool({
    name: "task_test",
    label: "Run task test",
    description: `Run an operator-approved test by name in an isolated workspace snapshot.${namesSuffix}`,
    parameters: Type.Object({ name: Type.String({ description: parameterDescription }) }),
    executionMode: "sequential",
    async execute(_id, { name }, signal) {
      try {
        const { output, outcome } = await getTask().testWithOutcome(name, signal);
        return {
          content: [{ type: "text" as const, text: output }],
          details: { outcome },
        };
      } catch (error) {
        if (error instanceof CodingToolError) {
          const available = error.outcome.category === "policy_rejected" ? getTask().testNames() : [];
          const text = available.length ? `${error.message} Approved test names: ${available.join(", ")}.` : error.message;
          return {
            content: [{ type: "text" as const, text }],
            details: { outcome: error.outcome },
            isError: true,
          };
        }
        throw error;
      }
    },
  });
}

export function installCodingTools(pi: ExtensionAPI, getTask: () => CodingTask) {
  const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
  const runOutcomeTool = (action: () => string) => {
    try {
      return result(action());
    } catch (error) {
      if (error instanceof CodingToolError) {
        return {
          content: [{ type: "text" as const, text: error.message }],
          details: { outcome: error.outcome },
          isError: true,
        };
      }
      throw error;
    }
  };
  pi.registerTool({
    name: "task_read", label: "Read task file", description: "Read an allowlisted UTF-8 file or inclusive one-based line range.",
    parameters: Type.Object({ path: Type.String(), start: Type.Optional(Type.Integer()), end: Type.Optional(Type.Integer()) }),
    async execute(_id, { path, start, end }) {
      const read = getTask().readWithMeta(path, start, end);
      return {
        content: [{ type: "text" as const, text: read.text }],
        details: { path, workspaceRevision: read.workspaceRevision, fileSha256: read.fileSha256 },
      };
    },
  });
  pi.registerTool({
    name: "task_read_many",
    label: "Read multiple task files",
    description: `Read up to ${maxBatchReads} allowlisted UTF-8 files or inclusive one-based line ranges in one call.`,
    parameters: Type.Object({
      requests: Type.Array(Type.Object({
        path: Type.String(),
        start: Type.Optional(Type.Integer()),
        end: Type.Optional(Type.Integer()),
      }), { minItems: 1, maxItems: maxBatchReads }),
    }),
    async execute(_id, { requests }) {
      try {
        const items = getTask().readMany(requests);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(items) }],
          details: { paths: items.map((item) => item.path) },
        };
      } catch (error) {
        if (error instanceof CodingToolError) {
          return {
            content: [{ type: "text" as const, text: error.message }],
            details: { outcome: error.outcome },
            isError: true,
          };
        }
        throw error;
      }
    },
  });
  pi.registerTool({
    name: "task_edit", label: "Edit task file", description: "Replace or create an allowlisted workspace-relative file with UTF-8 text.",
    parameters: Type.Object({ path: Type.String(), text: Type.String() }), executionMode: "sequential",
    async execute(_id, { path, text }) {
      const task = getTask();
      task.edit(path, text);
      return {
        content: [{ type: "text" as const, text: "File saved." }],
        details: { outcome: { category: "passed", tool: "task_edit", executed: true, workspaceRevision: task.currentWorkspaceRevision() } satisfies CodingToolOutcome },
      };
    },
  });
  pi.registerTool({
    name: "task_test_output",
    label: "Read test failure output",
    description: "Inspect full or line-sliced output for a failed task_test call by failureId.",
    parameters: Type.Object({
      failureId: Type.String(),
      start: Type.Optional(Type.Integer()),
      end: Type.Optional(Type.Integer()),
    }),
    async execute(_id, { failureId, start, end }) {
      return runOutcomeTool(() => JSON.stringify(getTask().testOutput(failureId, start, end)));
    },
  });
  pi.registerTool({
    name: "task_list", label: "List task files", description: "List bounded readable workspace files with read/edit permissions and byte sizes under an optional path.",
    parameters: Type.Object({ path: Type.Optional(Type.String()) }),
    async execute(_id, { path }) { return result(JSON.stringify(getTask().listDetailed(path))); },
  });
  pi.registerTool({
    name: "task_search", label: "Search task files", description: "Find literal, case-sensitive text with path and line numbers.",
    parameters: Type.Object({ query: Type.String(), path: Type.Optional(Type.String()) }),
    async execute(_id, { query, path }) { return result(JSON.stringify(getTask().search(query, path))); },
  });
  pi.registerTool({
    name: "task_patch",
    label: "Patch task files",
    description: "Create files or apply non-overlapping atomic edits across one or more allowlisted files. Use strictly ONE mutually exclusive method per change entry: { path, create } OR exact replacement { path, oldText, newText } OR guarded line range { path, startLine, endLine, newText, expectedRevision/expectedSha256 }. Never combine oldText with startLine/endLine or revision guards.",
    promptSnippet: "Create files or apply atomic edits (choose EITHER exact oldText OR startLine/endLine per change entry; never combine them)",
    promptGuidelines: [
      "Each task_patch change entry must use strictly one mutually exclusive mode: create, exact oldText/newText replacement, OR guarded startLine/endLine replacement.",
      "Never combine oldText with startLine, endLine, expectedRevision, or expectedSha256 in the same change entry.",
      "When using startLine/endLine, supply expectedRevision or expectedSha256 from task_read; when using oldText, omit line numbers and revision guards.",
    ],
    parameters: Type.Object({ changes: Type.Array(Type.Union([
      Type.Object({ path: Type.String(), create: Type.String() }, {
        description: "Create a new file only (do not include oldText, newText, startLine, endLine, expectedRevision, or expectedSha256).",
      }),
      Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String() }, {
        description: "Exact text replacement only (do not include startLine, endLine, expectedRevision, expectedSha256, or create).",
      }),
      Type.Object({
        path: Type.String(),
        startLine: Type.Integer({ minimum: 1 }),
        endLine: Type.Integer({ minimum: 1 }),
        newText: Type.String(),
        expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })),
        expectedSha256: Type.Optional(Type.String()),
      }, {
        description: "Guarded line-range replacement only (requires expectedRevision or expectedSha256; do not include oldText or create).",
      }),
    ]), {
      minItems: 1,
      maxItems: 32,
      description: "Non-overlapping atomic change entries; each entry uses one mutually exclusive mode.",
    }) }),
    executionMode: "sequential",
    async execute(_id, { changes }) {
      try {
        const task = getTask();
        task.patch(changes);
        return {
          content: [{ type: "text" as const, text: "Files patched." }],
          details: { outcome: { category: "passed", tool: "task_patch", executed: true, workspaceRevision: task.currentWorkspaceRevision() } satisfies CodingToolOutcome },
        };
      } catch (error) {
        if (error instanceof CodingToolError) {
          return {
            content: [{ type: "text" as const, text: error.message }],
            details: { outcome: error.outcome },
            isError: true,
          };
        }
        throw error;
      }
    },
  });
  installTaskTestTool(pi, getTask);
}
