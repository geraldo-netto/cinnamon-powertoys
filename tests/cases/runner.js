/* The runner itself, invoked as a process over a tree of its own: which case
 * files it finds, and what its exit status says when it ran nothing. A copy of
 * the runner, the harness and the tools it loads stands beside case files the
 * case writes, so nothing here depends on - or runs - the real suite. */

const GLib = imports.gi.GLib;
const Harness = imports.harness;

const Privileged = Harness.requireXlet("./lib/privileged.js");
const MutationPlan = imports.mutation_plan;

function runnerTree(cases, body) {
    let directory = GLib.dir_make_tmp("powertoys-runner-XXXXXX");
    try {
        let root = Harness.testsDir() + "/..";
        let copied = Harness.settle(done => Privileged._spawn(
            ["sh", "-c",
             'mkdir -p "$2/tests/cases" && cp -R "$1/tools" "$2/" && ' +
             'cp "$1/tests/run.js" "$1/tests/harness.js" "$1/tests/fuzz.js" "$2/tests/"',
             "runner-tree", root, directory],
            (status, stderr) => done({ status: status, stderr: stderr })), "the runner copy");
        Harness.equal(copied.status, 0, "the runner was copied: " + copied.stderr);
        for (let name in cases) {
            let path = directory + "/tests/cases/" + name;
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
            GLib.file_set_contents(path, cases[name]);
        }
        return body(args => Harness.settle(done => Privileged._spawn(
            ["cjs", directory + "/tests/run.js"].concat(args),
            (status, stderr, stdout) => done({ status: status, stderr: stderr || "",
                                               stdout: stdout || "" })),
        "the runner over its own tree"));
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

const PASSING = "var cases = { \"passes\": function () {} };\n";
const FAILING = "var cases = { \"deliberately fails\": function () { " +
    "throw new Error(\"nested failure\"); } };\n";

var cases = {};

cases["a case file in a subdirectory is run"] = function () {
    runnerTree({ "top.js": PASSING, "nested/deep.js": FAILING }, run => {
        let filtered = run(["deliberately"]);
        Harness.equal(filtered.status, 1,
                      "the nested failure fails a filtered run: " + filtered.stdout);
        Harness.ok(filtered.stdout.indexOf("FAIL  nested/deep: deliberately fails") >= 0,
                   "under its path in the tree: " + filtered.stdout);
        let whole = run([]);
        Harness.equal(whole.status, 1, "and the whole run: " + whole.stdout);
        Harness.ok(whole.stdout.indexOf("ok    top: passes") >= 0,
                   "beside the top-level case: " + whole.stdout);
        /* The order a mutation run asks for names the file the same way. */
        let first = run(["--prioritize", "nested/deep"]);
        Harness.ok(first.stdout.indexOf("nested/deep:") >= 0 &&
                   first.stdout.indexOf("nested/deep:") < first.stdout.indexOf("top:"),
                   "a prioritized nested file runs first: " + first.stdout);
    });
};

cases["the mutation planner names nested case files as the runner does"] = function () {
    let ranked = MutationPlan.impactedCases("lib/io.js", {},
        { "nested/deep": "Harness.requireXlet(\"./lib/io.js\");\n", "top": "" });
    Harness.deepEqual(ranked, ["nested/deep"], "the nested case is ranked by its path");
};

cases["a run that selects no case is not a success"] = function () {
    runnerTree({ "top.js": PASSING }, run => {
        let mistyped = run(["no case is called this"]);
        Harness.ok(mistyped.status !== 0 && mistyped.status !== 1,
                   "a filter matching nothing has its own unsuccessful status: " +
                   mistyped.status);
        Harness.ok((mistyped.stdout + mistyped.stderr).indexOf("no case") >= 0,
                   "and says so: " + mistyped.stdout + mistyped.stderr);
        Harness.equal(run(["passes"]).status, 0, "while a filter that matches succeeds");
    });
    runnerTree({}, run => {
        let empty = run([]);
        Harness.ok(empty.status !== 0 && empty.status !== 1,
                   "an empty case tree is not a pass: " + empty.status);
    });
};
