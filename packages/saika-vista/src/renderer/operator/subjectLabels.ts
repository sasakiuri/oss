// SPDX-License-Identifier: Apache-2.0
import type { SourceView } from '../../shared/model';

/** Run numbers restart for each competition. Keep the operator's reference
 * stable across catalog reordering without changing saved or audience labels. */
export function operatorSubjects(subjects: SourceView['catalog']['subjects']) {
  const groups = new Map<string, string[]>();
  for (const { id, label } of subjects) {
    const name = label.trim().replace(/\s+/gu, ' ');
    const group = groups.get(name);
    if (group) group.push(id);
    else groups.set(name, [id]);
  }
  const prefixes = new Map<string, string>();
  for (const ids of groups.values()) {
    if (ids.length === 1) continue;
    const shortened = ids.map((id) => (id.length > 16 ? `…${Array.from(id).slice(-8).join('')}` : id));
    const references = new Set(shortened).size === ids.length ? shortened : ids;
    ids.forEach((id, index) => prefixes.set(id, `[${references[index]}] `));
  }
  return subjects.map((subject) => ({ ...subject, prefix: prefixes.get(subject.id) ?? '' }));
}
