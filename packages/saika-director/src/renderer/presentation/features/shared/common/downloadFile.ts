// SPDX-License-Identifier: Apache-2.0

/** Saves `blob` as the file `name` through a detached link and revokes its object URL once the download starts. */
export function downloadFile(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}
