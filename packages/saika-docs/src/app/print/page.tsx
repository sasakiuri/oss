// SPDX-License-Identifier: Apache-2.0
import { bookAnchors } from '@/entities/document/book-anchors';
import { getDocuments } from '@/entities/document/server/repository';
import { DocumentMarkdown } from '@/features/reading/markdown';
import { site } from '@/shared/config/site';

export const metadata = { title: '印刷用マニュアル', robots: { index: false, follow: false } };
export default function Page() {
  const documents = getDocuments();
  const book = bookAnchors(documents.map((document) => document.href));
  return (
    <main id="main-content" className="print-book min-w-0">
      <h1>{site.name} マニュアル</h1>
      <p>Version {site.version}</p>
      <h2 id="book-contents">目次</h2>
      <ol aria-labelledby="book-contents">
        {documents.map(({ href, title }) => (
          <li key={href}>
            <a href={book.link(href, '')}>{title}</a>
          </li>
        ))}
      </ol>
      {documents.map((document) => (
        <section
          key={document.href}
          id={book.chapter(document.href)}
          className="print-chapter"
          data-document-href={document.href}
        >
          {document.headings[0]?.depth !== 1 && <h2>{document.title}</h2>}
          <DocumentMarkdown document={document} book={book} />
          <a
            href="#book-contents"
            className="text-subtle mt-6 inline-block text-sm underline underline-offset-4 print:hidden"
          >
            目次へ戻る
          </a>
        </section>
      ))}
    </main>
  );
}
