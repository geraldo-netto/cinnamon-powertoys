/* The release archive. What is worth holding is that two builds of the same
 * commit are the same bytes - otherwise the checksum published beside it says
 * only which machine built it - and that what goes in is the payload a user
 * receives and none of the tooling that produced it. */

const GLib = imports.gi.GLib;
const ByteArray = imports.byteArray;
const Harness = imports.harness;

const Privileged = Harness.requireXlet("./lib/privileged.js");

const UUID = "cinnamon-powertoys@geraldo-netto";
const HELPER = "/usr/local/lib/cinnamon-powertoys/powertoys-helper";
const POLICY = "polkit/io.github.geraldo-netto.cinnamon-powertoys.policy";

function root() {
    return Harness.testsDir() + "/..";
}

function build(output, options) {
    let settings = options || {};
    let argv = ["python3", root() + "/tools/build-package.py",
                "--root", settings.root || root(),
                "--uuid", UUID,
                "--policy", settings.policy || POLICY,
                "--helper", settings.helper || HELPER,
                "--output", output];
    return Harness.settle(done => Privileged._spawn(argv, (status, stderr, stdout) => done({
        status: status, stderr: stderr, stdout: stdout || "",
    })), "the package build");
}

function temporary(body) {
    let directory = GLib.dir_make_tmp("powertoys-package-XXXXXX");
    try {
        return body(directory);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

function checksum(directory) {
    let listing = Gio_children(directory).filter(name => name.substr(-7) === ".sha256");
    Harness.equal(listing.length, 1, "one checksum was written");
    let [, bytes] = GLib.file_get_contents(directory + "/" + listing[0]);
    return ByteArray.toString(bytes).trim();
}

function Gio_children(directory) {
    let names = [];
    let folder = imports.gi.Gio.File.new_for_path(directory);
    let entries = folder.enumerate_children("standard::name",
        imports.gi.Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = entries.next_file(null)) !== null)
        names.push(info.get_name());
    entries.close(null);
    return names.sort();
}

/* Reads the archive's member names and their recorded modes with the unzip
 * the runner already has, so nothing here has to implement the format.
 *
 * A missing unzip is a failure and not a skip, for the reason the Makefile
 * gives about shellcheck and flake8: everything below - what the archive
 * carries, what it leaves out, which entry is executable - is read through
 * this one call, so a skip here retires the release gate entirely and says
 * "ok" while doing it. */
function entries(archive) {
    let result = Harness.settle(done => Privileged._spawn(
        ["unzip", "-Z", "-l", archive],
        (status, stderr, stdout) => done({ status: status, stderr: stderr,
                                           stdout: stdout || "" })),
        "the archive listing");
    if (result.status !== 0)
        Harness.fail("unzip is needed to read the archive: " + (result.stderr || ""));
    return result.stdout.split("\n")
        .map(line => line.trim())
        .filter(line => line !== "" && line.indexOf(UUID + "/") >= 0)
        .map(line => {
            let parts = line.split(/\s+/);
            return { mode: parts[0], name: parts[parts.length - 1] };
        });
}

var cases = {};

cases["the same commit builds the same archive twice"] = function () {
    temporary(directory => {
        let first = build(directory + "/one");
        Harness.equal(first.status, 0, "the first build succeeded: " + first.stderr);
        let second = build(directory + "/two");
        Harness.equal(second.status, 0, "the second build succeeded: " + second.stderr);
        Harness.equal(checksum(directory + "/one").split(" ")[0],
                      checksum(directory + "/two").split(" ")[0],
                      "and both produced the same bytes");
    });
};

cases["the checksum describes the archive beside it"] = function () {
    temporary(directory => {
        let output = directory + "/dist";
        Harness.equal(build(output).status, 0, "the archive was built");
        let listing = Gio_children(output);
        Harness.deepEqual(listing,
                          [UUID + "-1.0.0.zip", UUID + "-1.0.0.zip.sha256"],
                          "the archive is named for the UUID and the metadata version");
        let recorded = checksum(output);
        Harness.equal(recorded.split(/\s+/)[1], UUID + "-1.0.0.zip",
                      "the checksum names the file it is for");
        let verified = Harness.settle(done => Privileged._spawn(
            ["sh", "-c", 'cd "$1" && sha256sum -c ./*.sha256', "verify", output],
            (status, stderr) => done({ status: status, stderr: stderr })),
            "the checksum verification");
        Harness.equal(verified.status, 0, "and it verifies: " + verified.stderr);
    });
};

/* Every file under a directory, as a relative name. What the packaging tool
 * walks, walked again from the other side. */
function filesUnder(directory, prefix) {
    let names = [];
    let folder = imports.gi.Gio.File.new_for_path(directory);
    if (!folder.query_exists(null))
        return names;
    let listing = folder.enumerate_children("standard::name,standard::type",
        imports.gi.Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = listing.next_file(null)) !== null) {
        let name = info.get_name();
        if (info.get_file_type() === imports.gi.Gio.FileType.DIRECTORY)
            names = names.concat(filesUnder(directory + "/" + name, prefix + name + "/"));
        else
            names.push(prefix + name);
    }
    listing.close(null);
    return names.sort();
}

