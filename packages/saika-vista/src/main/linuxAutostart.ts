// SPDX-License-Identifier: Apache-2.0
import { posix } from 'node:path';

export function linuxAutostartEntry(executable: string): string {
  if (!posix.isAbsolute(executable) || /[\p{Cc}\p{Cs}]/u.test(executable)) {
    throw new Error('The application path is not supported for login startup');
  }
  // Encode both Exec quoting and Desktop Entry string escaping in one pass.
  const quote = (argument: string) =>
    `"${argument.replace(/[\\"`$%]/g, (character) => {
      if (character === '%') return '%%';
      if (character === '\\') return '\\\\\\\\';
      return `\\\\${character}`;
    })}"`;
  // GLib checks the executable before expanding %% field codes. Keep the
  // launcher fixed and pass the AppImage path as data, never as shell source.
  const command = ['/bin/sh', '-c', 'exec "$1"', 'saika-vista', executable].map(quote).join(' ');
  return `[Desktop Entry]\nType=Application\nName=Saika Vista\nExec=${command}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`;
}
