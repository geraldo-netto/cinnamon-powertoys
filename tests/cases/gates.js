/*
 * The gates that read the sources, given the mistake each one exists to catch.
 *
 * `make check` runs three tools over the applet's own JavaScript: the parse
 * check, which says the engine will accept the file; the scope check, which
 * says every name written in it exists; and the strings check, which says
 * every sentence it asks to have translated is in the template. Until this
 * file, all that was ever held about them was that the Makefile still names
 * them. A gate whose pattern stopped matching, whose walk stopped descending
 * or whose exit status stopped being read goes on printing "ok" over
 * anything, and nothing here would have said so - which is exactly the shape
 * of a gate that has quietly stopped being one.
 *
 * So each of them is given a file with its own mistake in it and has to fail,
 * and a clean file and has to pass. What the mistakes are is deliberate: each
 * one is invisible to the other two gates, which is the reason all three
 * exist rather than one.
 */

const GLib = imports.gi.GLib;
const Harness = imports.harness;

const Privileged = Harness.requireXlet("./lib/privileged.js");

function root() {
    return Harness.testsDir() + "/..";
}

/* A file of the given text, and the tool's exit status over it. Everything is
 * written into a temporary directory: a gate under test is a process that
 * reads a path, and the path it reads is never one this repository ships. */
