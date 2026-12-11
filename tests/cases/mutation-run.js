/*
 * What a mutation run's answers rest on: the copy it runs the suite against,
 * and what each mutant's run of it is taken to have said.
 *
 * None of it can be checked by running a campaign here - that is the
 * maintainer's to do, by hand - so each piece is held to a fixture instead.
 */

const GLib = imports.gi.GLib;
const Harness = imports.harness;
const MutationRun = imports.mutation_run;

var cases = {};

function inScratch(body) {
    let directory = GLib.dir_make_tmp("powertoys-mutation-run-XXXXXX");
    try {
        return body(directory);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null, GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

function spawn(argv, directory) {
    let [, stdout, stderr, status] = GLib.spawn_sync(directory || null, argv, null,
                                                     GLib.SpawnFlags.SEARCH_PATH, null);
    let decoder = new TextDecoder();
    return { status: status >> 8, output: decoder.decode(stdout) + decoder.decode(stderr) };
}

cases["a baseline copy is the project but its history and coverage output"] = function () {
    let parts = MutationRun.baselineParts(Harness.ROOT);
    for (let fixture of [".github", "LICENSE", "docs", "files", "tests", "tools", "Makefile",
                         "README.md", "info.json", "screenshot.png", "polkit", "udev",
                         "install.sh"]) {
        Harness.ok(parts.indexOf(fixture) >= 0, fixture + " is copied: " + parts.join(" "));
    }
    Harness.ok(parts.indexOf(".git") < 0 && parts.indexOf(".coverage") < 0,
               "the history and the coverage output are not");
};

cases["a copied baseline can read the fixtures its cases read"] = function () {
    /* The workflow and packaging cases read root files the applet does not
     * carry; a copy without them failed its own baseline before any mutant. */
    inScratch(work => {
        Harness.equal(MutationRun.copyBaseline(Harness.ROOT, work), null, "every part copied");
        for (let path of [".github/workflows/check.yml", "LICENSE", "docs/panel.png"])
            Harness.ok(GLib.file_test(work + "/" + path, GLib.FileTest.EXISTS),
                       path + " is in the copy");
        let run = spawn(["cjs", work + "/tests/run.js", "workflow:"], work);
        Harness.equal(run.status, 0, "the workflow cases pass in the copy: " + run.output);
        Harness.ok(/tests ok +[1-9]\d* passed/.test(run.output),
                   "having run some: " + run.output);
    });
};

cases["a part that cannot be copied is named"] = function () {
    inScratch(directory => {
        let root = directory + "/root";
        GLib.mkdir_with_parents(root + "/readable", 0o755);
        GLib.mkdir_with_parents(root + "/sealed", 0o755);
        GLib.file_set_contents(root + "/sealed/inside", "x");
        GLib.mkdir_with_parents(directory + "/work", 0o755);
        GLib.spawn_sync(null, ["chmod", "000", root + "/sealed"], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
        try {
            if (GLib.file_test(root + "/sealed/inside", GLib.FileTest.EXISTS))
                Harness.skip("this user reads through a mode-000 directory");
            Harness.equal(MutationRun.copyBaseline(root, directory + "/work"), "sealed",
                          "the part cp refused is the answer");
        } finally {
            GLib.spawn_sync(null, ["chmod", "755", root + "/sealed"], null,
                            GLib.SpawnFlags.SEARCH_PATH, null);
        }
    });
};

/* The wait status of a real child, for outcomes read off the same encoding
 * the mutation tool's child watch is handed. */
function waitStatus(script) {
    let [, , , status] = GLib.spawn_sync(null, ["sh", "-c", script], null,
                                         GLib.SpawnFlags.SEARCH_PATH, null);
    return status;
}

cases["a mutant's run is killed, survived, timed out or no answer"] = function () {
    for (let [script, expected, what] of [
        ["exit 0", "survived", "every case passed"],
        ["exit 1", "killed", "a case failed"],
        ["timeout 0.1 sleep 5", "timeout", "the bound ran out"],
        ["timeout --kill-after=0.1 0.1 sh -c 'trap \"\" TERM; sleep 5'", "timeout",
         "the bound ran out and the run had to be killed"],
        ["exit 2", "error", "the runner was used wrongly"],
        ["exit 3", "error", "no case was selected"],
        ["exit 127", "error", "the runner could not be found"],
        ["timeout 5 /nonexistent/powertoys-runner", "error", "timeout could not start it"],
        ["kill -TERM $$", "error", "the run was killed from outside"],
    ]) {
        Harness.equal(MutationRun.outcome(waitStatus(script)), expected, what);
    }
};

cases["only an answered mutant is scored"] = function () {
    let counts = MutationRun.tally(["killed", "killed", "survived", "timeout", "error",
                                    "killed"]);
    Harness.deepEqual(counts, { killed: 3, survived: 1, timeout: 1, error: 1, answered: 4 },
                      "a timeout and an error are counted beside the answered ones");
    Harness.deepEqual(MutationRun.tally(["timeout"]),
                      { killed: 0, survived: 0, timeout: 1, error: 0, answered: 0 },
                      "so a run of nothing but timeouts has nothing to score");
};

