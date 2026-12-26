// SPDX-License-Identifier: Apache-2.0
import type { ILaneSignalRepository, LaneSignalState } from '../domain/LaneSignal';

/** What sets one Lane-owned signal apart: the field that identifies it, its declaration and its error messages. */
interface LaneSignalDefinition<State, Declaration, IdKey extends string> {
  /** The state field that identifies a signal; a clearance names the signal under the same field. */
  readonly idKey: IdKey;
  readonly declare: (declaration: Declaration) => State;
  readonly errors: {
    readonly alreadyActive: (activeId: string) => string;
    readonly noneActive: string;
    readonly mismatch: (requestedId: string, activeId: string) => string;
  };
}

/**
 * Keeps the current state of one Lane-owned signal. At most one signal is active; its declaration and its
 * clearance are appended to the repository, and only the active signal can be cleared, by its id.
 */
export class LaneSignalService<
  State extends LaneSignalState<State> & Readonly<Record<IdKey, string>>,
  Declaration,
  IdKey extends string,
> {
  private state: State | null;

  constructor(
    private readonly repository: ILaneSignalRepository<State>,
    private readonly definition: LaneSignalDefinition<State, Declaration, IdKey>,
  ) {
    this.state = repository.getCurrent();
  }

  getState(): State | null {
    return this.state;
  }

  declare(declaration: Declaration): State {
    if (this.state?.status === 'ACTIVE') {
      throw new Error(this.definition.errors.alreadyActive(this.state[this.definition.idKey]));
    }
    const state = this.definition.declare(declaration);
    this.repository.appendActive(state);
    this.state = state;
    return state;
  }

  clear(clearance: Readonly<Record<IdKey, string>> & { readonly clearedBy: string }): State {
    const { idKey, errors } = this.definition;
    if (!this.state || this.state.status !== 'ACTIVE') throw new Error(errors.noneActive);
    const activeId: string = this.state[idKey];
    const requestedId: string = clearance[idKey];
    if (activeId !== requestedId) throw new Error(errors.mismatch(requestedId, activeId));
    const state = this.state.clear(clearance.clearedBy);
    this.repository.appendCleared(state);
    this.state = state;
    return state;
  }
}
