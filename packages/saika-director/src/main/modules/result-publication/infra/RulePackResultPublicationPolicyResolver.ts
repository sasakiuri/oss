import type { ResultScope } from '@/shared/ipc/contracts';
import type { RulePackRegistry } from '@sasakiuri/saika-rules';
import type { IEventDefinitionReader } from '@/main/modules/championship';
import type { IResultPublicationPolicyResolver, ResultPublicationPolicy } from '../application/ResultPublicationPorts';

/** Resolves publication timing by the version pinned to the event definition. */
export class RulePackResultPublicationPolicyResolver implements IResultPublicationPolicyResolver {
  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'get'>,
    private readonly rulePacks: RulePackRegistry,
    private readonly fallback: ResultPublicationPolicy,
  ) {}

  async resolve(eventId: string, _resultScope: ResultScope): Promise<ResultPublicationPolicy> {
    const definition = this.events.get(eventId);
    if (!definition.rulePackId) return this.fallback;
    const publication = this.rulePacks.getById(definition.rulePackId).capabilities.publication;
    if (!publication) return this.fallback;
    return { scoreProtestWindowMs: publication.scoreProtestWindowSeconds * 1000 };
  }
}
