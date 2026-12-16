import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

type LaneNameFields = Pick<DirectorLaneSnapshotDto, 'laneAlias' | 'laneId'>;
type FiringPointFields = Pick<DirectorLaneSnapshotDto, 'firingPointNumber' | 'laneAlias' | 'laneId'>;

/** The first eight characters of a Lane id. */
export function shortLaneId(laneId: string): string {
  return laneId.slice(0, 8);
}

/** The Lane alias, else the first eight characters of the Lane id. */
export function laneName(lane: LaneNameFields): string {
  return lane.laneAlias || shortLaneId(lane.laneId);
}

/** The alias of a Lane that may be unknown, else `Lane` and the first eight characters of its id. */
export function laneAliasOrReference(
  lane: Pick<DirectorLaneSnapshotDto, 'laneAlias'> | undefined,
  laneId: string,
): string {
  return lane?.laneAlias || `Lane ${shortLaneId(laneId)}`;
}

/** `FP <n>`, else the Lane alias, else the first eight characters of the Lane id. */
export function firingPointLabel(lane: FiringPointFields): string {
  return lane.firingPointNumber ? `FP ${lane.firingPointNumber}` : laneName(lane);
}

/** `Firing point <n>`, else the Lane alias, else the first eight characters of the Lane id. */
export function firingPointName(lane: FiringPointFields): string {
  return lane.firingPointNumber ? `Firing point ${lane.firingPointNumber}` : laneName(lane);
}

/** `Firing point <n> · <alias or short id>`, else the alias or short id. */
export function firingPointOptionLabel(lane: FiringPointFields): string {
  const name = laneName(lane);
  return lane.firingPointNumber ? `Firing point ${lane.firingPointNumber} · ${name}` : name;
}

/** `Firing point <n>`, else the Lane alias, else `Lane` and the first eight characters of the Lane id. */
export function firingPointOrLaneReference(lane: FiringPointFields): string {
  return lane.firingPointNumber ? `Firing point ${lane.firingPointNumber}` : laneAliasOrReference(lane, lane.laneId);
}

/** The firing point label followed by the assigned athlete, when there is one. */
export function laneLabel(lane: DirectorLaneSnapshotDto): string {
  const point = firingPointLabel(lane);
  return lane.assignment?.athlete ? `${point} · ${lane.assignment.athlete.name}` : point;
}

/** `laneLabel` of the Lane with this id, else the first eight characters of the id. */
export function laneLabelById(lanes: readonly DirectorLaneSnapshotDto[], laneId: string): string {
  const lane = lanes.find((candidate) => candidate.laneId === laneId);
  return lane ? laneLabel(lane) : shortLaneId(laneId);
}
