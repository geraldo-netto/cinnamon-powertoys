#!/usr/bin/env cjs
/*
 * Mutation testing: change the code on purpose, and see whether anything
 * notices.
 *
 * Coverage says a line ran. It does not say that running it proved anything,
 * and the two come apart quietly - a case that calls a function and asserts
 * only that it did not throw covers every line in it and holds it to nothing.
 * The way to tell is to break the code and find out whether the suite goes
 * red. A mutant nothing catches is a statement about the tests: either
 * something is unasserted, or that code could say something else and no
 * behaviour anybody cares about would change.
 *
 * Each mutant is one change offered to the whole suite, then put back. Cases
 * nearest to the changed library run first and the process stops after the
 * first failure; a survivor still traverses every case. The work is done on
 * isolated applet copies in a temporary directory - the runner is pointed at
 * one with POWERTOYS_XLET_DIR - so nothing here can leave a broken source in
 * the working tree, whatever happens to the run.
 *
 * Usage: mutate.js [file ...] [--min N] [--quiet] [--seed N] [--sample N]
 *                  [--full-suite] [--jobs N]
 *
 * Files are paths under the applet directory, e.g. lib/ddc.js; with none, all
 * of them. --sample takes that many mutants per file, chosen by a seeded
 * shuffle, for a quick answer on a big file; --min fails the run under that
 * score.
 */

const GLib = imports.gi.GLib;
const System = imports.system;

function scriptDir() {
    let invoked = System.programInvocationName;
    if (invoked[0] !== "/")
        invoked = GLib.get_current_dir() + "/" + invoked;
    return GLib.path_get_dirname(invoked);
}

const TOOLS = scriptDir();
const ROOT = GLib.path_get_dirname(TOOLS);
const UUID = "cinnamon-powertoys@geraldo-netto";
const XLET = ROOT + "/files/" + UUID;

imports.searchPath.unshift(TOOLS);
const Loader = imports.loader;
const Scan = imports.scan;
const Measure = imports.measure;
const MutationPlan = imports.mutation_plan;
const MutationRun = imports.mutation_run;
const Sources = imports.sources;

/* ---------------------------------------------------------------- */
/* what a mutant is                                                  */

/*
 * The changes worth making.
 *
 * Each is a small, plausible mistake rather than damage: a comparison that
 * lets the boundary through, an and that should have been an or, a guard
 * dropped, a step of one that became a step of nothing. They are the mistakes
 * this codebase has actually made - PT-135 was a flag lowered too early,
 * PT-145c a guard that did not cover enough, the alerts clamp an operator that
 * excluded its own boundary - so a suite that cannot tell them from the
 * original is a suite that would not have caught those either.
 *
 * `from` is matched in the masked source, so an operator inside a doc block, a
 * translated string or a regular expression is never a site.
 */
const OPERATORS = [
    { from: "===", to: "!==" },
    { from: "!==", to: "===" },
    { from: ">=", to: ">" },
    { from: "<=", to: "<" },
    { from: "&&", to: "||" },
    { from: "||", to: "&&" },
    { from: "!", to: "" },
    { from: ">", to: ">=" },
    { from: "<", to: "<=" },
    { from: "+", to: "-" },
];

/* Longest first, so that === is never seen as = or as two of anything. */
const SORTED = OPERATORS.slice().sort((a, b) => b.from.length - a.from.length);

/* Characters that would make a match part of a longer operator: `a !== b`
 * must not be read as the `!` site, and `x++` is not the `+` site. */
const GLUE = /[=!<>+\-&|]/;

function _operatorSites(code) {
    let sites = [];

    for (let i = 0; i < code.length; i++) {
        for (let rule of SORTED) {
            if (code.substr(i, rule.from.length) !== rule.from)
                continue;
            let before = code[i - 1] || "";
            let after = code[i + rule.from.length] || "";
            if (GLUE.test(before) || GLUE.test(after))
                break;
            /* `!` before a name is a guard worth dropping; `!` anywhere else
             * has already been matched by a longer rule above. */
            sites.push({ at: i, length: rule.from.length, from: rule.from, to: rule.to });
            break;
        }
    }

    return sites;
}

/*
 * Numbers, which in this codebase are nearly all thresholds and steps: the
 * notch a wheel moves by, how many readings a profile may lapse over, how far
 * clear of a limit a battery has to climb. Each is replaced by something next
 * to it, which is the mistake somebody makes rather than damage.
 */
