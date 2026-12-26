import { defineRulePack, type RulePack } from './RulePack';
import { isIsoDate } from './validation/primitives';

export class RulePackRegistry {
  private readonly packsById = new Map<string, RulePack>();

  constructor(packs: readonly RulePack[] = []) {
    for (const pack of packs) this.register(pack);
  }

  register(pack: RulePack): void {
    if (this.packsById.has(pack.id)) throw new Error(`Rule Pack "${pack.id}" is already registered`);
    this.packsById.set(pack.id, defineRulePack(pack));
  }

  getById(id: string): RulePack {
    const pack = this.packsById.get(id);
    if (!pack) throw new Error(`Rule Pack "${id}" is not registered`);
    return pack;
  }

  findForEvent(eventCode: string, effectiveOn: string): RulePack | null {
    if (!isIsoDate(effectiveOn)) return null;
    let latest: RulePack | null = null;
    for (const pack of this.packsById.values()) {
      const { effectiveFrom, effectiveUntil } = pack.authority;
      if (
        pack.eventCode !== eventCode ||
        effectiveFrom > effectiveOn ||
        (effectiveUntil !== undefined && effectiveUntil < effectiveOn)
      )
        continue;
      if (!latest || effectiveFrom.localeCompare(latest.authority.effectiveFrom) > 0) latest = pack;
    }
    return latest;
  }

  getAll(): RulePack[] {
    return [...this.packsById.values()];
  }
}
