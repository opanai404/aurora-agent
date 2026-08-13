// ─────────────────────────────────────────────────────────────
// AURORA · runtime configuration
// SPDX-License-Identifier: MIT
// ─────────────────────────────────────────────────────────────

import { AuroraError } from "./errors.js";

export interface TracingConfig {
  enabled: boolean;
  serviceName: string;
  serviceVersion: string;
  /** OTLP/HTTP traces endpoint; unset falls back to console export. */
  exporterEndpoint?: string;
  /** Trace sampling ratio in [0, 1]. */
  sampleRatio: number;
}

export interface AuroraConfig {
  /** Max number of DAG tasks that may execute concurrently. */
  concurrency: number;
  /** Default per-task execution budget in milliseconds. */
  defaultTimeoutMs: number;
  /** Default extra attempts beyond the first. */
  defaultRetries: number;
  /** Base exponential backoff between retries, in milliseconds. */
  retryBackoffMs: number;
  /** Bounded queue size for event-bus observers (SSE consumers). */
  busBufferSize: number;
  /** Where run snapshots are written; unset disables checkpointing. */
  checkpointDir?: string;
  tracing: TracingConfig;
}

export const DEFAULT_CONFIG: AuroraConfig = {
  concurrency: 8,
  defaultTimeoutMs: 60_000,
  defaultRetries: 2,
  retryBackoffMs: 250,
  busBufferSize: 1024,
  tracing: {
    enabled: true,
    serviceName: "aurora",
    serviceVersion: "0.1.0",
    sampleRatio: 1.0,
  },
};

export function defaultConfig(): AuroraConfig {
  // structuredClone keeps callers from mutating the shared defaults.
  return structuredClone(DEFAULT_CONFIG);
}

/**
 * Constructor options: any subset of {@link AuroraConfig}, with the tracing
 * object accepting a partial config of its own.
 */
export type AuroraInitOptions = Partial<Omit<AuroraConfig, "tracing">> & {
  tracing?: Partial<TracingConfig>;
};

/**
 * Builds a config from `AURORA_*` environment variables. Values are validated
 * and clamped to sane ranges; a malformed variable is a hard error rather than
 * a silent misconfiguration.
 */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env as Readonly<
    Record<string, string | undefined>
  >,
): AuroraConfig {
  const config = defaultConfig();

  config.concurrency = intFromEnv(env, "AURORA_CONCURRENCY", config.concurrency, 1, 1024);
  config.defaultTimeoutMs = intFromEnv(
    env,
    "AURORA_DEFAULT_TIMEOUT_MS",
    config.defaultTimeoutMs,
    1,
    86_400_000,
  );
  config.defaultRetries = intFromEnv(env, "AURORA_DEFAULT_RETRIES", config.defaultRetries, 0, 64);
  config.retryBackoffMs = intFromEnv(
    env,
    "AURORA_RETRY_BACKOFF_MS",
    config.retryBackoffMs,
    0,
    60_000,
  );
  config.busBufferSize = intFromEnv(
    env,
    "AURORA_BUS_BUFFER_SIZE",
    config.busBufferSize,
    16,
    1_000_000,
  );

  const checkpointDir = env.AURORA_CHECKPOINT_DIR;
  if (checkpointDir !== undefined && checkpointDir.trim().length > 0) {
    config.checkpointDir = checkpointDir.trim();
  }

  config.tracing.enabled = boolFromEnv(env, "AURORA_TRACING_ENABLED", config.tracing.enabled);
  config.tracing.sampleRatio = numberFromEnv(
    env,
    "AURORA_SAMPLE_RATIO",
    config.tracing.sampleRatio,
    0,
    1,
  );

  const endpoint = env.AURORA_OTEL_EXPORTER_ENDPOINT;
  if (endpoint !== undefined && endpoint.trim().length > 0) {
    config.tracing.exporterEndpoint = endpoint.trim();
  }
  const serviceName = env.AURORA_SERVICE_NAME;
  if (serviceName !== undefined && serviceName.trim().length > 0) {
    config.tracing.serviceName = serviceName.trim();
  }

  return config;
}

function intFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new AuroraError(`AURORA_* variable ${key} must be an integer, got "${raw}"`);
  }
  return clamp(value, min, max, key);
}

function numberFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new AuroraError(`AURORA_* variable ${key} must be a number, got "${raw}"`);
  }
  return clamp(value, min, max, key);
}

function boolFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback: boolean,
): boolean {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new AuroraError(`AURORA_* variable ${key} must be a boolean, got "${raw}"`);
}

function clamp(value: number, min: number, max: number, key: string): number {
  if (value < min || value > max) {
    throw new AuroraError(`AURORA_* variable ${key} must be within [${min}, ${max}], got ${value}`);
  }
  return value;
}