function _numberSites(code) {
    let sites = [];
    let pattern = /(^|[^\w.$])(\d+)(?![\w.])/g;
    let match;

    while ((match = pattern.exec(code)) !== null) {
        let at = match.index + match[1].length;
        let value = Number(match[2]);
        let to = value === 0 ? "1" : (value === 1 ? "0" : String(value + 1));
        sites.push({ at: at, length: match[2].length, from: match[2], to: to });
        /* Overlapping matches would otherwise be skipped, since the pattern
         * consumes the character in front of the number. */
        pattern.lastIndex = at + match[2].length;
    }

    return sites;
}

/*
 * `return` with nothing after it, so a function that answers stops answering.
 * Everything here that hands a value back is read by somebody.
 *
 * Not where the answer is already null or undefined. Replacing `return null`
 * with `return null` is a mutant nothing can kill, and an unkillable mutant is
 * worse than no mutant: it sits in the survivors asking to be chased, and
 * whoever chases it will find that the only way to make it die is to assert
 * something untrue.
 */
function _returnSites(code) {
    let sites = [];
    let pattern = /\breturn\s+(?!null\s*;|undefined\s*;)(?=[^;\n])/g;
    let match;

    while ((match = pattern.exec(code)) !== null)
        sites.push({ at: match.index, length: 6, from: "return", to: "return null; //" });

    return sites;
}

function mutants(source) {
    let code = Scan.mask(source);
    let found = [].concat(_operatorSites(code), _numberSites(code), _returnSites(code));

    return found.map(site => ({
        line: Scan.lineAt(source, site.at),
        from: site.from,
        to: site.to,
        source: source.slice(0, site.at) + site.to + source.slice(site.at + site.length),
    })).sort((a, b) => a.line - b.line);
}

/* ---------------------------------------------------------------- */
/* running them                                                      */

/* A seeded shuffle, so that --sample takes a different slice on a different
 * seed and the same slice on the same one. Nothing here may read a clock. */
function shuffled(items, seed) {
    let state = seed >>> 0 || 1;
    let out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
        state = (state * 1664525 + 1013904223) >>> 0;
        let j = state % (i + 1);
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

function run(argv, environment) {
    let [, , , status] = GLib.spawn_sync(ROOT, argv, environment,
                                         GLib.SpawnFlags.SEARCH_PATH, null);
    return status;
}

/*
 * The copy to work on, and a short fuse on anything asynchronous.
 *
 * A mutant that breaks a callback does not fail a case, it stops one
 * answering - and the harness waits five seconds before calling that a
 * failure. Across hundreds of mutant runs, that is the difference between a
 * run somebody makes and a run somebody means to make one day. Two seconds
 * leave room for the live install rollback's two applet reloads while the
 * outer timeout still catches a callback that will never arrive; cases that
 * talk to a real daemon keep the generous default in an ordinary run.
 */
function environmentWith(xletDir) {
    return GLib.get_environ()
        .filter(entry => entry.indexOf("POWERTOYS_XLET_DIR=") !== 0 &&
                         entry.indexOf("POWERTOYS_SETTLE_MS=") !== 0)
        .concat(["POWERTOYS_XLET_DIR=" + xletDir, "POWERTOYS_SETTLE_MS=2000"]);
}

function sourceFiles() {
    return Sources.jsFiles(XLET + "/lib", "lib/");
}

/*
 * Every source in the applet, so the report can say which of them this run did
 * not enumerate. sourceFiles() above is lib/ alone, because applet.js and the
 * modules under ui/ build Cinnamon widgets: no case can load them, so every
 * mutant made in them would be reported as a survivor. Why that has to be said
 * out loud rather than left out is in tools/sources.js.
 */
function allSources() {
    let entries = [];
    for (let name of Sources.jsFiles(XLET, "")) {
        try {
            entries.push({ name: name,
                           lines: Loader.read(XLET + "/" + name).split("\n").length });
        } catch (error) {
            /* listed a moment ago and gone now; it is not ours to mutate either */
        }
    }
    return entries;
}

/* ---------------------------------------------------------------- */

let args = ARGV.slice();
let minimum = 80;
let quiet = false;
let seed = 1;
let sample = 0;
let fullSuite = false;
let jobCount = 1;
let files = [];

try {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--min")
            minimum = Measure.minimum(args[++i]);
        else if (args[i] === "--seed")
            seed = Number(args[++i]);
        else if (args[i] === "--sample")
            sample = Number(args[++i]);
        else if (args[i] === "--quiet")
            quiet = true;
        else if (args[i] === "--full-suite")
            fullSuite = true;
        else if (args[i] === "--jobs")
            jobCount = Number(args[++i]);
        else
            files.push(args[i]);
    }
} catch (error) {
    printerr(error.message);
    System.exit(2);
}

if (!Number.isInteger(jobCount) || jobCount < 1) {
    printerr("--jobs needs a positive integer");
    System.exit(2);
}

if (files.length === 0)
    files = sourceFiles();