function directoriesUnder(directory, prefix) {
    let names = [];
    let folder = imports.gi.Gio.File.new_for_path(directory);
    if (!folder.query_exists(null))
        return names;
    let listing = folder.enumerate_children("standard::name,standard::type",
        imports.gi.Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = listing.next_file(null)) !== null) {
        let name = info.get_name();
        if (info.get_file_type() === imports.gi.Gio.FileType.DIRECTORY) {
            names.push(prefix + name + "/");
            names = names.concat(directoriesUnder(directory + "/" + name,
                                                   prefix + name + "/"));
        }
    }
    listing.close(null);
    return names.sort();
}

cases["the archive is the payload, all of it and nothing else"] = function () {
    /* Both directions, and derived on both sides.
     *
     * What was here was a handful of names somebody expected to find - one
     * library, the template, applet.js - which says nothing about the file
     * beside them. A payload file left out of the archive ships an applet
     * that loads until it reaches the missing module; a file in the archive
     * that is in no tree is something that travelled with a release nobody
     * chose to publish. Neither shows up in a spot check. */
    temporary(directory => {
        let output = directory + "/dist";
        Harness.equal(build(output).status, 0, "the archive was built");
        let members = entries(output + "/" + UUID + "-1.0.0.zip");
        let names = members.filter(member => member.mode[0] !== "d")
            .map(member => member.name);

        let payload = filesUnder(root() + "/files/" + UUID, "");
        Harness.ok(payload.length > 40, "there is a payload to compare against");
        Harness.deepEqual(names.filter(name => name.indexOf(UUID + "/files/") === 0).sort(),
                          payload.map(name => UUID + "/files/" + UUID + "/" + name),
                          "every payload file is in the archive and every archived one is a payload file");

        Harness.deepEqual(names.filter(name => name.indexOf(UUID + "/files/") !== 0).sort(),
                          [UUID + "/LICENSE", UUID + "/README.md", UUID + "/docs/panel.png",
                           UUID + "/info.json", UUID + "/screenshot.png"],
                          "and the wrapper assets with what the README links to are the rest");

        for (let name of members.map(member => member.name)) {
            Harness.ok(name.indexOf(UUID + "/") === 0,
                       name + " is under the single top-level directory");
        }
    });
};

/* The README is the first thing a user of the archive reads. Every relative
 * link in it resolves inside the extracted archive, and the licence it links
 * to is the complete notice the MIT terms require copies to carry. */
