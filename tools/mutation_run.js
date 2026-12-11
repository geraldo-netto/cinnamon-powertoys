/*
 * The parts of a mutation run that are about running rather than mutating.
 *
 * tools/mutate.js is a program, so the suite cannot load it, and what it does
 * with its workspace and its workers had never been executed by any case. The
 * pieces that decide whether a run's answer means anything are here instead,
 * where the suite holds them to fixtures: what the workspace is a copy of,
 * and what one mutant's run of the suite said.
 */

const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;

/*
 * What of the project a baseline copy leaves out: its history and the
 * coverage run's own output. Neither is read by a case.
 *
 * Everything else goes. The copy used to be a list of the entries somebody
 * had remembered the cases reading, and it went on missing one - the workflow
 * the workflow cases read, then the licence and illustration the package
 * cases read - so an unmutated copy failed its own baseline and every
 * campaign stopped before its first mutant. A copy of everything is what the
 * ordinary suite runs against, and cannot fall behind it.
 */
const LEFT_OUT = [".git", ".coverage"];

/* The top-level entries of the project a baseline copy is made of, sorted. */
function baselineParts(root) {
    let names = [];
    let entries = Gio.File.new_for_path(root).enumerate_children(
        "standard::name", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    let info;
    while ((info = entries.next_file(null)) !== null) {
        if (LEFT_OUT.indexOf(info.get_name()) < 0)
            names.push(info.get_name());
    }
    entries.close(null);
    return names.sort();
}

/*
 * Copies the project into `work`, which has to exist. Answers null, or the
 * name of the part that could not be copied; the caller owns `work` either
 * way and removes it.
 */
function copyBaseline(root, work) {
    for (let part of baselineParts(root)) {
        let [, , , status] = GLib.spawn_sync(null,
            ["cp", "-a", root + "/" + part, work + "/" + part], null,
            GLib.SpawnFlags.SEARCH_PATH, null);
        if (status !== 0)
            return part;
    }
    return null;
}

/* ---------------------------------------------------------------- */
/* what a run said                                                   */

/* The suite runner's own statuses, and GNU timeout's: see tests/run.js. */
const RUNNER_FAILED = 1;
const TIMED_OUT = 124;
const TIMED_OUT_KILLED = 128 + 9;

/*
 * What one mutant's run of the suite says, from the wait status the child
 * watch was handed.
 *
 *   killed     the suite ran, and a case failed
 *   survived   the suite ran, and every case passed
 *   timeout    the bound ran out first - which a mutant that hangs the suite
 *              does, and so does a correct one on a slow or busy machine, so
 *              it says nothing either way
 *   error      the runner did not get as far as an answer: a usage error, no
 *              case selected, timeout or cjs failing to start, or a signal
 *              from outside
 *
 * Every nonzero status used to count as a kill, so a runner that could not
 * start, and a survivor that was merely slow, both raised the score.
 */
function outcome(waitStatus) {
    if ((waitStatus & 0x7f) !== 0)
        return "error";
    let status = (waitStatus >> 8) & 0xff;
    if (status === 0)
        return "survived";
    if (status === RUNNER_FAILED)
        return "killed";
    if (status === TIMED_OUT || status === TIMED_OUT_KILLED)
        return "timeout";
    return "error";
}

/*
 * The outcomes of a set of mutants, counted, and the score they make: killed
 * out of the mutants the suite gave an answer about. A timeout or an error is
 * no answer, so it is counted beside the score rather than in it.
 */
function tally(outcomes) {
    let counts = { killed: 0, survived: 0, timeout: 0, error: 0 };
    for (let entry of outcomes)
        counts[entry]++;
    counts.answered = counts.killed + counts.survived;
    return counts;
}

