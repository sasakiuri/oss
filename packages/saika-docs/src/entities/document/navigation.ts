// SPDX-License-Identifier: Apache-2.0
import type { DocumentRecord, NavigationGroup } from './model';

const featured = [
  ['/', 'マニュアルの入口'],
  ['/getting-started/', '導入と接続'],
  ['/documents/', '文書一覧'],
  ['/lane/', 'Lane 操作ガイド'],
  ['/director/', 'Director 操作ガイド'],
  ['/director/operations/', 'Director 運用ガイド'],
  ['/director/results/', 'Director 成績・データ保管ガイド'],
  ['/vista/requirements/', 'Vista の設定と表示'],
  ['/node/', 'Saika Node の導入と起動'],
  ['/common/glossary/', '用語集'],
] as const;

export function createNavigation(documents: readonly DocumentRecord[]) {
  const byHref = new Map(documents.map((doc) => [doc.href, doc]));
  const menu = new Map<string, NavigationGroup>();
  const listed = new Set<string>();

  function add(groupTitle: string, href: string, label: string) {
    if (listed.has(href) || !byHref.has(href)) return;
    listed.add(href);
    const group: NavigationGroup = menu.get(groupTitle) ?? { title: groupTitle, items: [] };
    group.items.push({ href, title: label });
    menu.set(groupTitle, group);
  }

  for (const [href, title] of featured) add('操作マニュアル', href, title);
  for (const group of byHref.get('/documents/')?.contents ?? []) {
    for (const item of group.items) {
      add(item.href.includes('/devices/') ? '機器の受信互換仕様' : group.title, item.href, item.title);
    }
  }
  // Keep newly created guides reachable before their first link is added to INDEX.md.
  for (const doc of documents) {
    const group = doc.sourcePath.includes('/devices/')
      ? '機器の受信互換仕様'
      : doc.sourcePath.includes('/')
        ? '管理・技術資料'
        : 'この文書について';
    add(group, doc.href, doc.title);
  }
  const groups = [...menu.values()];
  const ordered = groups.flatMap((group) => group.items.map(({ href }) => byHref.get(href)!));
  const positions = new Map(ordered.map((doc, index) => [doc.href, index]));

  function adjacentDocuments(href: string) {
    const index = positions.get(href);
    if (index === undefined) return { previous: undefined, next: undefined };
    return { previous: ordered[index - 1], next: ordered[index + 1] };
  }
  return { groups, ordered, adjacentDocuments };
}