let plans = {};
let pending = [];
for (let file of files) {
    let path = XLET + "/" + file;
    let original = Loader.read(path);
    let candidates = mutants(original);

    if (sample > 0 && candidates.length > sample)
        candidates = shuffled(candidates, seed).slice(0, sample).sort((a, b) => a.line - b.line);

    plans[file] = { original: original, candidates: candidates, results: [] };
    for (let mutant of candidates)
        pending.push({ file: file, mutant: mutant, order: pending.length });
}

/*
 * Nothing to mutate is nothing measured. A run with no candidate in it used
 * to score 100% and pass any threshold; it says nothing about the suite, and
 * is refused before a workspace is made or a suite is run for it.
 */
if (pending.length === 0) {
    printerr("mutants FAIL no mutant could be made in " + files.join(", ") +
             "; nothing was measured");
    System.exit(1);
}

/*
 * The copy everything is done to: the applet, and the suite that runs against
 * it. Made once, and one file in it is rewritten per mutant.
 *
 * The tests are copied as well as the sources so that a run in progress is not
 * reading a case file somebody is in the middle of writing. A mutation run
 * takes minutes, which is long enough for that to happen, and a survivor
 * reported against a half written case is worse than no answer.
 */
let work = GLib.dir_make_tmp("powertoys-mutate-XXXXXX");
let copy = work + "/files/" + UUID;
/* The tests read root fixtures as well as the applet, so the baseline is the
 * whole project: see tools/mutation_run.js. */
let uncopied = MutationRun.copyBaseline(ROOT, work);
if (uncopied !== null) {
    printerr("could not copy " + uncopied + " to " + work);
    run(["rm", "-rf", work], null);
    System.exit(2);
}

let environment = environmentWith(copy);

function sourcesIn(directory, names, prefix) {
    let sources = {};
    for (let name of names)
        sources[prefix + name] = Loader.read(directory + "/" + name);
    return sources;
}

let libraryNames = Sources.jsFiles(copy + "/lib", "");
let caseNames = Sources.jsFiles(work + "/tests/cases", "");
let librarySources = sourcesIn(copy + "/lib", libraryNames, "lib/");
let caseSources = sourcesIn(work + "/tests/cases", caseNames, "");
let namedCaseSources = {};
for (let name in caseSources)
    namedCaseSources[name.slice(0, -3)] = caseSources[name];

/*
 * The suite, under a clock.
 *
 * A mutant does not only make cases fail; it can stop the run finishing at
 * all. A loop that no longer reaches its end, a callback that no longer
 * answers something the harness is waiting on - and there is no answer coming,
 * so a run without a limit waits for ever and takes the mutation run with it.
 *
 * Running out of time is not a failing case, though. A mutant that hangs the
 * suite runs out of it, and so does a survivor on a busy machine, so a timeout
 * is reported as inconclusive and kept out of the score: see
 * MutationRun.outcome.
 */
let suite = ["timeout", "--kill-after=2", "10", "cjs", work + "/tests/run.js"];

function suiteFor(file) {
    if (fullSuite)
        return suite;
    let first = MutationPlan.impactedCases(file, librarySources, namedCaseSources);
    return suite.concat(["--fail-fast", "--prioritize", first.join(",")]);
}

/* A suite that is not green against the copy says nothing about a mutant. */
if (run(suite, environment) !== 0) {
    printerr("the suite does not pass against an unmutated copy; nothing to learn here");
    run(["rm", "-rf", work], null);
    System.exit(2);
}

/*
 * Workers share the immutable copied suite and fixtures, but each owns an
 * applet copy. No process can observe another process's mutant. The CJS
 * process boundary remains one per mutant, which also gives every run a fresh
 * module cache and fresh test globals.
 */
let workerCount = Math.min(jobCount, pending.length);
let workers = [];
for (let i = 0; i < workerCount; i++) {
    let workerCopy = work + "/workers/" + i + "/" + UUID;
    GLib.mkdir_with_parents(GLib.path_get_dirname(workerCopy), 0o755);
    if (run(["cp", "-r", copy, workerCopy], null) !== 0) {
        printerr("could not create isolated mutation worker " + i);
        run(["rm", "-rf", work], null);
        System.exit(2);
    }
    workers.push({ copy: workerCopy, environment: environmentWith(workerCopy), pid: 0 });
}

let next = 0;
let completed = 0;
let loop = new GLib.MainLoop(null, false);
let spawnFlags = GLib.SpawnFlags.SEARCH_PATH |
    GLib.SpawnFlags.DO_NOT_REAP_CHILD |
    GLib.SpawnFlags.STDOUT_TO_DEV_NULL |
    GLib.SpawnFlags.STDERR_TO_DEV_NULL;

