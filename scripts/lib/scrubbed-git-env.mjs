// The one definition of "the process environment without git's own variables".
//
// A git hook exports GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and more into everything it spawns, and those
// override the repository git would discover from a working directory. A child that asks "which repository
// is this directory?" (or a test that runs `git init` in a temp folder) is then answered about the hook's
// repository instead (lesson L-037). Every git child process in a script or test must pass this as its env.
// Prefix filter, not a hand list: it also drops GIT_CONFIG*.
// Copied from RouteFlow scripts/lib/scrubbed-git-env.cjs (converted to an ES module); see factory/reuse-register.csv.

/** @param {NodeJS.ProcessEnv} [env] */
export function scrubbedGitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("GIT_")));
}