cases["every README link resolves in the extracted archive"] = function () {
    temporary(directory => {
        let output = directory + "/dist";
        Harness.equal(build(output).status, 0, "the archive was built");
        let extracted = directory + "/extracted";
        let unpacked = Harness.settle(done => Privileged._spawn(
            ["unzip", "-q", output + "/" + UUID + "-1.0.0.zip", "-d", extracted],
            (status, stderr) => done({ status: status, stderr: stderr })), "the extraction");
        Harness.equal(unpacked.status, 0, "the archive extracts: " + unpacked.stderr);
        let base = extracted + "/" + UUID;
        let readme = Harness.readFile(base + "/README.md");
        let links = [];
        let pattern = /\]\(([^)\s]+)\)/g;
        let match;
        while ((match = pattern.exec(readme)) !== null)
            links.push(match[1]);
        let relative = links.filter(link => !/^(#|[a-z]+:)/.test(link));
        Harness.ok(relative.length > 0, "the README has relative links to check");
        for (let link of relative) {
            let target = link.split("#")[0];
            Harness.ok(GLib.file_test(base + "/" + target, GLib.FileTest.EXISTS),
                       "README link " + link + " resolves in the archive");
        }
        Harness.equal(Harness.readFile(base + "/LICENSE"), Harness.readFile(root() + "/LICENSE"),
                      "the archive carries the complete licence notice");
        Harness.ok(Harness.readFile(base + "/LICENSE").indexOf(
            "The above copyright notice and this permission notice shall be included") >= 0,
            "including the permission notice");
    });
};

cases["the archive records every directory in its intended mode"] = function () {
    temporary(directory => {
        let output = directory + "/dist";
        Harness.equal(build(output).status, 0, "the archive was built");
        let members = entries(output + "/" + UUID + "-1.0.0.zip");
        let directories = members.filter(member => member.mode[0] === "d");
        let payload = directoriesUnder(root() + "/files/" + UUID, "")
            .map(name => UUID + "/files/" + UUID + "/" + name);
        let expected = [UUID + "/", UUID + "/docs/", UUID + "/files/",
                        UUID + "/files/" + UUID + "/"]
            .concat(payload).sort();

        Harness.deepEqual(directories.map(member => member.name).sort(), expected,
                          "every payload directory and wrapper ancestor is explicit");
        for (let member of directories) {
            Harness.equal(member.mode, "drwxr-xr-x",
                          member.name + " is a Unix directory at 0755");
            Harness.ok(member.name.substr(-1) === "/",
                       member.name + " uses the ZIP directory suffix");
        }
    });
};

cases["the archive records every file in its intended mode"] = function () {
    temporary(directory => {
        let output = directory + "/dist";
        Harness.equal(build(output).status, 0, "the archive was built");
        let members = entries(output + "/" + UUID + "-1.0.0.zip")
            .filter(member => member.mode[0] !== "d");
        for (let member of members) {
            let expected = member.name.substr(-16) === "powertoys-helper" ?
                "-rwxr-xr-x" : "-rw-r--r--";
            Harness.equal(member.mode, expected,
                          member.name + " carries its intended Unix file mode");
        }
    });
};

cases["a release cannot be cut from a tree the checks reject"] = function () {
    temporary(directory => {
        /* A working copy of the tree whose action grants more than it may.
         * The build has to refuse it rather than package it. Only what the
         * build reads is copied - a whole-tree copy would carry the history
         * and the coverage output through every run of this case. */
        let copy = directory + "/tree";
        GLib.mkdir_with_parents(copy, 0o755);
        let copied = Harness.settle(done => Privileged._spawn(
            ["sh", "-c",
             'cd "$1" && cp -R files polkit tools info.json README.md screenshot.png LICENSE docs "$2"',
             "tree-copy", root(), copy],
            (status, stderr) => done({ status: status, stderr: stderr })), "the tree copy");
        Harness.equal(copied.status, 0, "the tree was copied: " + copied.stderr);

        let action = copy + "/" + POLICY;
        let source = Harness.readFile(action);
        GLib.file_set_contents(action,
            source.replace("<allow_any>no</allow_any>", "<allow_any>yes</allow_any>"));
        let widened = build(directory + "/dist", { root: copy });
        Harness.ok(widened.status !== 0, "a widened action fails the build");

        GLib.file_set_contents(action, source);
        let helper = build(directory + "/dist", { root: copy, helper: "/tmp/helper" });
        Harness.ok(helper.status !== 0,
                   "and so does an action that authorises another executable");
    });
};

