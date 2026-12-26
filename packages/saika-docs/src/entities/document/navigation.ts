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
  ['/common/glossary/', '用語集'],
] as const;

export function createNavigation(documents: readonly DocumentRecord[]) {
  const guideUrls = new Set<string>(featured.map(([href]) => href));
  const technical: NavigationGroup = { title: '管理・技術資料', items: [] };
  const devices: NavigationGroup = { title: '機器の受信互換仕様', items: [] };
  const about: NavigationGroup = { title: 'この文書について', items: [] };

  for (const doc of documents) {
    if (guideUrls.has(doc.href)) continue;
    const group = doc.sourcePath.includes('/devices/') ? devices : doc.sourcePath.includes('/') ? technical : about;
    group.items.push({ href: doc.href, title: doc.title });
  }
  const groups: NavigationGroup[] = [
    { title: '操作マニュアル', items: featured.map(([href, title]) => ({ href, title })) },
    technical,
    devices,
    about,
  ];

  const byHref = new Map(documents.map((doc) => [doc.href, doc]));
  const positions = new Map<string, number>();
  const ordered = groups
    .flatMap((group) => group.items)
    .map(({ href }, index) => {
      positions.set(href, index);
      return byHref.get(href);
    });

  function adjacentDocuments(href: string) {
    const index = positions.get(href);
    if (index === undefined) return { previous: undefined, next: undefined };
    return { previous: ordered[index - 1], next: ordered[index + 1] };
  }
  return { groups, adjacentDocuments };
}
