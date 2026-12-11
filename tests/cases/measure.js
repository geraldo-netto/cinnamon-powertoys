/*
 * What the coverage report measures with.
 *
 * Every figure `make coverage` prints is the share of a function's own lines
 * that ran, so which lines are a function's own is the whole of the answer.
 * It used to be worked out from the braces near a declaration, and an arrow
 * with an expression body - which has no brace - was given its enclosing
 * loop's: `devices.map(device => device.path)` in lib/alerts.js was reported
 * at 14/14 for the loop after it. Each fixture here has its owners written
 * out by hand, so a rule that moves a line moves a figure the case names.
 */

const GLib = imports.gi.GLib;
const Harness = imports.harness;
const Measure = imports.measure;
const Sources = imports.sources;

var cases = {};

/* Every line of the fixture counted as executable and run once, unless the
 * case says otherwise; what comes back is each function's own lines. */
function owners(source, measured, hits) {
    if (!hits) {
        hits = {};
        source.split("\n").forEach((text, i) => {
            if (/\S/.test(text) && !/^\s*[})\]]+;?,?$/.test(text))
                hits[i + 1] = 1;
        });
    }
    let placed = Measure.place(source, measured);
    Harness.deepEqual(placed.unplaced, [], "every measured function is in the source");
    Measure.attribute(placed.functions, hits);
    let out = {};
    for (let entry of placed.functions)
        out[entry.name] = entry.owned;
    return out;
}

cases["an expression arrow owns its own line and not the loop after it"] = function () {
    let source = [
        "function forget(devices, alerted) {",
        "    let present = new Set(devices.map(device => device.path));",
        "    for (let path of alerted) {",
        "        if (present.has(path))",
        "            continue;",
        "        alerted.delete(path);",
        "    }",
        "}",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 1, name: "forget" },
                                      { line: 2, name: "forget/present<" }]),
                      { "forget": [2, 3, 4, 5, 6], "forget/present<": [2] },
                      "the mapper is one line, shared with the statement that calls it");
};

cases["a callback's body is its own and its header is the caller's"] = function () {
    let source = [
        "function send(bus, done) {",
        "    bus.call(\"x\", (reply, error) => {",
        "        if (error)",
        "            return done(null);",
        "        done(reply);",
        "    });",
        "}",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 1, name: "send" },
                                      { line: 2, name: "send/<" }]),
                      { "send": [2], "send/<": [3, 4, 5] },
                      "the lines inside the reply are the reply's alone");
};

cases["functions starting on one line are paired by nesting"] = function () {
    let source = [
        "var o = {",
        "    run: () => refresh(() => {",
        "        settle();",
        "    }),",
        "};",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 2, name: "o/run/<" },
                                      { line: 2, name: "run" }],
                             { 1: 1, 2: 1, 3: 1 }),
                      { "run": [2], "o/run/<": [3] },
                      "the shallower name is the outer arrow, which calls refresh");
};

cases["sibling arrows on one line each own it"] = function () {
    let source = [
        "function watch(bus, appeared, vanished) {",
        "    return bus.watch(() => appeared(), () => vanished());",
        "}",
    ].join("\n");
    let found = Measure.place(source, [{ line: 1, name: "watch" },
                                       { line: 2, name: "watch/<" },
                                       { line: 2, name: "watch/<" }]);
    Measure.attribute(found.functions, { 2: 1 });
    Harness.deepEqual(found.functions.map(entry => entry.owned), [[2], [2], [2]],
                      "neither arrow is left with nothing because the other is there");
};

cases["a destructuring parameter is the function's own code"] = function () {
    let source = [
        "function on(proxy, handle) {",
        "    proxy.connect(\"x\", (p, [path]) => {",
        "        handle(path);",
        "    });",
        "}",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 1, name: "on" },
                                      { line: 2, name: "on/<" }], { 2: 1, 3: 0 }),
                      { "on": [2], "on/<": [2, 3] },
                      "the pattern on the header line runs inside the arrow");
};

