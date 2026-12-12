#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { TaskBudget } from "../src/cost.ts";
import { recommendWithJev } from "../src/jev.ts";
import { parsePolicy } from "../src/policy.ts";

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const root = resolve(import.meta.dirname, "..");
const policyPath = join(root, "benchmark-jev-policy.json");

const parsed = parsePolicy(JSON.parse(readFileSync(policyPath, "utf8")));
if (!parsed.config?.classifier) {
  console.error("Invalid benchmark-jev-policy.json:", parsed.error ?? "missing classifier");
  process.exit(1);
}
const cls = parsed.config.classifier;
if (cls.provider !== "opencode" || cls.id !== "jev-1.13-free" || cls.strict !== true
  || cls.rateCard?.input !== 0 || cls.rateCard?.output !== 0) {
  console.error("Refusing execution: policy must strictly pin zero-cost opencode/jev-1.13-free.");
  process.exit(1);
}
if ((process.env.ROUTED_HARNESS_JEV_PROVIDER && process.env.ROUTED_HARNESS_JEV_PROVIDER !== "opencode")
  || (process.env.ROUTED_HARNESS_JEV_MODEL && process.env.ROUTED_HARNESS_JEV_MODEL !== "jev-1.13-free")) {
  console.error("Refusing paid or alternate Jev model substitution from environment overrides.");
  process.exit(1);
}

const tempAuthDir = mkdtempSync(join(tmpdir(), "routed-jev-smoke-"));
try {
  const runtime = await ModelRuntime.create({
    authPath: join(tempAuthDir, "auth.json"),
    modelsPath: null,
    allowModelNetwork: false,
  });
  const registry = new ModelRegistry(runtime);
  const model = registry.findOfType("classifier", "opencode", "jev-1.13-free");
  if (!model || model.cost.input !== 0 || model.cost.output !== 0) {
    console.error("Pinned zero-cost model opencode/jev-1.13-free is unavailable or non-zero in Pi catalog.");
    process.exitCode = 1;
  } else if (dryRun) {
    console.log(JSON.stringify({
      mode: "dry_run",
      policyPath,
      classifier: `${model.provider}/${model.id}`,
      api: model.api,
      baseUrl: model.baseUrl,
      strictNonSubstitution: true,
      allowUnknownScope: Boolean(cls.allowUnknownScope),
      allowSensitiveScope: Boolean(cls.allowSensitiveScope),
      catalogCost: model.cost,
      referenceRateCard: cls.rateCard,
      envKeyPresent: Boolean(process.env.OPENCODE_API_KEY),
      authConfigured: registry.hasConfiguredAuth(model),
    }, null, 2));
  } else if (!process.env.OPENCODE_API_KEY || !process.env.OPENCODE_API_KEY.trim()) {
    console.error("Set OPENCODE_API_KEY in your private environment before running live-jev-smoke.");
    process.exitCode = 1;
  } else if (!registry.hasConfiguredAuth(model)) {
    console.error("Pi ModelRegistry did not detect configured opencode authentication from OPENCODE_API_KEY.");
    process.exitCode = 1;
  } else {
    const budget = new TaskBudget();
    const outcome = await recommendWithJev({
      context: {
        reason: "user",
        complexity: "unknown",
        scope: "ordinary",
        workType: "unknown",
        previousModel: null,
        tools: {
          results: 0, openFailures: 0, failedTestCommands: 0, repeatedFailures: 0, recoveredTestCommands: 0,
          preEditReproductionFailures: 0, postEditRepairFailures: 0, repeatedFailuresWithoutProgress: 0,
          regressionFailures: 0, validationFailures: 0, editedFiles: 0, repeatedFileEdits: 0, workspaceRevision: 0,
        },
        diagnostics: { phase: "none", workspaceRevision: 0, latestFingerprint: null, unresolvedTests: 0, latestAction: "none" },
      },
      promptText: "Inspect app/merge.py and fix the overlapping interval merge bug verified by the unit tests.",
      registry,
      policyConfig: parsed.config,
      budget,
      ceilingUsd: parsed.config.referenceCostCeilingUsd,
      referenceCosts: true,
      preferredProvider: "opencode",
      preferredId: "jev-1.13-free",
    });

    console.log(JSON.stringify({
      mode: "live_smoke",
      classifier: outcome.classifier ? `${outcome.classifier.provider}/${outcome.classifier.id}` : "opencode/jev-1.13-free",
      strictNonSubstitution: true,
      usedJev: outcome.usedJev,
      cancelled: outcome.cancelled,
      answers: outcome.classifier?.answers ?? null,
      recommendation: {
        engine: outcome.recommendation.engine,
        tier: outcome.recommendation.tier,
        thinkingLevel: outcome.recommendation.thinkingLevel,
        confidence: outcome.recommendation.confidence,
        reason: outcome.recommendation.reason,
      },
      latencyMs: outcome.classifier?.latencyMs ?? null,
      potentiallyBillable: outcome.classifier?.potentiallyBillable ?? false,
      usage: outcome.classifier?.usage ?? null,
      reconciliation: outcome.classifier?.reconciliation ?? null,
      budget: budget.snapshot(parsed.config.referenceCostCeilingUsd, true),
      fallback: outcome.fallback,
    }, null, 2));

    if (!outcome.usedJev) process.exitCode = 1;
  }
} finally {
  rmSync(tempAuthDir, { recursive: true, force: true });
}
