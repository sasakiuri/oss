import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { incidentReportsService, irregularShotCasesService, scoringDecisionsService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData } from '@/renderer/services/serviceError';
import type {
  AddIrregularShotEvidencePayload,
  AppendIrregularShotCaseEntryPayload,
  CreateIrregularShotCasePayload,
  IrregularShotCaseDto,
  RangeIncidentReportDto,
  ResultScope,
  ScoringDecisionDto,
} from '@/shared/ipc/contracts';

/** A new case as the form holds it: the times are `datetime-local` values. */
export type IrregularShotCaseInput = Omit<CreateIrregularShotCasePayload, 'eventId' | 'competitionId' | 'resultScope'>;

/**
 * Commands of the irregular shot case workspace. Opening a case uses the panel's busy flag and resolves `true` once
 * the list shows the new case; the form then clears its draft. A case card keeps its own busy flag for the case
 * commands, so cards run their commands independently. Every command reports its error in the panel error and
 * resolves `true` when it succeeded.
 */
export interface IrregularShotCaseCommands {
  readonly create: (input: IrregularShotCaseInput) => Promise<boolean>;
  readonly addEvidence: (payload: AddIrregularShotEvidencePayload) => Promise<boolean>;
  readonly appendEntry: (payload: AppendIrregularShotCaseEntryPayload) => Promise<boolean>;
}

interface IrregularShotCaseRecords {
  /** Until the first list arrives, only cases saved on this visit are known. */
  readonly listed: boolean;
  readonly cases: readonly IrregularShotCaseDto[];
  /** Incident reports that are not void. */
  readonly reports: readonly RangeIncidentReportDto[];
  /** Active decisions, other than revocations, of this competition or of the whole event. */
  readonly decisions: readonly ScoringDecisionDto[];
}

const noRecords: IrregularShotCaseRecords = { listed: false, cases: [], reports: [], decisions: [] };

/**
 * Owns the irregular shot cases of one competition with the open incident reports and the active scoring decisions
 * they can resolve with. The records are one scoped query, so a response for another event, competition or result
 * scope is ignored. A command updates the case in the list without querying again.
 */
export function useIrregularShotCases({
  eventId,
  competitionId,
  resultScope,
}: {
  eventId: string;
  competitionId: string;
  resultScope: ResultScope;
}) {
  const { busy: saving, error, setError, run } = useAsyncAction();
  const query = useScopedQuery<IrregularShotCaseRecords>(`${eventId}:${competitionId}:${resultScope}`, {
    fetch: async () => {
      const [caseResponse, reportResponse, decisionResponse] = await Promise.all([
        irregularShotCasesService.list({ eventId, resultScope }),
        incidentReportsService.listByEvent({ eventId }),
        scoringDecisionsService.listByEvent({ eventId, resultScope }),
      ]);
      const listed = unwrap(caseResponse);
      const reportStatus = unwrap(reportResponse);
      const decisionList = unwrap(decisionResponse);
      return {
        listed: true,
        cases: listed.filter((value) => value.competitionId === competitionId),
        reports: reportStatus.reports.filter((report) => !report.voided),
        decisions: decisionList.decisions.filter(
          (decision) =>
            decision.active &&
            decision.type !== 'REVOCATION' &&
            (!decision.sourceCompetitionId || decision.sourceCompetitionId === competitionId),
        ),
      };
    },
    mergeResponse: (current, loaded) => {
      if (!current || current.listed) return loaded;
      const saved = new Set(current.cases.map(({ id }) => id));
      return { ...loaded, cases: [...loaded.cases.filter(({ id }) => !saved.has(id)), ...current.cases] };
    },
    setError,
  });
  const records = query.data ?? noRecords;

  const setCases = records.listed ? query.setNewest : query.set;
  const updateCases = (update: (cases: readonly IrregularShotCaseDto[]) => readonly IrregularShotCaseDto[]) =>
    setCases((current) => {
      const data = current ?? noRecords;
      return { ...data, cases: update(data.cases) };
    });

  const change = async (request: () => ReturnType<typeof irregularShotCasesService.appendEntry>) => {
    setError(null);
    try {
      const changed = unwrapData(await request(), 'Operation failed');
      updateCases((cases) => cases.map((item) => (item.id === changed.id ? changed : item)));
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    }
  };

  const commands: IrregularShotCaseCommands = {
    // The times are converted inside the command so that an invalid value is reported like a failed command.
    create: (input) =>
      run(async () => {
        const created = unwrap(
          await irregularShotCasesService.create({
            eventId,
            competitionId,
            resultScope,
            ...input,
            windowStartAt: new Date(input.windowStartAt).toISOString(),
            windowEndAt: new Date(input.windowEndAt).toISOString(),
            occurredAt: new Date(input.occurredAt).toISOString(),
          }),
        );
        updateCases((cases) => (cases.some(({ id }) => id === created.id) ? cases : [...cases, created]));
      }),
    addEvidence: (payload) => change(() => irregularShotCasesService.addEvidence(payload)),
    appendEntry: (payload) => change(() => irregularShotCasesService.appendEntry(payload)),
  };

  return { ...records, loading: query.loading, saving, error, load: query.reload, commands };
}