cases["a default parameter is the function's own code"] = function () {
    let source = [
        "function retry(work) {",
        "    return schedule((delay = backoff()) =>",
        "        work(delay));",
        "}",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 1, name: "retry" },
                                      { line: 2, name: "retry/<" }], { 2: 1, 3: 1 }),
                      { "retry": [2, 3], "retry/<": [2, 3] },
                      "the default is worked out inside the arrow, on its header line, " +
                      "and the line closing both the arrow and the call is both of theirs");
};

cases["a class's synthesized constructor and field initializers are placed"] = function () {
    let source = [
        "var Box = class Box {",
        "    size = 0;",
        "    grow(by) {",
        "        this.size += by;",
        "    }",
        "};",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 1, name: "Box" },
                                      { line: 2, name: "Box<" },
                                      { line: 3, name: "grow" }], { 1: 1, 2: 1, 3: 1, 4: 1 }),
                      { "Box": [1, 2, 3], "Box<": [2], "grow": [4] },
                      "a method's header runs once, with the class, and is not the method's");
};

cases["an empty function owns the line its braces are on"] = function () {
    let source = [
        "function Calls(ports) {",
        "    this.settled = ports.settled || function () {};",
        "}",
    ].join("\n");
    Harness.deepEqual(owners(source, [{ line: 1, name: "Calls" },
                                      { line: 2, name: "Calls/this.settled<" }], { 2: 1 }),
                      { "Calls": [2], "Calls/this.settled<": [2] },
                      "it has no statement, and is not measured as nothing");
};

cases["a measured function the source does not have is not placed"] = function () {
    let found = Measure.place("let a = 1;\nfunction f() {\n    return a;\n}\n",
                              [{ line: 1, name: "ghost" }, { line: 2, name: "f" }]);
    Harness.deepEqual(found.unplaced, [{ line: 1, name: "ghost" }],
                      "a function at a line the source has none on comes back unplaced");
    Harness.deepEqual(found.functions.map(entry => [entry.name, entry.start, entry.end]),
                      [["f", 2, 4]], "and the real one keeps its extent");
};

cases["the lcov records are read per file"] = function () {
    let files = Measure.parseLcov([
        "TN:", "SF:/a.js", "FN:2,f", "FN:5,g,h", "DA:3,4", "DA:6,0", "end_of_record",
        "SF:/b.js", "DA:1,1", "end_of_record", "",
    ].join("\n"));
    Harness.deepEqual(files, [
        { path: "/a.js", functions: [{ line: 2, name: "f" }, { line: 5, name: "g,h" }],
          hits: { 3: 4, 6: 0 } },
        { path: "/b.js", functions: [], hits: { 1: 1 } },
    ], "every record keeps its functions and line counts, and a comma in a name");
};

/* ---------------------------------------------------------------- */
/* the report over a measurement it is handed                        */

const APPLET = {
    "a": "function a() {\n    return 1;\n}\n",
    "b": "function b() {\n    return 2;\n}\n",
};

/* A measurement that loaded both applet modules and wrote a record for each
 * of `recorded` - a list of names, or a map of name to the record's lines -
 * beside the records of every tool module the real run loads, handed to the
 * real report. */
