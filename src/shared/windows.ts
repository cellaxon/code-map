// For launchers that are .cmd files on Windows, which only cmd.exe can run. The current folder is that of
// the project, and what is in there must not be run in place of the program that is meant.
export const CMD = process.env.ComSpec ?? 'cmd.exe'
/** Has cmd.exe look for programs in PATH only, not in the current folder first. */
export const NOT_FROM_HERE = { NoDefaultCurrentDirectoryInExePath: '1' }
