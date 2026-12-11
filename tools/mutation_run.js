/*
 * The parts of a mutation run that are about running rather than mutating.
 *
 * tools/mutate.js is a program, so the suite cannot load it, and what it does
 * with its workspace and its workers had never been executed by any case. The
 * pieces that decide whether a run's answer means anything are here instead,
 * where the suite holds them to fixtures: what the workspace is a copy of,
 * what one mutant's run of the suite said, and when the workers that share
 * the workspace are done with it.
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

/* ---------------------------------------------------------------- */
/* the workers                                                       */

const SPAWN_FLAGS = GLib.SpawnFlags.SEARCH_PATH |
    GLib.SpawnFlags.DO_NOT_REAP_CHILD |
    GLib.SpawnFlags.STDOUT_TO_DEV_NULL |
    GLib.SpawnFlags.STDERR_TO_DEV_NULL;

/*
 * The child processes running the suite, one per worker, and when they have
 * all gone.
 *
 * Every worker's suite runs inside the one workspace, so the workspace is
 * theirs until the last of them has exited. Cancelling used to send each a
 * TERM and remove the workspace in the same breath, while timeout and cjs
 * were still shutting down inside it - a child that outlived the removal
 * found its files gone, or wrote into a directory that was then left behind.
 * stop() sends the TERM and answers only once every child has been reaped.
 *
 * Needs a running main loop, as the child watches do.
 */
var Workers = class Workers {
    constructor() {
        this._active = new Map();
        this._stopped = null;
    }

    get running() {
        return this._active.size;
    }

    get stopping() {
        return this._stopped !== null;
    }

    /*
     * Runs argv; onExit is handed its wait status when it exits, unless the
     * workers are stopping by then. Throws, starting nothing, when it cannot
     * be started or the workers are stopping.
     */
    start(directory, argv, environment, onExit) {
        if (this._stopped)
            throw new Error("the workers are stopping");
        let [, pid] = GLib.spawn_async(directory, argv, environment, SPAWN_FLAGS, null);
        this._active.set(pid, onExit);
        GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, (child, status) => {
            GLib.spawn_close_pid(child);
            let exited = this._active.get(child);
            this._active.delete(child);
            if (!this._stopped)
                exited(status);
            else if (this._active.size === 0)
                this._settle();
        });
        return pid;
    }

    /* Terminates every running child, and calls done once the last of them
     * has exited: at once, if none is running. A second stop is a no-op. */
    stop(done) {
        if (this._stopped)
            return;
        this._stopped = done;
        if (this._active.size === 0) {
            this._settle();
            return;
        }
        for (let pid of this._active.keys()) {
            GLib.spawn_sync(null, ["kill", "-TERM", String(pid)], null,
                            GLib.SpawnFlags.SEARCH_PATH, null);
        }
    }

    /* Once: from stop() with nothing running, or from the last exit after
     * it, and nothing can start in between. */
    _settle() {
        this._stopped();
    }
};