function startNext(worker) {
    if (next >= pending.length) {
        if (completed === pending.length)
            loop.quit();
        return;
    }

    let job = pending[next++];
    let target = worker.copy + "/" + job.file;
    GLib.file_set_contents(target, job.mutant.source);

    let spawned;
    try {
        spawned = GLib.spawn_async(ROOT, suiteFor(job.file), worker.environment,
                                   spawnFlags, null);
    } catch (error) {
        printerr("could not start mutation test: " + error.message);
        GLib.file_set_contents(target, plans[job.file].original);
        for (let active of workers) {
            if (active.pid)
                run(["kill", "-TERM", String(active.pid)], null);
        }
        run(["rm", "-rf", work], null);
        System.exit(2);
    }

    worker.pid = spawned[1];
    GLib.child_watch_add(GLib.PRIORITY_DEFAULT, worker.pid, function (pid, status) {
        GLib.spawn_close_pid(pid);
        worker.pid = 0;
        GLib.file_set_contents(target, plans[job.file].original);

        /* Every case still runs before a survivor is recorded. A killed
         * mutant stops at its first failure, after the cases most likely to
         * reach this library have been moved to the front. */
        plans[job.file].results.push({ mutant: job.mutant, order: job.order,
                                       outcome: MutationRun.outcome(status) });

        completed++;
        startNext(worker);
    });
}

/* Do not leave timeout/CJS descendants behind when an interactive run is
 * cancelled. GNU timeout forwards TERM to the command it supervises. */
function interrupted(signal) {
    for (let worker of workers) {
        if (worker.pid)
            run(["kill", "-TERM", String(worker.pid)], null);
    }
    run(["rm", "-rf", work], null);
    System.exit(128 + signal);
}

let signalSources = [];
if (workerCount > 0) {
    signalSources.push(GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 2,
                                            () => interrupted(2)));
    signalSources.push(GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 15,
                                            () => interrupted(15)));
    for (let worker of workers)
        startNext(worker);
    loop.run();
    for (let source of signalSources)
        GLib.source_remove(source);
}

run(["rm", "-rf", work], null);

let all = [];
for (let file of files) {
    let plan = plans[file];
    plan.results.sort((a, b) => a.order - b.order);
    for (let result of plan.results)
        all.push(Object.assign({ file: file }, result));

    if (!quiet) {
        let counts = MutationRun.tally(plan.results.map(result => result.outcome));
        print(file + "  " + Measure.figure(Measure.percentage(counts.killed, counts.answered)) +
              "  " + counts.killed + " of " + counts.answered + " caught" +
              (counts.timeout + counts.error === 0 ? ""
                  : ", " + (counts.timeout + counts.error) + " without an answer"));
    }
}

let totals = MutationRun.tally(all.map(result => result.outcome));
let total = totals.answered;
let score = Measure.percentage(totals.killed, total);
let survivors = all.filter(result => result.outcome === "survived");

let unmutated = Sources.unreached(allSources(), files);
let unmutatedLines = Sources.totalLines(unmutated);

if (!quiet && unmutated.length > 0) {
    print("not mutated  " + unmutated.length + " files, " + unmutatedLines +
          " lines: no case can load them, so no case could kill a mutant in them");
    for (let entry of Sources.lines(unmutated))
        print("           " + entry);
}

function described(result) {
    return result.file + ":" + result.mutant.line + "  " + result.mutant.from + " -> " +
        (result.mutant.to === "" ? "(dropped)" : result.mutant.to);
}

let unanswered = all.filter(result => result.outcome === "timeout" ||
                                      result.outcome === "error");
if (survivors.length > 0 || unanswered.length > 0) {
    printerr("");
    for (let survivor of survivors)
        printerr("  survived  " + described(survivor));
    for (let result of unanswered) {
        printerr((result.outcome === "timeout" ? "  timed out " : "  no answer ") +
                 described(result));
    }
}

/* A runner that could not answer about a mutant is a broken run, not a
 * finding about the suite, whatever the score of the rest. */
if (totals.error > 0) {
    printerr("");
    printerr("mutants FAIL the suite runner failed for " + totals.error +
             " mutants, listed above; their results say nothing");
    System.exit(2);
}

if (score === null || score < minimum) {
    printerr("");
    printerr("mutants FAIL " + Measure.figure(score) + " caught of " + total + ", under " +
             minimum + "%");
    System.exit(1);
}

print("mutants ok   " + score + "% of " + total + " caught, " +
      survivors.length + " survived" +
      (totals.timeout === 0 ? ""
          : "; " + totals.timeout + " timed out, inconclusive and not scored") +
      (unmutated.length === 0 ? ""
          : "; " + unmutatedLines + " lines were not mutated, listed above"));
