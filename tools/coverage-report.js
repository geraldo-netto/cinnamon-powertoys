#!/usr/bin/env cjs
/*
 * Per function coverage, from what cjs measured of a test run.
 *
 * cjs writes lcov: which lines exist, how many times each was run, and where
 * every function starts. What it does not say is where a function ends, so
 * "this function is 80% covered" cannot be read straight out of it - and a
 * whole-file percentage is the one number that hides exactly what matters,
 * because a file of small well covered functions carries an untouched one
 * without the total moving much.
 *
 * So this works out each function's extent from the source itself - the
 * engine's own parse of it, in tools/measure.js - attributes every executable
 * line to the functions whose code is on it, and reports one figure per
 * function. The gate is per function too: the run fails naming the functions
 * under the minimum, not the files.
 *
 * Usage: coverage-report.js <coverage-dir> [--min N] [--quiet]
 *
 * The directory is the one the run wrote its lcov and its sources.json to.
 */

const GLib = imports.gi.GLib;
const System = imports.system;

function scriptDir() {
    let invoked = System.programInvocationName;
    if (invoked[0] !== "/")
        invoked = GLib.get_current_dir() + "/" + invoked;
    return GLib.path_get_dirname(invoked);
}

/* This file lives in tools/, so the tooling the run also measures is beside
 * it; asked of the tree rather than written out, for the reason the Makefile's
 * source lists give. */
const TOOLS = scriptDir();

imports.searchPath.unshift(TOOLS);
const Loader = imports.loader;
const Measure = imports.measure;
const Sources = imports.sources;

/* ---------------------------------------------------------------- */
/* what was not measured                                             */

/*
 * Where the applet is, worked out from a measured source rather than passed
 * in: every entry in the manifest is <xlet>/lib/<name>.js, so the xlet is two
 * directories above any of them. A second copy of that path would be a second
 * thing to move.
 */
function xletDirFrom(sources) {
    for (let name in sources)
        return GLib.path_get_dirname(GLib.path_get_dirname(sources[name]));
    return null;
}

function unmeasuredFiles(sources, measured) {
    let xlet = xletDirFrom(sources);
    if (!xlet)
        return [];

    let all = [];
    let reached = [];
    for (let relative of Sources.jsFiles(xlet, "")) {
        let path = xlet + "/" + relative;
        let source;
        try {
            source = Loader.read(path);
        } catch (error) {
            continue;
        }
        all.push({ name: relative, lines: source.split("\n").length });
        if (measured[path])
            reached.push(relative);
    }
    return Sources.unreached(all, reached);
}

/*
 * The same question of the tooling, which the run also measures.
 *
 * `measure.js` is what works out which lines are whose, so every figure
 * printed above rests on it; `loader.js` is the wrapper the whole suite compiles its
 * modules with. Both run inside the suite's own process on every run, and
 * neither was measured, listed, or mentioned - the report spoke for the
 * applet as though the tools that produce the report were not code.
 *
 * What may be unreached here is a program rather than a module, and the first
 * line says which: see tools/sources.js.
 */
function unmeasuredTools(measuredPaths) {
    let all = [];
    let reached = [];
    for (let relative of Sources.jsFiles(TOOLS, "")) {
        let path = TOOLS + "/" + relative;
        let source;
        try {
            source = Loader.read(path);
        } catch (error) {
            continue;
        }
        all.push({ name: relative, lines: source.split("\n").length, source: source });
        if (measuredPaths[path])
            reached.push(relative);
    }
    return Sources.unreached(all, reached);
}

/* ---------------------------------------------------------------- */

let args = ARGV.slice();
let minimum = 80;
let quiet = false;
let directory = null;

try {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--min")
            minimum = Measure.minimum(args[++i]);
        else if (args[i] === "--quiet")
            quiet = true;
        else
            directory = args[i];
    }
} catch (error) {
    printerr(error.message);
    System.exit(2);
}

if (!directory) {
    printerr("usage: coverage-report.js <coverage-dir> [--min N] [--quiet]");
    System.exit(2);
}

/* The manifest is written by the run, beside the copies it measured; cjs
 * writes its lcov one level up, at the output directory it was given. */
function readManifest() {
    for (let path of [directory + "/modules/sources.json", directory + "/sources.json"]) {
        try {
            return JSON.parse(Loader.read(path));
        } catch (error) {
            /* the other one, then */
        }
    }
    throw new Error("no sources.json; was the run made with POWERTOYS_COVERAGE_DIR set");
}

let lcov;
let sources;
try {
    lcov = Measure.parseLcov(Loader.read(directory + "/coverage.lcov"));
    sources = readManifest();
} catch (error) {
    printerr("no coverage in " + directory + ": " + error.message);
    System.exit(2);
}

/* The measured copies are named after the module they stood in for; the
 * manifest says which source that was. */
