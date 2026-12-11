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

const Harness = imports.harness;
const Measure = imports.measure;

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
