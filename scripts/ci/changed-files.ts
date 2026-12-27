import { $ } from 'bun'

/**
 * The files `git diff` lists between two revisions, or between one revision and the working tree. Without renames, a
 * moved file lists both its old and its new path. With -z, Git never quotes a name. Throws when Git cannot answer.
 */
export const changedFiles = async (...revisions: string[]) =>
  (await $`git diff --name-only --no-renames -z ${revisions} --`.quiet().text()).split('\0').filter((file) => file !== '')
