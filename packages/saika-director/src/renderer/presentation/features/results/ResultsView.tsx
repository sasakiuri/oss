import { ResultsRound } from './ResultsRound';
import { useResultsView } from './useResultsView';

interface ResultsViewProps {
  eventId: string;
  eventName?: string;
  round?: string;
  /** The results board marks the view read-only; it has no operator tools in any case. */
  readOnly?: true;
}

/** The read-only results of one event round. The results board shows it; `ResultsWorkspace` adds the operator tools. */
export function ResultsView({ eventId, eventName, round = 'Qualification' }: ResultsViewProps) {
  const view = useResultsView(eventId, eventName, round);
  return <ResultsRound view={view} />;
}
