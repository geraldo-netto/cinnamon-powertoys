/*
 * The parts of a mutation run that are about running rather than mutating.
 *
 * tools/mutate.js is a program, so the suite cannot load it, and what it does
 * with its workspace and its workers had never been executed by any case. The
 * pieces that decide whether a run's answer means anything are here instead,
 * where the suite holds them to fixtures: what the workspace is a copy of.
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
