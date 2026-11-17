/** Verifier output. `check` is the spec's check number (docs/spec-v1.1.md "Verifier checks"). */
export type Verdict =
  | { result: 'AUTHORISED'; checks: CheckResult[] }
  | { result: 'NOT_AUTHORISED'; check: string; reason: string; checks: CheckResult[] };

export interface CheckResult {
  check: string;
  ok: boolean;
  detail: string;
}

export class CheckFailed extends Error {
  constructor(public readonly check: string, public readonly reason: string) {
    super(`check ${check}: ${reason}`);
    this.name = 'CheckFailed';
  }
}

/** Runs checks in order, stops at the first failure, and records what passed. */
export class CheckRunner {
  readonly checks: CheckResult[] = [];

  pass(check: string, detail: string) {
    this.checks.push({ check, ok: true, detail });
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
