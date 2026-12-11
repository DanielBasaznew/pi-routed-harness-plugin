import { spawn } from "node:child_process";
import type { Writable } from "node:stream";
import {
  closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdtempSync, mkdirSync, openSync,
  readFileSync, readSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { validPath } from "./scope.ts";
import { harborTestSeccomp } from "./harbor-test-seccomp.ts";

const maxFileBytes = 64 * 1024;
const denied = "Coding task file access denied.";
const protectedPart = /^(?:\.|.*(?:verif|secret|credential|token|password|private[-_]?key|api[-_]?key)|auth(?:[-_.]|$)|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12|pfx)$)/i;
const safePath = (path: unknown): path is string =>
  validPath(path) && !isAbsolute(path) && !path.split("/").some((part) => protectedPart.test(part));
export const codingTools = ["task_read", "task_edit", "task_test"];
export const localCodingApi = "routed-harness-local-coding";

type Manifest = {
  read: string[];
  edit: string[];
  tests: Record<string, string>;
  deadlineMs: number;
  maxTurns: number;
};

export class CodingTask {
  private readonly rootFd: number;
  private readonly deadline: number;
  private turns = 0;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  readonly root: string;
  private readonly manifest: Manifest;
  private readonly testFilter: Buffer | undefined;

  constructor(root: string, manifest: Manifest, harborDocker = false) {
    if (process.platform !== "linux" || !isAbsolute(root) || realpathSync(root) !== root || root === "/"
      || !Array.isArray(manifest.read) || !Array.isArray(manifest.edit)
      || manifest.read.length > 128 || manifest.edit.length > 128
      || ![...manifest.read, ...manifest.edit].every(safePath)
      || !manifest.tests || typeof manifest.tests !== "object" || Array.isArray(manifest.tests)
      || !Object.entries(manifest.tests).every(([name, path]) =>
        /^[a-z0-9_-]+$/i.test(name) && safePath(path) && manifest.read.includes(path) && /\.[cm]?js$/.test(path))
      || !Number.isSafeInteger(manifest.deadlineMs) || manifest.deadlineMs < 1 || manifest.deadlineMs > 2_147_483_647
      || !Number.isSafeInteger(manifest.maxTurns) || manifest.maxTurns < 1) {
      throw new Error("Invalid coding task workspace or manifest.");
    }
    this.root = root;
    this.manifest = structuredClone(manifest);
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

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    closeSync(this.rootFd);
  }

  private remainingMs() {
    return this.deadline - performance.now();
  }

  private access<T>(path: string, flags: number, action: (fd: number) => T): T {
    const handles: number[] = [];
    try {
      const parts = path.split("/");
      const file = parts.pop()!;
      let parent = this.rootFd;
      for (const part of parts) {
        parent = openSync(`/proc/self/fd/${parent}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        handles.push(parent);
      }
      const target = `/proc/self/fd/${parent}/${file}`;
      const guarded = flags | constants.O_NOFOLLOW | constants.O_NONBLOCK;
      let fd: number;
      try {
        if (!lstatSync(target).isFile()) throw new Error(denied);
        fd = openSync(target, guarded);
      } catch (error) {
        if (flags !== constants.O_WRONLY || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        fd = openSync(target, guarded | constants.O_CREAT | constants.O_EXCL, 0o600);
      }
      handles.push(fd);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxFileBytes) throw new Error(denied);
      return action(fd);
    } catch {
      throw new Error(denied);
    } finally {
      for (const fd of handles.reverse()) closeSync(fd);
    }
  }

  read(path: string): string {
    this.checkTime();
    if (!safePath(path) || !this.manifest.read.includes(path)) throw new Error(denied);
    return this.access(path, constants.O_RDONLY, (fd) => {
      const buffer = Buffer.alloc(maxFileBytes + 1);
      let size = 0;
      while (size < buffer.length) {
        const count = readSync(fd, buffer, size, buffer.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > maxFileBytes) throw new Error(denied);
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
    });
  }

  edit(path: string, text: string): void {
    this.checkTime();
    if (!safePath(path) || !this.manifest.edit.includes(path) || Buffer.byteLength(text) > maxFileBytes) throw new Error(denied);
    this.access(path, constants.O_WRONLY, (fd) => {
      writeFileSync(fd, text);
      ftruncateSync(fd, Buffer.byteLength(text));
    });
  }

  async test(name: string, signal?: AbortSignal): Promise<string> {
    this.checkTime();
    if (!Object.hasOwn(this.manifest.tests, name)) throw new Error("Coding task test is not allowed.");
    const entry = this.manifest.tests[name];
    const snapshot = mkdtempSync(join(tmpdir(), "routed-coding-"));
    try {
      for (const path of this.manifest.read) {
        const text = this.read(path);
        const dest = join(snapshot, path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, text);
      }
      const libraries = (process.report!.getReport() as { sharedObjects: string[] }).sharedObjects
        .filter((path) => /^\/(?:usr\/)?lib(?:64)?\//.test(path));
      const namespaceLock = this.testFilter ? ["--assert-userns-disabled", "--seccomp", "3"] : ["--disable-userns"];
      const args = ["--unshare-all", "--unshare-user", ...namespaceLock, "--die-with-parent", "--clearenv",
        "--ro-bind", snapshot, "/task", "--ro-bind", process.execPath, "/runtime/node",
        ...libraries.flatMap((path) => ["--ro-bind", path, path]),
        "--chdir", "/task", "--", "/runtime/node", `/task/${entry}`];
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
            reject(new Error("Sandboxed test could not run or exceeded its time or output limit."));
          } else if (code !== 0) {
            reject(new Error(`Test failed (exit ${code}).\n${output}`));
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

export function installCodingTools(pi: ExtensionAPI, getTask: () => CodingTask) {
  const result = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });
  pi.registerTool({
    name: "task_read", label: "Read task file", description: "Read an allowlisted UTF-8 file by workspace-relative path.",
    parameters: Type.Object({ path: Type.String() }),
    async execute(_id, { path }) { return result(getTask().read(path)); },
  });
  pi.registerTool({
    name: "task_edit", label: "Edit task file", description: "Replace or create an allowlisted workspace-relative file with UTF-8 text.",
    parameters: Type.Object({ path: Type.String(), text: Type.String() }), executionMode: "sequential",
    async execute(_id, { path, text }) { getTask().edit(path, text); return result("File saved."); },
  });
  pi.registerTool({
    name: "task_test", label: "Run task test", description: "Run an operator-approved Node test by name in an isolated workspace snapshot.",
    parameters: Type.Object({ name: Type.String() }), executionMode: "sequential",
    async execute(_id, { name }, signal) { return result(await getTask().test(name, signal)); },
  });
}