function statusOver(tool, text, before) {
    let directory = GLib.dir_make_tmp("powertoys-gate-XXXXXX");
    try {
        let file = directory + "/subject.js";
        GLib.file_set_contents(file, text);
        let argv = ["cjs", root() + "/tools/" + tool].concat(before || []).concat([file]);
        return Harness.settle(done => Privileged._spawn(argv,
            (status, stderr, stdout) => done({
                status: status, output: (stdout || "") + (stderr || ""),
            })), "the " + tool + " run");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

/* The same, for a tool that is handed several files at once: a name to
 * contents map goes in, and the files are written in the order given so a gate
 * that reads only its first operand can be told apart from one that reads all
 * of them. */
function statusOverAll(tool, files, before) {
    let directory = GLib.dir_make_tmp("powertoys-gate-XXXXXX");
    try {
        let paths = [];
        for (let name in files) {
            GLib.file_set_contents(directory + "/" + name, files[name]);
            paths.push(directory + "/" + name);
        }
        let argv = ["sh", root() + "/tools/" + tool].concat(before || []).concat(paths);
        return Harness.settle(done => Privileged._spawn(argv,
            (status, stderr, stdout) => done({
                status: status, output: (stdout || "") + (stderr || ""),
            })), "the " + tool + " run");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

/* A file every gate is happy with, so a failure below is about the mistake
 * that was added and not about the file it was added to. */
const CLEAN = "const Value = 1;\nfunction use(what) {\n    return what + Value;\n}\n";

/* The shell equivalents. `a.sh` is first on the command line, so a gate that
 * stops after its first operand passes `b.sh` without reading it. */
const CLEAN_SHELL = "#!/bin/sh\necho fine\n";
const BROKEN_SHELL = "#!/bin/sh\nif [ 1 ; then\n";

var cases = {};

cases["the parse check rejects what the engine would reject"] = function () {
    let broken = statusOver("parse-check.js", "function main( {\n");
    Harness.ok(broken.status !== 0,
               "a file the engine cannot parse fails: " + broken.output);
    Harness.ok(broken.output.indexOf("parse FAIL") >= 0,
               "and says which file: " + broken.output);

    let clean = statusOver("parse-check.js", CLEAN);
    Harness.equal(clean.status, 0, "an ordinary file passes: " + clean.output);
};

cases["the scope check rejects a name that resolves to nothing"] = function () {
    /* Valid JavaScript, and the parse check has nothing to say about it: the
     * mistake is that `missing` was never declared, which is a ReferenceError
     * on the line that runs and on no line before it. */
    let broken = statusOver("scope-check.js",
                            "function use() {\n    return missing + 1;\n}\n");
    Harness.ok(broken.status !== 0,
               "an undeclared name fails: " + broken.output);
    Harness.ok(broken.output.indexOf("missing") >= 0,
               "and the name is in the report: " + broken.output);

    let clean = statusOver("scope-check.js", CLEAN);
    Harness.equal(clean.status, 0, "an ordinary file passes: " + clean.output);
};

/* A default is an expression like any other, evaluated where the earlier
 * parameters are already bound; so is a default inside a destructuring
 * pattern, wherever the pattern binds. */
cases["the scope check binds the rest of a pattern"] = function () {
    let accepted = statusOver("scope-check.js",
        "function f(values) {\n" +
        "    let [first, ...others] = values;\n" +
        "    let { a, ...remaining } = first;\n" +
        "    return [a, others, remaining];\n" +
        "}\n" +
        "const g = ([head, ...tail], { b, ...rest }) => [head, tail, b, rest];\n" +
        "for (let [k, ...v] of []) print(k, v);\n" +
        "print(f([]), g([], {}));\n");
    Harness.equal(accepted.status, 0,
                  "a rest element binds its name in every pattern: " + accepted.output);
};

cases["the scope check resolves defaults and destructuring defaults"] = function () {
    let accepted = statusOver("scope-check.js",
        "function f(first, second = first + 1, { third = second } = {}, [fourth = third] = []) {\n" +
        "    return fourth;\n" +
        "}\n" +
        "let { fifth = f } = {};\n" +
        "let [sixth = fifth] = [];\n" +
        "const g = (one, two = one) => two + sixth;\n" +
        "g(1);\n");
    Harness.equal(accepted.status, 0,
                  "earlier parameters and bindings resolve: " + accepted.output);
    for (let [what, text, name] of [
        ["a parameter default", "function f(a = missingDefault) { return a; }\nf();\n",
         "missingDefault"],
        ["an arrow parameter default", "const f = (a = missingArrow) => a;\nf();\n",
         "missingArrow"],
        ["an object pattern parameter default",
         "function f({ a = missingObject } = {}) { return a; }\nf();\n", "missingObject"],
        ["an array pattern parameter default",
         "function f([a = missingArray] = []) { return a; }\nf();\n", "missingArray"],
        ["a parameter pattern's own default value",
         "function f({ a } = missingWhole) { return a; }\nf();\n", "missingWhole"],
        ["a declaration pattern default", "let { a = missingLet } = {};\nprint(a);\n",
         "missingLet"],
        ["a computed pattern key", "let { [missingKey]: a } = {};\nprint(a);\n",
         "missingKey"],
        ["a computed literal key", "let o = { [missingLiteral]: 1 };\nprint(o);\n",
         "missingLiteral"],
        ["a computed class member", "class C { [missingMember]() {} }\nprint(C);\n",
         "missingMember"],
        ["a catch pattern default",
         "try { print(1); } catch ({ message = missingCatch }) { print(message); }\n",
         "missingCatch"],
    ]) {
        let refused = statusOver("scope-check.js", text);
        Harness.ok(refused.status !== 0, "an undefined name in " + what + " fails: " +
                   refused.output);
        Harness.ok(refused.output.indexOf(name) >= 0, "and is named: " + refused.output);
    }
};

cases["the strings check rejects a sentence the template does not carry"] = function () {
    let pot = Harness.xletDir() + "/po/" +
              "cinnamon-powertoys@geraldo-netto.pot";
    let broken = statusOver("strings-check.js",
                            'const _ = 1;\nlet asked = _("a sentence no template carries");\n',
                            [pot]);
    Harness.ok(broken.status !== 0,
               "an untranslated sentence fails: " + broken.output);
    Harness.ok(broken.output.indexOf("make pot") >= 0,
               "and says what to do about it: " + broken.output);

    /* A sentence the template does carry, so what is proved is that the
     * lookup answers both ways rather than that it always refuses. */
    let clean = statusOver("strings-check.js",
                           'const _ = 1;\nlet asked = _("Balanced");\n', [pot]);
    Harness.equal(clean.status, 0,
                  "a sentence in the template passes: " + clean.output);
};

/* The template is looked up by msgid, and a msgid can be any sentence -
 * including one that names a property every plain object inherits. */
cases["the strings check does not find inherited names in the template"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-strings-XXXXXX");
    try {
        let names = ["constructor", "toString", "__proto__", "hasOwnProperty"];
        let source = "const _ = 1;\n" +
            names.map(name => "let " + name.replace(/_/g, "") + " = _(\"" + name + "\");\n")
                .join("");
        GLib.file_set_contents(directory + "/subject.js", source);
        GLib.file_set_contents(directory + "/empty.pot", 'msgid ""\nmsgstr ""\n');
        GLib.file_set_contents(directory + "/carrying.pot", 'msgid ""\nmsgstr ""\n\n' +
            names.map(name => "msgid \"" + name + "\"\nmsgstr \"\"\n").join("\n"));
        let run = pot => Harness.settle(done => Privileged._spawn(
            ["cjs", root() + "/tools/strings-check.js", directory + "/" + pot,
             directory + "/subject.js"],
            (status, stderr, stdout) => done({ status: status,
                                               output: (stdout || "") + (stderr || "") })),
        "the strings check over " + pot);
        let absent = run("empty.pot");
        Harness.ok(absent.status !== 0, "an empty template carries none of them");
        for (let name of names)
            Harness.ok(absent.output.indexOf(JSON.stringify(name)) >= 0,
                       name + " is reported missing: " + absent.output);
        let present = run("carrying.pot");
        Harness.equal(present.status, 0,
                      "a template carrying them satisfies them: " + present.output);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

/*
 * The one that had stopped being a gate.
 *
 * `sh -n a.sh b.sh` parses a.sh and hands b.sh to it as $1, so the Makefile
 * line that read "shell ok     helper and install scripts" had only ever
 * parsed the helper. What is held here is the property that mistake broke:
 * a bad script anywhere in the list fails, not only a bad first one.
 */
cases["the shell syntax check reads every script, not the first"] = function () {
    let broken = statusOverAll("shell-syntax.sh",
                               { "a.sh": CLEAN_SHELL, "b.sh": BROKEN_SHELL });
    Harness.ok(broken.status !== 0,
               "a script after the first one still fails: " + broken.output);

    let first = statusOverAll("shell-syntax.sh",
                              { "a.sh": BROKEN_SHELL, "b.sh": CLEAN_SHELL });
    Harness.ok(first.status !== 0,
               "and so does a bad first one: " + first.output);

    let clean = statusOverAll("shell-syntax.sh",
                              { "a.sh": CLEAN_SHELL, "b.sh": CLEAN_SHELL });
    Harness.equal(clean.status, 0, "two ordinary scripts pass: " + clean.output);
    Harness.ok(clean.output.indexOf("2 scripts") >= 0,
               "and it says how many it read: " + clean.output);
};
