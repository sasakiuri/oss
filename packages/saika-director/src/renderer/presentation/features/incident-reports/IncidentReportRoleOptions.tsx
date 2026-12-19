import { INCIDENT_REPORT_OFFICIAL_ROLES } from '@/shared/ipc/contracts/incidentReports.contract';
const ROLE_LABELS: Record<(typeof INCIDENT_REPORT_OFFICIAL_ROLES)[number], string> = {
  RANGE_OFFICER: 'Range Officer',
  COMPETITION_JURY_MEMBER: 'Competition Jury Member',
  RTS_OFFICER: 'RTS Officer',
  RTS_JURY_MEMBER: 'RTS Jury Member',
  RANKING_TECHNICAL_OFFICER: 'Ranking Technical Officer',
  OTHER_OFFICIAL: 'Other Official',
};
/** The official roles of a Range Incident Report, as options of a role `<select>`. */
export function RoleOptions() {
  return (
    <>
      {INCIDENT_REPORT_OFFICIAL_ROLES.map((value) => (
        <option key={value} value={value}>
          {ROLE_LABELS[value]}
        </option>
      ))}
    </>
  );
}
