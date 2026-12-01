/** Verifier output. `check` is the spec's check number (docs/spec-v1.2.md "Verifier checks"). */
export type Verdict =
  | { result: 'AUTHORISED'; checks: CheckResult[] }
  | { result: 'NOT_AUTHORISED'; check: string; reason: string; checks: CheckResult[] };

export interface CheckResult {
  check: string;
  ok: boolean;
  detail: string;
  /** Not run because an input it needs is missing (another check failed, or the network didn't
   *  answer). Counts as not passed. `detail` says why in plain words. */
  skipped?: true;
  /** The check threw (network down, unreadable data) rather than finding a problem. */
  error?: true;
  /** Check 2d only: the statements the identity proof actually proved. */
  proven?: unknown[];
  /** Passed, but a person should see this (e.g. the machine's security status is out of date). */
  note?: string;
}

export class CheckFailed extends Error {
  constructor(public readonly check: string, public readonly reason: string) {
    super(`check ${check}: ${reason}`);
    this.name = 'CheckFailed';
  }
}

/**
 * The verdict over independently run checks: AUTHORISED only if every check passed. The reported
 * check is the first real failure; if nothing failed but something couldn't be checked, that.
 */
export function verdictOf(checks: CheckResult[]): Verdict {
  const failed = checks.find((c) => !c.ok && !c.skipped) ?? checks.find((c) => !c.ok);
  return failed ? { result: 'NOT_AUTHORISED', check: failed.check, reason: failed.detail, checks } : { result: 'AUTHORISED', checks };
}

/** Runs checks in order, stops at the first failure, and records what passed. */
export class CheckRunner {
  readonly checks: CheckResult[] = [];

  pass(check: string, detail: string, note?: string) {
    this.checks.push({ check, ok: true, detail, ...(note ? { note } : {}) });
  }

  fail(check: string, reason: string): never {
    this.checks.push({ check, ok: false, detail: reason });
    throw new CheckFailed(check, reason);
  }

  require(cond: unknown, check: string, reason: string): asserts cond {
    if (!cond) this.fail(check, reason);
  }

  async run(body: (r: CheckRunner) => Promise<void>): Promise<Verdict> {
    try {
      await body(this);
      return { result: 'AUTHORISED', checks: this.checks };
    } catch (e) {
      if (e instanceof CheckFailed) return { result: 'NOT_AUTHORISED', check: e.check, reason: e.reason, checks: this.checks };
      const msg = e instanceof Error ? e.message : String(e);
      const check = this.checks.length ? `after ${this.checks[this.checks.length - 1]!.check}` : 'input';
      this.checks.push({ check, ok: false, detail: msg });
      return { result: 'NOT_AUTHORISED', check, reason: msg, checks: this.checks };
    }
  }
}
