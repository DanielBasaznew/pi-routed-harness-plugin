import { randomUUID } from "node:crypto";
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
import { classifyConfinedScope, validPath } from "./scope.ts";
import { harborTestSeccomp } from "./harbor-test-seccomp.ts";

const maxFileBytes = 64 * 1024;
const maxSnapshotFileBytes = 2 * 1024 * 1024;
const maxSnapshotBytes = 32 * 1024 * 1024;
const maxEntries = 8192;
const maxResults = 100;
const denied = "Coding task file access denied.";
const protectedPart = /^(?:\.|.*(?:verif|secret|credential|token|password|private[-_]?key|api[-_]?key)|auth(?:[-_.]|$)|(?:verifiers?|node_modules|__pycache__|site-packages|venv)$|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx)$)/i;
const safePath = (path: unknown): path is string =>
  validPath(path) && path.length <= 1024 && !isAbsolute(path)
  && !path.split("/").some((part) => part.length > 255 || protectedPart.test(part));
export const codingTools = ["task_read", "task_edit", "task_test", "task_list", "task_search", "task_patch"];
export const localCodingApi = "routed-harness-local-coding";

export type CodingToolFailureCategory = "policy_rejected" | "validation_error" | "execution_failed" | "runtime_limit";
export type CodingToolOutcome = {
  category: CodingToolFailureCategory | "passed";
  tool: "task_read" | "task_edit" | "task_list" | "task_search" | "task_patch" | "task_test";
  executed: boolean;
  testName?: string;
  exitCode?: number | null;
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
type Change = { path: string; create: string } | { path: string; oldText: string; newText: string };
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

export class CodingTask {
  private readonly rootFd: number;
  private readonly deadline: number;
  private turns = 0;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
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

  snapshot() {
    return { turns: this.turns, maxTurns: this.manifest.maxTurns, deadlineMs: this.manifest.deadlineMs };
  }

  testNames(): string[] {
    return Object.keys(this.manifest.tests);
  }

  verifiedOrdinaryPaths(prefixes: readonly string[]): string[] | null {
    if (this.manifest.verifiedScope !== "ordinary") return null;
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
    return allPaths;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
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
      this.observe(null);
      throw new CodingToolError(denied, { category: "policy_rejected", tool, executed: false });
    }
    this.observe(result.paths);
    return result.value;
  }

  read(path: string, start?: number, end?: number): string {
    return this.observed(() => {
      if ((start !== undefined && (!Number.isSafeInteger(start) || start < 1))
        || (end !== undefined && (!Number.isSafeInteger(end) || end < (start ?? 1)))) throw new Error(denied);
      const text = this.text(path);
      const value = start === undefined && end === undefined ? text : text.split("\n").slice((start ?? 1) - 1, end).join("\n");
      return { value, paths: [path] };
    });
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
      for (const change of changes) {
        if (!change || typeof change !== "object" || !this.permitted(change.path, "edit")) throw new Error(denied);
        // Verify each target resolves inside the workspace root before classifying batch mistakes as non-security validation errors.
        this.withTarget(change.path, (target) => {
          const stat = lstatSync(target, { throwIfNoEntry: false });
          if ("create" in change) {
            if (stat && !stat.isFile()) throw new Error(denied);
          } else if (!stat?.isFile()) {
            throw new Error(denied);
          }
        });
        checkedPaths.push(change.path);
      }
      if (new Set(checkedPaths).size !== checkedPaths.length) {
        throw new CodingToolError(
          "Coding task file access denied: each path may appear at most once per task_patch call.",
          { category: "validation_error", tool: "task_patch", executed: false },
          checkedPaths,
        );
      }
      const edits = changes.map((change) => {
        if ("create" in change) {
          if (typeof change.create !== "string") {
            throw new CodingToolError(denied, { category: "validation_error", tool: "task_patch", executed: false }, checkedPaths);
          }
          return { path: change.path, text: change.create, createOnly: true };
        }
        if (typeof change.oldText !== "string" || !change.oldText || typeof change.newText !== "string") {
          throw new CodingToolError(denied, { category: "validation_error", tool: "task_patch", executed: false }, checkedPaths);
        }
        const original = this.text(change.path);
        const start = original.indexOf(change.oldText);
        if (start < 0 || original.indexOf(change.oldText, start + 1) !== -1) {
          throw new CodingToolError(
            "Coding task file access denied: oldText must match a single unique span in the target file.",
            { category: "validation_error", tool: "task_patch", executed: false },
            checkedPaths,
          );
        }
        return { path: change.path, text: original.slice(0, start) + change.newText + original.slice(start + change.oldText.length),
          createOnly: false };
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
          "--setenv", "PYTHONHOME", "/runtime/python", "--setenv", "PYTHONNOUSERSITE", "1",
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
        cwd: "/", env: {}, signal, timeout: Math.max(1, Math.ceil(this.remainingMs())), killSignal: "SIGKILL",
        stdio: this.testFilter ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      });
      return await new Promise<string>((resolve, reject) => {
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let size = 0;
        let failed = false;
        const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
          size += chunk.length;
          if (size <= maxFileBytes) chunks.push(chunk);
          else if (!failed) {
            failed = true;
            child.kill("SIGKILL");
          }
        };
        child.stdout!.on("data", collect(stdout));
        child.stderr!.on("data", collect(stderr));
        child.on("error", () => { failed = true; });
        child.on("close", (code) => {
          const diagnostics = Buffer.concat(stderr).toString("utf8");
          const output = Buffer.concat(stdout).toString("utf8") + diagnostics;
          // Launcher diagnostics can include host paths. Never retry without the sandbox.
          if (failed || code === null || diagnostics.startsWith("bwrap:")) {
            reject(new CodingToolError("Sandboxed test could not run or exceeded its time or output limit.", {
              category: "runtime_limit", tool: "task_test", executed: false, testName: name, exitCode: code,
            }));
          } else if (code !== 0) {
            reject(new CodingToolError(`Test failed (exit ${code}).\n${output}`, {
              category: "execution_failed", tool: "task_test", executed: true, testName: name, exitCode: code,
            }));
          } else {
            resolve(output.trim() || "Test passed.");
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
        const output = await getTask().test(name, signal);
        return {
          content: [{ type: "text" as const, text: output }],
          details: { outcome: { category: "passed", tool: "task_test", executed: true, testName: name, exitCode: 0 } satisfies CodingToolOutcome },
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
  pi.registerTool({
    name: "task_read", label: "Read task file", description: "Read an allowlisted UTF-8 file or inclusive one-based line range.",
    parameters: Type.Object({ path: Type.String(), start: Type.Optional(Type.Integer()), end: Type.Optional(Type.Integer()) }),
    async execute(_id, { path, start, end }) { return result(getTask().read(path, start, end)); },
  });
  pi.registerTool({
    name: "task_edit", label: "Edit task file", description: "Replace or create an allowlisted workspace-relative file with UTF-8 text.",
    parameters: Type.Object({ path: Type.String(), text: Type.String() }), executionMode: "sequential",
    async execute(_id, { path, text }) { getTask().edit(path, text); return result("File saved."); },
  });
  pi.registerTool({
    name: "task_list", label: "List task files", description: "List bounded readable workspace files under an optional path.",
    parameters: Type.Object({ path: Type.Optional(Type.String()) }),
    async execute(_id, { path }) { return result(JSON.stringify(getTask().list(path))); },
  });
  pi.registerTool({
    name: "task_search", label: "Search task files", description: "Find literal, case-sensitive text with path and line numbers.",
    parameters: Type.Object({ query: Type.String(), path: Type.Optional(Type.String()) }),
    async execute(_id, { query, path }) { return result(JSON.stringify(getTask().search(query, path))); },
  });
  pi.registerTool({
    name: "task_patch", label: "Patch task files", description: "Create files or replace unique exact text across multiple files (each path at most once per call).",
    parameters: Type.Object({ changes: Type.Array(Type.Union([
      Type.Object({ path: Type.String(), create: Type.String() }),
      Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String() }),
    ]), { minItems: 1, maxItems: 32 }) }),
    executionMode: "sequential",
    async execute(_id, { changes }) {
      try {
        getTask().patch(changes);
        return result("Files patched.");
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
