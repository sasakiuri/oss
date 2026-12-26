// SPDX-License-Identifier: Apache-2.0
import { copyLaneSignalContext, type LaneSignalContext } from '@/main/modules/lane-signal';
import { optionalText, requiredText, validTime } from '@/main/shared-infra/validation';

export type QualificationMalfunctionSignalStatus = 'ACTIVE' | 'CLEARED';

/** The Lane state captured when the athlete signalled. */
export type QualificationMalfunctionSignalContext = LaneSignalContext;

export interface QualificationMalfunctionSignalStateProps {
  readonly signalId: string;
  readonly status: QualificationMalfunctionSignalStatus;
  readonly context: QualificationMalfunctionSignalContext;
  readonly message?: string | null;
  readonly signalledAt: Date;
  readonly clearedAt?: Date | null;
  readonly clearedBy?: string | null;
}

/**
 * Lane-owned declaration that a possible firearm malfunction needs official attention.
 *
 * This state records only what the Lane observed when the athlete signalled. It does
 * not classify the malfunction, award a claim, stop firing, or change a timer.
 */
export class QualificationMalfunctionSignalState {
  private constructor(
    readonly signalId: string,
    readonly status: QualificationMalfunctionSignalStatus,
    readonly context: QualificationMalfunctionSignalContext,
    readonly message: string | null,
    readonly signalledAt: Date,
    readonly clearedAt: Date | null,
    readonly clearedBy: string | null,
  ) {
    Object.freeze(this);
  }

  static signal(input: {
    signalId?: string;
    context: QualificationMalfunctionSignalContext;
    message?: string | null;
    signalledAt?: Date;
  }): QualificationMalfunctionSignalState {
    return QualificationMalfunctionSignalState.create({
      signalId: input.signalId ?? crypto.randomUUID(),
      status: 'ACTIVE',
      context: input.context,
      message: input.message,
      signalledAt: input.signalledAt ?? new Date(),
    });
  }

  static create(props: QualificationMalfunctionSignalStateProps): QualificationMalfunctionSignalState {
    const context = copyLaneSignalContext(props.context);
    const signalledAt = validTime(props.signalledAt, 'signalledAt');
    const clearedAt = props.clearedAt ? validTime(props.clearedAt, 'clearedAt') : null;
    const clearedBy = optionalText(props.clearedBy);

    if (props.status === 'ACTIVE' && (clearedAt || clearedBy)) {
      throw new Error('An active qualification malfunction signal cannot contain clearance data');
    }
    if (props.status === 'CLEARED' && (!clearedAt || !clearedBy)) {
      throw new Error('A cleared qualification malfunction signal requires clearedAt and clearedBy');
    }
    if (clearedAt && clearedAt < signalledAt) {
      throw new Error('clearedAt cannot precede signalledAt');
    }

    const message = optionalText(props.message);
    if (message && message.length > 500) throw new Error('message must be at most 500 characters');

    return new QualificationMalfunctionSignalState(
      requiredText(props.signalId, 'signalId'),
      props.status,
      context,
      message,
      signalledAt,
      clearedAt,
      clearedBy,
    );
  }

  clear(clearedBy: string, clearedAt = new Date()): QualificationMalfunctionSignalState {
    if (this.status !== 'ACTIVE') throw new Error('No active qualification malfunction signal to clear');
    return QualificationMalfunctionSignalState.create({ ...this, status: 'CLEARED', clearedBy, clearedAt });
  }
}
