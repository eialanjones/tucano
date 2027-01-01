// What the account forecast needs and only the core can get: the readings as they come, each Claude login's plan
// type, and the team's pace. Both are computed settings fields, never stored (shared/account-forecast.ts uses them).
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spendRate, sizeOf } from '../shared/account-forecast'
import { checkKey, USUAL_LOGIN } from '../shared/accounts'
import type { Account, AccountType, Quota, Settings, SpendRate } from '../shared/types'
import type { Db } from './db'
import { accountDir } from './engines/detect'

const TIERS: Record<string, AccountType> = { default_claude_max_5x: 'premium', default_raven: 'standard' }
const TYPES_EVERY_MS = 5 * 60_000
const READ_BACK_MS = 8 * 24 * 60 * 60_000 // the pace may end 3 days back and reaches 3 more from there; the rest is margin

export class AccountForecastState {
  private types: Record<string, AccountType> = {}
  private typesAt = 0
  private pace: SpendRate | undefined
  private stale = true

  constructor(private deps: { db: Db; dataDir: string; accounts: () => Account[]; changed: () => void }) {}

  view(): Pick<Settings, 'accountPlanTypes' | 'accountPace'> {
    if (this.stale) this.measure()
    return {
      ...(Object.keys(this.types).length ? { accountPlanTypes: this.types } : {}),
      ...(this.pace ? { accountPace: this.pace } : {})
    }
  }

  // `manual`: the admin's types (settings.accountTypes), which win over the sign-in's.
  record(accountId: string | undefined, quota: Quota, manual: Settings['accountTypes']): void {
    const of = (w: Quota['fiveHour']): { used: number; resetsAt: number } | null => (w ? { used: w.utilization, resetsAt: w.resetsAt } : null)
    const short = of(quota.fiveHour)
    const week = of(quota.sevenDay)
    if (!short && !week) return
    const key = checkKey('claude', accountId ?? USUAL_LOGIN)
    if (this.deps.db.quotaReadings.add({ key, at: quota.at, size: sizeOf({ type: manual?.[key] ?? this.types[key] }), short, week })) this.stale = true
  }

  forget(id: string): void {
    const key = checkKey('claude', id)
    const { [key]: _gone, ...types } = this.types
    this.types = types
    this.deps.db.quotaReadings.remove(key)
    this.stale = true
  }

  // Each login's plan, from the one field of its .claude.json that says it; no credentials file is ever opened.
  async readTypes(now = false): Promise<void> {
    if (!now && Date.now() - this.typesAt < TYPES_EVERY_MS) return
    this.typesAt = Date.now()
    const usual = process.env['CLAUDE_CONFIG_DIR'] || homedir()
    const logins = [
      { key: checkKey('claude', USUAL_LOGIN), dir: usual },
      ...this.deps.accounts().filter((a) => a.engine === 'claude').map((a) => ({ key: checkKey('claude', a.id), dir: accountDir(this.deps.dataDir, a.id) }))
    ]
    const found = await Promise.all(logins.map(async ({ key, dir }) => [key, await this.typeIn(dir, this.types[key])] as const))
    const types = Object.fromEntries(found.filter((x): x is readonly [string, AccountType] => !!x[1]))
    if (Object.keys(types).length === Object.keys(this.types).length && Object.entries(types).every(([k, v]) => this.types[k] === v)) return
    this.types = types
    this.deps.changed()
  }

  // `before` stays when the file can't be read just now (the CLI may be writing it).
  private async typeIn(dir: string, before: AccountType | undefined): Promise<AccountType | undefined> {
    try {
      const file = JSON.parse(await readFile(join(dir, '.claude.json'), 'utf8')) as { oauthAccount?: { userRateLimitTier?: unknown } }
      const tier = file.oauthAccount?.userRateLimitTier
      return typeof tier === 'string' ? TIERS[tier] : undefined
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : before
    }
  }

  private measure(): void {
    this.stale = false
    const now = Date.now()
    this.pace = spendRate(this.deps.db.quotaReadings.since(now - READ_BACK_MS), now)
  }
}