let byName = {};
for (let name in sources)
    byName[name] = sources[name];

/* The applet's modules are measured through copies the manifest names; the
 * tools are measured where they are, so each one stands for itself. Registered
 * under the same basename key the lcov is read through, and only where the
 * manifest has not already claimed it. */
let toolPaths = {};
for (let relative of Sources.jsFiles(TOOLS, "")) {
    let path = TOOLS + "/" + relative;
    let key = GLib.path_get_basename(path).replace(/\.js$/, "");
    toolPaths[path] = true;
    if (byName[key] === undefined)
        byName[key] = path;
}

/*
 * The lcov names the copies, not the sources.
 *
 * cjs measured `.coverage/modules/cov_lib_io_js.js`, a temporary file that no
 * commit contains, so an external reader of this lcov - a Sonar scan, a
 * coverage service - attributes the run to files it cannot find and reports
 * the applet as uncovered. The manifest already says which source each copy
 * stood in for, so the lcov is rewritten in place through it, naming the
 * tracked file relative to the working directory the run was made from.
 *
 * Idempotent: a path that is already a tracked source is left alone, so
 * reading the report twice off one run says the same thing both times.
 */
function trackedPath(path) {
    let name = GLib.path_get_basename(path).replace(/\.js$/, "");
    return byName[name] || null;
}

function relativeTo(root, path) {
    return path.indexOf(root + "/") === 0 ? path.slice(root.length + 1) : path;
}

function remapLcov(text) {
    let root = GLib.get_current_dir();
    let changed = false;
    let out = text.split("\n").map(line => {
        if (line.indexOf("SF:") !== 0)
            return line;
        let source = trackedPath(line.slice(3));
        if (!source)
            return line;
        changed = true;
        return "SF:" + relativeTo(root, source);
    });
    return changed ? out.join("\n") : null;
}

/* The copies are gone once the run is over, so a source is found by the
 * manifest on the first read and by its own path on every one after. */
for (let name in sources)
    byName[GLib.path_get_basename(sources[name]).replace(/\.js$/, "")] = sources[name];

let below = [];
let empty = [];
let unplaced = [];
let reports = [];
let measuredPaths = {};

for (let file of lcov) {
    let name = GLib.path_get_basename(file.path).replace(/\.js$/, "");
    let source = byName[name];
    if (!source)
        continue;
    /* A record with no line in it measured nothing, whatever it is called. */
    if (Object.keys(file.hits).length > 0)
        measuredPaths[source] = true;

    /* The module body itself is not a function anybody wrote; its "coverage"
     * is whether the file was loaded, which the loading case already says. */
    let placed = Measure.place(Loader.read(source), file.functions
        .filter(entry => entry.name !== "top-level" && entry.name !== "__xlet"));
    let functions = Measure.attribute(placed.functions, file.hits);

    let totals = { lines: 0, covered: 0 };
    for (let at in file.hits) {
        totals.lines++;
        if (file.hits[at] > 0)
            totals.covered++;
    }

    let short = source.slice(source.lastIndexOf("/", source.lastIndexOf("/") - 1) + 1);
    for (let entry of placed.unplaced)
        unplaced.push({ source: short, entry: entry });
    reports.push({ source: short, path: source, tool: toolPaths[source] === true,
                   functions: functions, totals: totals });

    for (let entry of functions) {
        let share = Measure.percentage(entry.covered, entry.lines);
        if (share === null)
            empty.push({ source: short, entry: entry });
        else if (share < minimum)
            below.push({ source: short, entry: entry });
    }
}

reports.sort((a, b) => (a.source < b.source ? -1 : 1));

if (!quiet) {
    for (let report of reports) {
        print(report.source + "  " +
              Measure.figure(Measure.percentage(report.totals.covered, report.totals.lines)) +
              " of " + report.totals.lines + " lines, " + report.functions.length +
              " functions");
        for (let entry of report.functions.slice().sort((a, b) => a.start - b.start)) {
            let share = Measure.percentage(entry.covered, entry.lines);
            print("    " + (share === null || share < minimum ? "under " : "      ") +
                  Measure.figure(share).padStart(10) + "  " +
                  String(entry.start).padStart(4) + "  " + entry.name +
                  " (" + entry.covered + "/" + entry.lines + ")");
        }
    }
    print("");
}

let remapped = remapLcov(Loader.read(directory + "/coverage.lcov"));
if (remapped !== null) {
    try {
        GLib.file_set_contents(directory + "/coverage.lcov", remapped);
    } catch (error) {
        printerr("could not rename the lcov sources: " + error.message);
    }
}

function sum(entries, of) {
    return entries.reduce((total, report) => total + of(report), 0);
}

let functions = sum(reports, report => report.functions.length);
let lines = sum(reports, report => report.totals.lines);
let covered = sum(reports, report => report.totals.covered);

