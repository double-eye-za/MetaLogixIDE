/**
 * Generates metaIDE's zsh startup files. metaIDE starts zsh with `ZDOTDIR` pointing at these and the
 * user's own value in `METAIDE_USER_ZDOTDIR`. Each file puts the user's `ZDOTDIR` back, sources the
 * user's file of the same name, notes any `ZDOTDIR` change the user made, and hands back to our
 * directory so zsh reads our next file. The last file zsh reads restores the user's `ZDOTDIR`, drops
 * `METAIDE_USER_ZDOTDIR` and defines the agent functions. The exit status of the user's files is kept.
 * Pure and static: no path or user data is interpolated.
 */
import { agentFunctions } from './functions';

/** Value of `METAIDE_USER_ZDOTDIR` meaning "ZDOTDIR was unset"; not an absolute path, so no real directory equals it. */
export const ZDOTDIR_UNSET = '<unset>';

/** The per-user zsh startup files, in the order zsh reads them. */
export const ZSH_STARTUP_FILES = ['.zshenv', '.zprofile', '.zshrc', '.zlogin'] as const;
/** One of the zsh startup file names in `ZSH_STARTUP_FILES`. */
export type ZshStartupFile = (typeof ZSH_STARTUP_FILES)[number];

const USER_DIR = '"${ZDOTDIR-$HOME}"';
const USER_WAS_UNSET = `\${+METAIDE_USER_ZDOTDIR} == 0 || $METAIDE_USER_ZDOTDIR == '${ZDOTDIR_UNSET}'`;
const RESTORE_STATUS = '() { unset _metaide_rc; return $1; } "$_metaide_rc"';

/** The condition under which zsh will still read another of our files after this one. */
const MORE_TO_READ: Record<ZshStartupFile, string | null> = {
  '.zshenv': '-o rcs && ( -o login || -o interactive )',
  '.zprofile': '-o rcs',
  '.zshrc': '-o rcs && -o login',
  '.zlogin': null,
};

function sourceUserFile(name: ZshStartupFile): string[] {
  const file = `"\${ZDOTDIR-$HOME}/${name}"`;
  return [
    '_metaide_rc=$?',
    '_metaide_zd=$ZDOTDIR',
    `if [[ ${USER_WAS_UNSET} ]]; then`,
    '  unset ZDOTDIR',
    'else',
    '  ZDOTDIR=$METAIDE_USER_ZDOTDIR',
    'fi',
    `if [[ ${USER_DIR} != "$_metaide_zd" && -r ${file} ]]; then`,
    `  source ${file}`,
    '  _metaide_rc=$?',
    'fi',
    `if (( \${+ZDOTDIR} )); then METAIDE_USER_ZDOTDIR=$ZDOTDIR; else METAIDE_USER_ZDOTDIR='${ZDOTDIR_UNSET}'; fi`,
  ];
}

/** `ZDOTDIR` already holds the user's value here (set before their file ran, or changed by it). */
const FINALISE = [
  'unset METAIDE_USER_ZDOTDIR _metaide_zd',
  agentFunctions('zsh').trimEnd(),
];

function handOver(name: ZshStartupFile): string[] {
  const more = MORE_TO_READ[name];
  if (more === null) return FINALISE;
  return [
    `if [[ ${more} ]]; then`,
    '  ZDOTDIR=$_metaide_zd',
    '  unset _metaide_zd',
    'else',
    ...FINALISE,
    'fi',
  ];
}

/** The content of our startup file `name`. */
export function zshStartupFile(name: ZshStartupFile): string {
  return [
    `# metaIDE shell integration (${name}). Written by metaIDE; changes are overwritten.`,
    ...sourceUserFile(name),
    ...handOver(name),
    RESTORE_STATUS,
    '',
  ].join('\n');
}