function reportOver(recorded, extra) {
    if (Array.isArray(recorded)) {
        let records = {};
        for (let name of recorded)
            records[name] = ["FN:1," + name, "DA:2,1"];
        recorded = records;
    }
    let directory = GLib.dir_make_tmp("powertoys-measure-XXXXXX");
    try {
        let tools = Harness.ROOT + "/tools";
        let manifest = {};
        let lcov = [];
        GLib.mkdir_with_parents(directory + "/xlet/lib", 0o755);
        for (let name in APPLET) {
            let path = directory + "/xlet/lib/" + name + ".js";
            GLib.file_set_contents(path, APPLET[name]);
            manifest["cov_lib_" + name + "_js"] = path;
            if (recorded[name])
                lcov.push("SF:" + path, ...recorded[name], "end_of_record");
        }
        for (let name of Sources.jsFiles(tools, "")) {
            if (Harness.readFile(tools + "/" + name).indexOf("#!") !== 0)
                lcov.push("SF:" + tools + "/" + name, "DA:1,1", "end_of_record");
        }
        GLib.file_set_contents(directory + "/sources.json", JSON.stringify(manifest));
        GLib.file_set_contents(directory + "/coverage.lcov", lcov.join("\n") + "\n");
        let [, stdout, stderr, status] = GLib.spawn_sync(directory,
            ["cjs", tools + "/coverage-report.js", directory].concat(extra || ["--min", "80"]),
            null, GLib.SpawnFlags.SEARCH_PATH, null);
        let decoder = new TextDecoder();
        return { status: status >> 8, output: decoder.decode(stdout) + decoder.decode(stderr) };
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null, GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["loaded modules are measured only where the lcov has their lines"] = function () {
    Harness.deepEqual(Measure.unrecorded({ x: "/l/a.js", y: "/l/b.js" }, { "/l/a.js": true }),
                      ["/l/b.js"], "a loaded module with no record is named");
    Harness.deepEqual(Measure.unrecorded({ x: "/l/a.js" }, { "/l/a.js": true }), [],
                      "and one with a record is not");
};

cases["the report fails a measurement missing an applet module's records"] = function () {
    let whole = reportOver(["a", "b"]);
    Harness.equal(whole.status, 0, "both recorded passes: " + whole.output);

    let one = reportOver(["a"]);
    Harness.equal(one.status, 1, "one module unrecorded fails: " + one.output);
    Harness.ok(/xlet\/lib\/b\.js/.test(one.output) && !/xlet\/lib\/a\.js/.test(one.output),
               "naming the module with no lines: " + one.output);

    let none = reportOver([]);
    Harness.equal(none.status, 1, "no applet record at all fails: " + none.output);
    Harness.ok(/2 loaded modules have no lines/.test(none.output),
               "naming both: " + none.output);
};

/* ---------------------------------------------------------------- */
/* the threshold                                                     */

cases["a threshold is a percentage from 0 to 100"] = function () {
    Harness.equal(Measure.minimum("80"), 80, "a whole percentage");
    Harness.equal(Measure.minimum("0"), 0, "the bottom of the range");
    Harness.equal(Measure.minimum("100"), 100, "and the top");
    Harness.equal(Measure.minimum("62.5"), 62.5, "a fraction of one");
    for (let [what, text] of [["missing", undefined], ["empty", ""], ["a word", "eighty"],
                              ["not a number", "NaN"], ["infinite", "Infinity"],
                              ["negative", "-5"], ["over a hundred", "101"],
                              ["an exponent", "1e2"], ["a trailing word", "80%"]]) {
        Harness.throws(() => Measure.minimum(text), "a " + what + " threshold is refused");
    }
};

/* Each tool, asked to gate at something that is not a percentage, refuses
 * before it reads or writes anything: TMPDIR is left as empty as it was, and
 * the mutation tool in particular never gets as far as copying the tree or
 * running a suite. */
function refusedThreshold(tool, argv) {
    let scratch = GLib.dir_make_tmp("powertoys-min-XXXXXX");
    try {
        let environment = GLib.environ_setenv(GLib.get_environ(), "TMPDIR", scratch, true);
        let [, stdout, stderr, status] = GLib.spawn_sync(scratch,
            ["cjs", Harness.ROOT + "/tools/" + tool].concat(argv), environment,
            GLib.SpawnFlags.SEARCH_PATH, null);
        let decoder = new TextDecoder();
        let [, left] = GLib.spawn_sync(scratch, ["ls", "-A"], null,
                                       GLib.SpawnFlags.SEARCH_PATH, null);
        return { status: status >> 8, left: decoder.decode(left).trim(),
                 output: decoder.decode(stdout) + decoder.decode(stderr) };
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", scratch], null, GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["both gates refuse a threshold that is not a percentage before measuring"] = function () {
    for (let tool of ["coverage-report.js", "mutate.js"]) {
        for (let argv of [["--min", "eighty"], ["--min", "150"], ["--min"]]) {
            let leading = tool === "coverage-report.js" ? ["/nonexistent"] : [];
            let result = refusedThreshold(tool, leading.concat(argv));
            let what = tool + " " + argv.join(" ");
            Harness.equal(result.status, 2, what + " is a usage error: " + result.output);
            Harness.ok(/--min needs a percentage/.test(result.output),
                       what + " says what it needs: " + result.output);
            Harness.equal(result.left, "", what + " made nothing first");
        }
    }
};

/* ---------------------------------------------------------------- */
/* an empty measurement                                              */

cases["nothing measured has no percentage"] = function () {
    Harness.equal(Measure.percentage(0, 0), null, "no total is no figure, not 100%");
    Harness.equal(Measure.percentage(0, 4), 0, "none of something is nought");
    Harness.equal(Measure.percentage(2, 3), 66.7, "rounded to one place");
    Harness.equal(Measure.figure(null), "unmeasured", "and printed as unmeasured");
    Harness.equal(Measure.figure(80), "80%", "where a figure is printed as one");
};

cases["the report fails a function with no line of its own"] = function () {
    /* The record has a line, but outside the function it names - lib/io.js's
     * _perPath read 100% (0/0) this way under the old extents. */
    let result = reportOver({ a: ["FN:1,a", "DA:2,1"], b: ["FN:1,b", "DA:4,1"] });
    Harness.equal(result.status, 1, "a function with no line fails the gate: " + result.output);
    Harness.ok(/1 of 2 functions have no measured line/.test(result.output) &&
               /lib\/b\.js:1 b/.test(result.output),
               "naming it: " + result.output);
    Harness.ok(/under +unmeasured +1 {2}b \(0\/0\)/.test(result.output),
               "and the listing says unmeasured rather than 100%: " + result.output);
};

cases["a mutation run with no mutant in it fails before running anything"] = function () {
    /* A tree with the mutation tool and one library it can make no mutant
     * in: no operator, no number, no return. */
    let tree = GLib.dir_make_tmp("powertoys-mutate-empty-XXXXXX");
    let scratch = GLib.dir_make_tmp("powertoys-mutate-tmp-XXXXXX");
    try {
        let lib = tree + "/files/" + Harness.UUID + "/lib";
        GLib.mkdir_with_parents(lib, 0o755);
        GLib.file_set_contents(lib + "/plain.js", "var plain;\n");
        GLib.spawn_sync(null, ["cp", "-r", Harness.ROOT + "/tools", tree + "/tools"], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
        let environment = GLib.environ_setenv(GLib.get_environ(), "TMPDIR", scratch, true);
        let [, stdout, stderr, status] = GLib.spawn_sync(tree,
            ["cjs", tree + "/tools/mutate.js", "lib/plain.js"], environment,
            GLib.SpawnFlags.SEARCH_PATH, null);
        let decoder = new TextDecoder();
        let output = decoder.decode(stdout) + decoder.decode(stderr);
        let [, left] = GLib.spawn_sync(scratch, ["ls", "-A"], null,
                                       GLib.SpawnFlags.SEARCH_PATH, null);
        Harness.equal(status >> 8, 1, "no mutant is a failed gate: " + output);
        Harness.ok(/no mutant could be made in lib\/plain\.js/.test(output),
                   "saying why: " + output);
        Harness.equal(decoder.decode(left).trim(), "", "and no workspace was made for it");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", tree, scratch], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