/* The share is of the applet, so it is counted over the applet alone. The
 * tools are measured by the same run and reported by the same gate, but a
 * line of tools/measure.js is not a line of the applet and adding it to this
 * figure would move the one number that is supposed to say how much of the
 * applet a report speaks for. */
let appletLines = sum(reports.filter(report => !report.tool),
                      report => report.totals.lines);

let missing = unmeasuredFiles(sources, measuredPaths);
let missingLines = Sources.totalLines(missing);

let missingTools = unmeasuredTools(measuredPaths);

if (!quiet && missing.length > 0) {
    print("not measured  " + missing.length + " files, " + missingLines +
          " lines: they build Cinnamon widgets and cannot be loaded here");
    for (let entry of Sources.lines(missing))
        print("            " + entry);
    print("");
}

if (!quiet && missingTools.length > 0) {
    print("not measured  " + missingTools.length + " tools, " +
          Sources.totalLines(missingTools) +
          " lines: they are programs a run invokes, not modules it loads");
    for (let entry of Sources.lines(missingTools))
        print("            " + entry);
    print("");
}

/*
 * And that caption is a rule too. A module under tools/ that the suite loads
 * nothing of is a file every gate's answer may depend on and no case has ever
 * executed - which is what scan.js, the tokeniser, once was.
 */
/*
 * Loaded is not measured. Every module in the manifest was loaded by a case;
 * one the lcov has no lines of is one no figure above speaks for, and a gate
 * that counted it measured would pass over a report with no applet in it.
 */
let unrecorded = Measure.unrecorded(sources, measuredPaths);
if (unrecorded.length > 0) {
    printerr("coverage FAIL " + unrecorded.length +
             " loaded modules have no lines in the measurement:");
    for (let path of unrecorded)
        printerr("  " + path);
    printerr("the lcov does not describe the run that loaded them");
    System.exit(1);
}

let unloaded = Sources.unexpectedTools(missingTools);
if (unloaded.length > 0) {
    printerr("coverage FAIL " + unloaded.length +
             " tools were loaded by nothing and are not programs:");
    for (let entry of Sources.lines(unloaded))
        printerr("  " + entry);
    printerr("a module under tools/ has to be loaded by some case");
    System.exit(1);
}

/*
 * The listing above is captioned, and the caption is checked.
 *
 * "They build Cinnamon widgets and cannot be loaded here" is true of applet.js
 * and of the modules under ui/. A library that arrives in the same list is a
 * file the whole suite executes not one line of, and printing it under that
 * heading would say the measurement chose to leave it out. See tools/
 * sources.js for the rule.
 */
let unexplained = Sources.unexpected(missing);
if (unexplained.length > 0) {
    printerr("coverage FAIL " + unexplained.length +
             " files were executed by nothing and are not shell sources:");
    for (let entry of Sources.lines(unexplained))
        printerr("  " + entry);
    printerr("every file under lib/ has to be loaded by some case");
    System.exit(1);
}

/*
 * A function the measurement names where the source has none says the source
 * read is not the one that ran. Any figure worked out from it would be a
 * guess at which lines are whose, so there is none.
 */
if (unplaced.length > 0) {
    printerr("coverage FAIL " + unplaced.length +
             " measured functions are not where the source has a function:");
    for (let miss of unplaced)
        printerr("  " + miss.source + ":" + miss.entry.line + " " + miss.entry.name);
    System.exit(1);
}

/*
 * A function with no line attributed to it has no figure, and no figure is
 * not a passing one. It used to read 100% (0/0).
 */
if (empty.length > 0) {
    printerr("coverage FAIL " + empty.length + " of " + functions +
             " functions have no measured line of their own");
    for (let miss of empty)
        printerr("  " + miss.source + ":" + miss.entry.start + " " + miss.entry.name);
    System.exit(1);
}

if (below.length > 0) {
    printerr("coverage FAIL " + below.length + " of " + functions +
             " functions under " + minimum + "%");
    for (let miss of below) {
        printerr("  " + miss.source + ":" + miss.entry.start + " " + miss.entry.name +
                 " " + Measure.figure(Measure.percentage(miss.entry.covered, miss.entry.lines)) +
                 " (" + miss.entry.covered + "/" + miss.entry.lines + ")");
    }
    System.exit(1);
}

if (lines === 0) {
    printerr("coverage FAIL the measurement has no line in it");
    System.exit(1);
}

print("coverage ok  " + functions + " functions, every one at " + minimum +
      "% or better; " + Measure.figure(Measure.percentage(covered, lines)) + " of " + lines +
      " measured lines" +
      (missing.length === 0 ? " overall"
          : ", of which " + appletLines + " are the applet, " +
            Measure.figure(Measure.percentage(appletLines, appletLines + missingLines)) +
            " of it; " + missingLines + " unmeasured lines listed above"));