cases["a payload carrying the ledger is refused before anything is packaged"] = function () {
    temporary(directory => {
        let copy = directory + "/tree";
        GLib.mkdir_with_parents(copy, 0o755);
        let copied = Harness.settle(done => Privileged._spawn(
            ["sh", "-c",
             'cd "$1" && cp -R files polkit tools info.json README.md screenshot.png LICENSE docs "$2"',
             "tree-copy", root(), copy],
            (status, stderr) => done({ status: status, stderr: stderr })), "the tree copy");
        Harness.equal(copied.status, 0, "the tree was copied: " + copied.stderr);
        GLib.file_set_contents(copy + "/files/" + UUID + "/lib/TODO.md", "ledger\n");
        let output = directory + "/dist";
        let result = build(output, { root: copy });
        Harness.ok(result.status !== 0, "the build refuses the tree: " + result.stderr);
        Harness.equal(GLib.file_test(output, GLib.FileTest.EXISTS) &&
                      Gio_children(output).length > 0, false, "and wrote nothing");
    });
    let workflow = Harness.readFile(root() + "/.github/workflows/check.yml");
    Harness.ok(/for unwanted in [^\n]*\bTODO\.md\b/.test(workflow),
               "the packaging job's guard names TODO.md too");
};

cases["a linked payload directory fails the build rather than vanishing"] = function () {
    /* The layout gate refuses this first; the packager must not rely on it. */
    temporary(directory => {
        let copy = directory + "/tree";
        GLib.mkdir_with_parents(copy, 0o755);
        Harness.settle(done => Privileged._spawn(
            ["sh", "-c",
             'cd "$1" && cp -R files polkit tools info.json README.md screenshot.png LICENSE docs "$2" && ' +
             'printf "#!/bin/sh\\nexit 0\\n" > "$2/tools/check-layout.sh" && ' +
             'mv "$2/files/$3/icons" "$2/icons-elsewhere" && ' +
             'ln -s "$2/icons-elsewhere" "$2/files/$3/icons"',
             "tree-copy", root(), copy, UUID],
            (status, stderr) => done({ status: status, stderr: stderr })), "the tree copy");
        let output = directory + "/dist";
        let result = build(output, { root: copy });
        Harness.ok(result.status !== 0, "a linked directory fails the build: " + result.stderr);
        Harness.ok(result.stderr.indexOf("icons") >= 0, "naming it: " + result.stderr);
        Harness.equal(GLib.file_test(output, GLib.FileTest.EXISTS) &&
                      Gio_children(output).length > 0, false, "and nothing was written");
    });
};

cases["the release target and its job are wired to the tool"] = function () {
    let makefile = Harness.readFile(root() + "/Makefile");
    Harness.ok(makefile.indexOf("PACKAGE_TOOL := tools/build-package.py") >= 0,
               "the Makefile names the packaging tool once");
    Harness.ok(/^dist:$/m.test(makefile), "and exposes it as make dist");
    Harness.ok(!/rm -[a-z]*r[a-z]* .*DIST_DIR/.test(makefile),
               "which never clears the caller's output directory");

    let workflow = Harness.readFile(root() + "/.github/workflows/check.yml");
    Harness.ok(/^ {2}package:$/m.test(workflow), "the workflow builds the package");
    Harness.ok(workflow.indexOf("make dist") >= 0, "with the same target");
    Harness.ok(workflow.indexOf("sha256sum -c") >= 0, "verifies the checksum");
    Harness.ok(workflow.indexOf("install.sh") >= 0 &&
               workflow.indexOf("tools/uninstall.sh") >= 0,
               "and installs and removes the packaged payload");
};
