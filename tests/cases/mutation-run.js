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

/*
 * A child that takes its time to go: it says when its TERM handler is in
 * place, and on TERM waits a moment before writing that it has finished and
 * exiting - which is what timeout and cjs do while they shut down. Left
 * alone, it gives up after ten seconds, so a failing case leaks nothing for
 * long.
 */
function slowToExit(directory, name) {
    return ["sh", "-c",
            "trap 'sleep 0.3; echo gone > \"$1/$2.gone\"; exit 0' TERM; " +
            "echo ready > \"$1/$2.ready\"; i=0; " +
            "while [ $i -lt 200 ]; do sleep 0.05; i=$((i + 1)); done",
            "slow", directory, name];
}

/* Runs a main loop until `until` answers true, failing after five seconds
 * rather than waiting for ever. */
function spin(until, what) {
    let context = GLib.MainContext.default();
    let deadline = GLib.get_monotonic_time() + 5000000;
    while (!until()) {
        if (GLib.get_monotonic_time() > deadline)
            Harness.fail("timed out waiting for " + what);
        context.iteration(false);
        GLib.usleep(10000);
    }
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

cases["a finished worker hands its wait status on"] = function () {
    let workers = new MutationRun.Workers();
    let statuses = [];
    workers.start(null, ["sh", "-c", "exit 1"], null, status => statuses.push(status));
    workers.start(null, ["sh", "-c", "exit 0"], null, status => statuses.push(status));
    spin(() => statuses.length === 2, "both workers");
    Harness.deepEqual(statuses.map(MutationRun.outcome).sort(), ["killed", "survived"],
                      "each exit is read the way a mutant's run is");
    Harness.equal(workers.running, 0, "and nothing is left running");
};

cases["stopping waits for every worker to exit before it answers"] = function () {
    inScratch(directory => {
        let workers = new MutationRun.Workers();
        let reported = 0;
        workers.start(null, slowToExit(directory, "one"), null, () => reported++);
        workers.start(null, slowToExit(directory, "two"), null, () => reported++);
        spin(() => exists(directory + "/one.ready") && exists(directory + "/two.ready"),
             "both workers to be ready");

        let gone = null;
        Harness.equal(workers.stopping, false, "running, not stopping");
        workers.stop(() => {
            gone = [exists(directory + "/one.gone"), exists(directory + "/two.gone")];
        });
        Harness.equal(gone, null, "the answer does not come while they are still exiting");
        Harness.equal(workers.stopping, true, "while they are, the workers are stopping");
        spin(() => gone !== null, "the workers to settle");
        Harness.deepEqual(gone, [true, true],
                          "both had finished exiting when the workspace was handed back");
        Harness.equal(reported, 0, "a cancelled run is not reported as a result");
        Harness.equal(workers.running, 0, "nothing is left running");
    });
};

cases["a worker that cannot start leaves the others to settle first"] = function () {
    inScratch(directory => {
        let workers = new MutationRun.Workers();
        workers.start(null, slowToExit(directory, "running"), null, () => {});
        spin(() => exists(directory + "/running.ready"), "the running worker");
        Harness.throws(() => workers.start(null, ["/nonexistent/powertoys-runner"], null,
                                           () => {}),
                       "a runner that cannot be started throws");
        Harness.equal(workers.running, 1, "and is not counted as running");

        let settled = null;
        workers.stop(() => {
            settled = exists(directory + "/running.gone");
        });
        workers.stop(() => Harness.fail("a second stop is not a second answer"));
        spin(() => settled !== null, "the running worker to settle");
        Harness.equal(settled, true, "the answer waited for the worker that had started");
        Harness.throws(() => workers.start(null, ["true"], null, () => {}),
                       "and nothing starts once stopping has begun");
    });
};

cases["stopping with nothing running answers at once"] = function () {
    let workers = new MutationRun.Workers();
    let answered = false;
    workers.stop(() => {
        answered = true;
    });
    Harness.equal(answered, true, "no worker is nothing to wait for");
};

cases["a library that cannot be read is refused before a workspace is made"] = function () {
    inScratch(directory => {
        let tree = directory + "/tree";
        let scratch = directory + "/tmp";
        GLib.mkdir_with_parents(tree + "/files/" + Harness.UUID + "/lib", 0o755);
        GLib.mkdir_with_parents(scratch, 0o755);
        spawn(["cp", "-r", Harness.ROOT + "/tools", tree + "/tools"]);
        let environment = GLib.environ_setenv(GLib.get_environ(), "TMPDIR", scratch, true);
        let [, stdout, stderr, status] = GLib.spawn_sync(tree,
            ["cjs", tree + "/tools/mutate.js", "lib/missing.js"], environment,
            GLib.SpawnFlags.SEARCH_PATH, null);
        let decoder = new TextDecoder();
        let output = decoder.decode(stdout) + decoder.decode(stderr);
        Harness.equal(status >> 8, 2, "an unreadable library is a usage error: " + output);
        Harness.ok(/cannot read lib\/missing\.js/.test(output), "naming it: " + output);
        Harness.equal(spawn(["ls", "-A", scratch]).output.trim(), "",
                      "and nothing was left in TMPDIR");
    });
};

