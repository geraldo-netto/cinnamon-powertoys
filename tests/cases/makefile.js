/* Project operations that are declarative Make recipes rather than loadable
 * code. Hold their ordering to the safety property the command depends on. */

const GLib = imports.gi.GLib;
const Harness = imports.harness;

const Privileged = Harness.requireXlet("./lib/privileged.js");

var cases = {};

cases["the helper install destination is the runtime path"] = function () {
    let source = Harness.readFile(Harness.testsDir() + "/../Makefile");
    Harness.ok(source.indexOf("HELPER_DEST := $(DESTDIR)$(HELPER_PATH)") >= 0,
               "the package root is applied directly to the checked runtime path");
    Harness.ok(source.indexOf("HELPER_DEST := $(HELPER_DIR)/powertoys-helper") < 0,
               "no independently assembled destination can drift from it");
};

cases["policy installation delegates the paired transition"] = function () {
    let source = Harness.readFile(Harness.testsDir() + "/../Makefile");
    Harness.ok(source.indexOf('sh "$(POLICY_TOOL)"') >= 0,
               "the Make target has one owner for both publications");
    Harness.ok(source.indexOf('install -m 0755 "$(UUID)/powertoys-helper"') < 0,
               "the helper is not published independently in the recipe");
    Harness.ok(source.indexOf('install -m 0644 "polkit/$(POLICY)"') < 0,
               "nor is the action");
    Harness.ok(source.indexOf('sh "$(POLICY_TOOL)" uninstall') >= 0,
               "uninstall uses the same transition owner");
    Harness.equal((source.match(/"\$\(POLICY_LOCK\)"/g) || []).length, 2,
                  "install and uninstall pass the same lock target");
};

function policyInstall(options) {
    let directory = GLib.dir_make_tmp("powertoys-policy-install-XXXXXX");
    try {
        let source = directory + "/source";
        let helperSource = source + "/helper";
        let policySource = source + "/action.policy";
        let helper = directory + "/root/usr/local/lib/powertoys/helper";
        let policy = directory + "/root/usr/share/polkit-1/actions/action.policy";
        GLib.mkdir_with_parents(source, 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(helper), 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(policy), 0o755);
        GLib.file_set_contents(helperSource, "new helper\n");
        GLib.file_set_contents(policySource, "new policy\n");
        if (options.existing) {
            GLib.file_set_contents(helper, "old helper\n");
            GLib.file_set_contents(policy, "old policy\n");
        }

        let path = GLib.getenv("PATH") || "/usr/bin:/bin";
        if (options.failPolicyPublish || options.signalHelperPublish) {
            let bin = directory + "/bin";
            GLib.mkdir_with_parents(bin, 0o755);
            let wrapper = "#!/bin/sh\n";
            if (options.failPolicyPublish) {
                wrapper +=
                    "case \"$*\" in *'.powertoys-policy.new.'*) exit 17;; esac\n";
            }
            if (options.signalHelperPublish) {
                wrapper +=
                    "case \"$*\" in\n" +
                    "  *'.powertoys-helper.new.'*)\n" +
                    "    /bin/mv \"$@\" || exit $?\n" +
                    "    kill -TERM \"$PPID\"\n" +
                    "    exit 0;;\n" +
                    "esac\n";
            }
            wrapper += "exec /bin/mv \"$@\"\n";
            writeExecutable(bin + "/mv", wrapper);
            path = bin + ":" + path;
        }

        let tool = Harness.testsDir() + "/../tools/install-policy.sh";
        return Harness.settle(done => Privileged._spawn(
            ["env", "PATH=" + path, "sh", tool,
             "install", helperSource, helper, policySource, policy, directory],
            (status, stderr) => done({
                status: status,
                stderr: stderr,
                helper: GLib.file_test(helper, GLib.FileTest.EXISTS)
                    ? Harness.readFile(helper).trim() : null,
                policy: GLib.file_test(policy, GLib.FileTest.EXISTS)
                    ? Harness.readFile(policy).trim() : null,
                helperExecutable: GLib.file_test(helper, GLib.FileTest.IS_EXECUTABLE),
            })), "the paired policy install");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

function policyUninstall(options) {
    let directory = GLib.dir_make_tmp("powertoys-policy-uninstall-XXXXXX");
    try {
        let source = directory + "/source";
        let helperSource = source + "/helper";
        let policySource = source + "/action.policy";
        let helper = directory + "/root/usr/local/lib/powertoys/helper";
        let policy = directory + "/root/usr/share/polkit-1/actions/action.policy";
        GLib.mkdir_with_parents(source, 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(helper), 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(policy), 0o755);
        GLib.file_set_contents(helperSource, "source helper\n");
        GLib.file_set_contents(policySource, "source policy\n");
        GLib.file_set_contents(helper, "installed helper\n");
        GLib.file_set_contents(policy, "installed policy\n");

        let path = GLib.getenv("PATH") || "/usr/bin:/bin";
        if (options.failPolicyRemoval || options.failRemovalAndRestore ||
                options.signalHelperRemoval) {
            let bin = directory + "/bin";
            GLib.mkdir_with_parents(bin, 0o755);
            let wrapper = "#!/bin/sh\n";
            if (options.failPolicyRemoval) {
                wrapper +=
                    "if [ \"$2\" = \"" + policy + "\" ]; then exit 19; fi\n";
            }
            if (options.failRemovalAndRestore) {
                let failed = directory + "/policy-removal-failed";
                wrapper +=
                    "if [ \"$2\" = \"" + policy + "\" ] && " +
                    "[ ! -e \"" + failed + "\" ]; then\n" +
                    "  touch \"" + failed + "\"\n" +
                    "  exit 19\n" +
                    "fi\n" +
                    "case \"$2\" in *'.powertoys-helper.remove.'*) exit 20;; esac\n";
            }
            if (options.signalHelperRemoval) {
                wrapper +=
                    "if [ \"$2\" = \"" + helper + "\" ]; then\n" +
                    "  /bin/mv \"$@\" || exit $?\n" +
                    "  kill -TERM \"$PPID\"\n" +
                    "  exit 0\n" +
                    "fi\n";
            }
            wrapper += "exec /bin/mv \"$@\"\n";
            writeExecutable(bin + "/mv", wrapper);
            path = bin + ":" + path;
        }

        let tool = Harness.testsDir() + "/../tools/install-policy.sh";
        return Harness.settle(done => Privileged._spawn(
            ["env", "PATH=" + path, "sh", tool,
             "uninstall", helperSource, helper, policySource, policy, directory],
            (status, stderr) => done({
                status: status,
                stderr: stderr,
                helper: GLib.file_test(helper, GLib.FileTest.EXISTS)
                    ? Harness.readFile(helper).trim() : null,
                policy: GLib.file_test(policy, GLib.FileTest.EXISTS)
                    ? Harness.readFile(policy).trim() : null,
            })), "the paired policy uninstall");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["a failed policy publication restores the previous pair"] = function () {
    let outcome = policyInstall({ existing: true, failPolicyPublish: true });
    Harness.equal(outcome.status, 17, "the publication failure is preserved");
    Harness.equal(outcome.helper, "old helper", "the old helper is restored");
    Harness.equal(outcome.policy, "old policy", "the old action remains in force");
};

cases["a failed policy uninstall restores the previous pair"] = function () {
    let outcome = policyUninstall({ failPolicyRemoval: true });
    Harness.equal(outcome.status, 19, "the removal failure is preserved");
    Harness.equal(outcome.helper, "installed helper", "the helper is restored");
    Harness.equal(outcome.policy, "installed policy", "the action remains in force");
};

cases["a policy uninstall removes the complete pair"] = function () {
    let outcome = policyUninstall({});
    Harness.equal(outcome.status, 0, "the removal commits");
    Harness.equal(outcome.helper, null, "the privileged helper is absent");
    Harness.equal(outcome.policy, null, "the matching action is absent");
};

cases["an unrestorable uninstall completes a safe removal"] = function () {
    let outcome = policyUninstall({ failRemovalAndRestore: true });
    Harness.ok(outcome.status !== 0, "the failed restoration is reported");
    Harness.equal(outcome.helper, null, "no orphan privileged helper is exposed");
    Harness.equal(outcome.policy, null, "the action is withdrawn with it");
    Harness.ok(outcome.stderr.indexOf("safely removed") >= 0,
               "the deliberately completed state is named: " + outcome.stderr);
};

cases["a helper removal signal cannot expose half an uninstall"] = function () {
    let outcome = policyUninstall({ signalHelperRemoval: true });
    Harness.equal(outcome.status, 0,
                  "the signal inside the protected removal is deferred");
    Harness.equal(outcome.helper, null, "the helper stays removed");
    Harness.equal(outcome.policy, null, "and the action is removed with it");
};

cases["policy uninstall waits for an in-flight installation"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-policy-lock-XXXXXX");
    try {
        let bin = directory + "/bin";
        let helperSource = directory + "/helper.source";
        let policySource = directory + "/policy.source";
        let helper = directory + "/live/helper";
        let policy = directory + "/live/action.policy";
        let started = directory + "/helper-published";
        let runner = directory + "/run-race";
        let tool = Harness.testsDir() + "/../tools/install-policy.sh";
        GLib.mkdir_with_parents(bin, 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(helper), 0o755);
        GLib.file_set_contents(helperSource, "new helper\n");
        GLib.file_set_contents(policySource, "new policy\n");
        writeExecutable(bin + "/mv",
            "#!/bin/sh\n" +
            "case \"$*\" in\n" +
            "  *'.powertoys-helper.new.'*)\n" +
            "    /bin/mv \"$@\" || exit $?\n" +
            "    touch \"" + started + "\"\n" +
            "    sleep 0.2\n" +
            "    exit 0;;\n" +
            "esac\n" +
            "exec /bin/mv \"$@\"\n");
        writeExecutable(runner,
            "#!/bin/sh\n" +
            "PATH=\"" + bin + ":$PATH\" sh \"" + tool + "\" install " +
                "\"" + helperSource + "\" \"" + helper + "\" " +
                "\"" + policySource + "\" \"" + policy + "\" \"" + directory + "\" &\n" +
            "installer=$!\n" +
            "while [ ! -f \"" + started + "\" ]; do sleep 0.01; done\n" +
            "sh \"" + tool + "\" uninstall \"" + helperSource + "\" " +
                "\"" + helper + "\" \"" + policySource + "\" " +
                "\"" + policy + "\" \"" + directory + "\" &\n" +
            "uninstaller=$!\n" +
            "wait \"$installer\"\n" +
            "wait \"$uninstaller\"\n");

        let outcome = Harness.settle(done => Privileged._spawn(
            [runner], (status, stderr) => done({ status: status, stderr: stderr })),
            "concurrent policy transitions");
        Harness.equal(outcome.status, 0, "both transitions complete: " + outcome.stderr);
        Harness.equal(GLib.file_test(helper, GLib.FileTest.EXISTS), false,
                      "the later uninstall removes the committed helper");
        Harness.equal(GLib.file_test(policy, GLib.FileTest.EXISTS), false,
                      "and cannot race into an orphan action");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["a failed first policy install publishes neither file"] = function () {
    let outcome = policyInstall({ failPolicyPublish: true });
    Harness.equal(outcome.status, 17, "the publication failure is preserved");
    Harness.equal(outcome.helper, null, "the uncommitted helper is removed");
    Harness.equal(outcome.policy, null, "no partial action is visible");
};

cases["a policy transaction publishes the complete staged pair"] = function () {
    let outcome = policyInstall({ existing: true });
    Harness.equal(outcome.status, 0, "both publications committed");
    Harness.equal(outcome.helper, "new helper", "the staged helper is live");
    Harness.equal(outcome.policy, "new policy", "the staged action is live");
    Harness.equal(outcome.helperExecutable, true, "the helper has its executable mode");
};

cases["a policy publish signal cannot expose half a transaction"] = function () {
    let outcome = policyInstall({ existing: true, signalHelperPublish: true });
    Harness.equal(outcome.status, 0,
                  "the signal inside the protected publication is deferred");
    Harness.equal(outcome.helper, "new helper", "the helper publication is recorded");
    Harness.equal(outcome.policy, "new policy", "and the matching action is committed");
};

cases["the staged Make target publishes the runtime policy pair"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-policy-stage-XXXXXX");
    try {
        let outcome = Harness.settle(done => Privileged._spawn(
            ["make", "-s", "install-policy", "DESTDIR=" + directory],
            (status, stderr) => done({ status: status, stderr: stderr })),
        "the staged policy Make target");
        Harness.equal(outcome.status, 0, "the delegated Make target completes: " + outcome.stderr);
        let helper = directory + "/usr/local/lib/cinnamon-powertoys/powertoys-helper";
        let action = directory +
            "/usr/share/polkit-1/actions/io.github.geraldo-netto.cinnamon-powertoys.policy";
        Harness.equal(Harness.readFile(helper),
                      Harness.readFile(Harness.xletDir() + "/powertoys-helper"),
                      "the runtime helper path receives the shipped helper");
        Harness.equal(Harness.readFile(action),
                      Harness.readFile(Harness.testsDir() +
                          "/../polkit/io.github.geraldo-netto.cinnamon-powertoys.policy"),
                      "and the action is the shipped action");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

/* The recipe builds the action, checks it and only then publishes it. Each of
 * the first two failing has to stop the third, with the installed pair as it
 * was: a builder that fails and a checker that rejects what was built. */
function stagedPolicyFailure(builderSource) {
    let directory = GLib.dir_make_tmp("powertoys-policy-refusal-XXXXXX");
    try {
        let root = directory + "/root";
        let helper = root + "/usr/local/lib/cinnamon-powertoys/powertoys-helper";
        let action = root +
            "/usr/share/polkit-1/actions/io.github.geraldo-netto.cinnamon-powertoys.policy";
        GLib.mkdir_with_parents(GLib.path_get_dirname(helper), 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(action), 0o755);
        GLib.file_set_contents(helper, "previous helper\n");
        GLib.file_set_contents(action, "previous action\n");
        let builder = directory + "/builder.py";
        GLib.file_set_contents(builder, builderSource);
        let outcome = Harness.settle(done => Privileged._spawn(
            ["make", "-s", "-C", Harness.testsDir() + "/..", "install-policy",
             "DESTDIR=" + root, "POLICY_BUILDER=" + builder],
            (status, stderr) => done({ status: status, stderr: stderr })),
        "the refused staged policy Make target");
        outcome.helper = Harness.readFile(helper);
        outcome.action = Harness.readFile(action);
        return outcome;
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["a failed policy build publishes nothing"] = function () {
    let outcome = stagedPolicyFailure("import sys\nsys.exit(3)\n");
    Harness.ok(outcome.status !== 0, "the builder's failure fails the target");
    Harness.equal(outcome.helper, "previous helper\n", "the previous helper is intact");
    Harness.equal(outcome.action, "previous action\n", "and so is the previous action");
};

cases["a built action the checker rejects is not published"] = function () {
    let outcome = stagedPolicyFailure(
        "import sys\n" +
        "text = open(sys.argv[1]).read()\n" +
        "open(sys.argv[3], 'w').write(text.replace(" +
        "'<allow_active>auth_admin_keep</allow_active>', " +
        "'<allow_active>yes</allow_active>'))\n");
    Harness.ok(outcome.status !== 0, "the rejection fails the target");
    Harness.ok(outcome.stderr.indexOf("allow_active") >= 0,
               "the checker's reason is shown: " + outcome.stderr);
    Harness.equal(outcome.helper, "previous helper\n", "the previous helper is intact");
    Harness.equal(outcome.action, "previous action\n", "and so is the previous action");
};

cases["staged system transitions lock new package roots as directories"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-new-package-roots-XXXXXX");
    try {
        for (let target of ["install-policy", "uninstall-policy",
                            "install-rapl", "uninstall-rapl"]) {
            let root = directory + "/" + target;
            Harness.equal(GLib.file_test(root, GLib.FileTest.EXISTS), false,
                          target + " starts with no package root");
            let outcome = Harness.settle(done => Privileged._spawn(
                ["make", "-s", target, "DESTDIR=" + root],
                (status, stderr) => done({ status: status, stderr: stderr })),
            "the " + target + " target over a new package root");
            Harness.equal(outcome.status, 0,
                          target + " completes without occupying DESTDIR: " + outcome.stderr);
            Harness.equal(GLib.file_test(root, GLib.FileTest.IS_DIR), true,
                          target + " retains DESTDIR as a directory");
        }
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["policy build embeds completed catalogue translations"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-policy-i18n-XXXXXX");
    try {
        let po = directory + "/po";
        let output = directory + "/localized.policy";
        let root = Harness.testsDir() + "/..";
        GLib.mkdir_with_parents(po, 0o755);
        GLib.file_set_contents(po + "/it.po",
            'msgid ""\n' +
            'msgstr ""\n' +
            '"Project-Id-Version: Power Toys 1.0.0\\n"\n' +
            '"Language: it\\n"\n' +
            '"MIME-Version: 1.0\\n"\n' +
            '"Content-Type: text/plain; charset=UTF-8\\n"\n' +
            '"Content-Transfer-Encoding: 8bit\\n"\n' +
            '\n' +
            'msgid "Apply a power setting"\n' +
            'msgstr "Applica un’impostazione energetica"\n' +
            '\n' +
            'msgid "Authentication is required to change the CPU governor, energy performance preference, turbo boost, platform profile or battery charge limit."\n' +
            'msgstr "È richiesta l’autenticazione per modificare le impostazioni energetiche."\n');

        let outcome = Harness.settle(done => Privileged._spawn(
            ["python3", root + "/tools/build-policy.py",
             root + "/polkit/io.github.geraldo-netto.cinnamon-powertoys.policy",
             po, output],
            (status, stderr) => done({ status: status, stderr: stderr })),
        "the localized policy build");
        Harness.equal(outcome.status, 0, "the catalogue compiles: " + outcome.stderr);
        let policy = Harness.readFile(output);
        Harness.ok(policy.indexOf(
            '<description xml:lang="it">Applica un’impostazione energetica</description>') >= 0,
            "the localized action description is embedded");
        Harness.ok(policy.indexOf(
            '<message xml:lang="it">È richiesta l’autenticazione per modificare le impostazioni energetiche.</message>') >= 0,
            "the authentication prompt uses the same catalogue");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["RAPL Make targets share one transition implementation"] = function () {
    let source = Harness.readFile(Harness.testsDir() + "/../Makefile");
    Harness.ok(source.indexOf('sh "$(RAPL_TOOL)" install') >= 0,
               "install delegates the whole state change");
    Harness.ok(source.indexOf('sh "$(RAPL_TOOL)" uninstall') >= 0,
               "uninstall delegates to the same owner");
    Harness.equal((source.match(/"\$\(RAPL_LOCK\)"/g) || []).length, 2,
                  "both actions pass the same lock target");
};

function writeExecutable(path, source) {
    GLib.file_set_contents(path, source);
    GLib.chmod(path, 0o700);
}

function transition(action, udevSource, withCounter, signalPublish, environment) {
    let directory = GLib.dir_make_tmp("powertoys-rapl-transition-XXXXXX");
    try {
        let bin = directory + "/bin";
        let rules = directory + "/rules";
        let powercap = directory + "/powercap";
        let source = directory + "/source.rules";
        let destination = rules + "/99-powertoys.rules";
        let log = directory + "/calls";
        GLib.mkdir_with_parents(bin, 0o755);
        GLib.mkdir_with_parents(rules, 0o755);
        GLib.mkdir_with_parents(powercap, 0o755);
        GLib.file_set_contents(source, "GROUP=@GROUP@\n");
        GLib.file_set_contents(destination, "old rule\n");
        GLib.file_set_contents(log, "");
        writeExecutable(bin + "/udevadm", udevSource);
        if (signalPublish) {
            writeExecutable(bin + "/mv",
                "#!/bin/sh\n/bin/mv \"$@\"\nkill -TERM \"$PPID\"\n");
        }
        if (withCounter) {
            let domain = powercap + "/intel-rapl:0";
            GLib.mkdir_with_parents(domain, 0o755);
            GLib.file_set_contents(domain + "/energy_uj", "1\n");
            for (let command of ["chgrp", "chmod"]) {
                writeExecutable(bin + "/" + command,
                    "#!/bin/sh\nprintf '%s %s\\n' '" + command +
                    "' \"$*\" >> \"$POWERTOYS_LOG\"\n");
            }
        }

        let path = bin + ":" + (GLib.getenv("PATH") || "/usr/bin:/bin");
        let tool = Harness.testsDir() + "/../tools/rapl-access.sh";
        let outcome = Harness.settle(done => Privileged._spawn(
            ["env", "PATH=" + path, "DESTDIR=",
             "POWERTOYS_POWERCAP_ROOT=" + powercap, "POWERTOYS_LOG=" + log].concat(
                Object.keys(environment || {}).map(key => key + "=" + environment[key]),
                ["sh", tool, action, source, destination, "adm", directory]),
            (status, stderr) => done({
                status: status,
                stderr: stderr,
                destination: GLib.file_test(destination, GLib.FileTest.EXISTS)
                    ? Harness.readFile(destination) : null,
                calls: Harness.readFile(log),
            })), "the RAPL " + action + " transition");
        return outcome;
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["a failed RAPL install restores the previous rule and live policy"] = function () {
    let udev = "#!/bin/sh\n" +
        "printf '%s\\n' \"udevadm $*\" >> \"$POWERTOYS_LOG\"\n" +
        "case \"$*\" in\n" +
        "  *trigger*)\n" +
        "    state=\"$POWERTOYS_LOG.triggered\"\n" +
        "    if [ ! -f \"$state\" ]; then touch \"$state\"; exit 9; fi;;\n" +
        "esac\n";
    let outcome = transition("install", udev, false);
    Harness.ok(outcome.status !== 0, "the failed live trigger fails the install");
    Harness.equal(outcome.destination.trim(), "old rule", "the previous rule is restored");
    Harness.equal((outcome.calls.match(/udevadm control --reload/g) || []).length, 2,
                  "udev is reloaded for publish and rollback");
    Harness.equal((outcome.calls.match(/udevadm trigger/g) || []).length, 2,
                  "the restored policy is replayed");
};

cases["RAPL uninstall waits for install publication and live replay"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-rapl-lock-XXXXXX");
    try {
        let bin = directory + "/bin";
        let rules = directory + "/rules";
        let powercap = directory + "/powercap";
        let source = directory + "/source.rules";
        let destination = rules + "/99-powertoys.rules";
        let log = directory + "/calls";
        let started = directory + "/install-reload-started";
        let runner = directory + "/run-race";
        let tool = Harness.testsDir() + "/../tools/rapl-access.sh";
        GLib.mkdir_with_parents(bin, 0o755);
        GLib.mkdir_with_parents(rules, 0o755);
        GLib.mkdir_with_parents(powercap, 0o755);
        GLib.file_set_contents(source, "GROUP=@GROUP@\n");
        GLib.file_set_contents(log, "");
        writeExecutable(bin + "/udevadm",
            "#!/bin/sh\n" +
            "printf '%s %s\\n' \"$POWERTOYS_ACTION\" \"$*\" >> \"" + log + "\"\n" +
            "if [ \"$POWERTOYS_ACTION $*\" = 'install control --reload' ]; then\n" +
            "  touch \"" + started + "\"\n" +
            "  sleep 0.2\n" +
            "fi\n");
        writeExecutable(runner,
            "#!/bin/sh\n" +
            "PATH=\"" + bin + ":$PATH\" POWERTOYS_ACTION=install " +
                "POWERTOYS_POWERCAP_ROOT=\"" + powercap + "\" DESTDIR= " +
                "sh \"" + tool + "\" install \"" + source + "\" " +
                "\"" + destination + "\" adm \"" + directory + "\" &\n" +
            "installer=$!\n" +
            "while [ ! -f \"" + started + "\" ]; do sleep 0.01; done\n" +
            "PATH=\"" + bin + ":$PATH\" POWERTOYS_ACTION=uninstall " +
                "POWERTOYS_POWERCAP_ROOT=\"" + powercap + "\" DESTDIR= " +
                "sh \"" + tool + "\" uninstall \"" + source + "\" " +
                "\"" + destination + "\" adm \"" + directory + "\" &\n" +
            "uninstaller=$!\n" +
            "wait \"$installer\"\n" +
            "wait \"$uninstaller\"\n");

        let outcome = Harness.settle(done => Privileged._spawn(
            [runner], (status, stderr) => done({ status: status, stderr: stderr })),
            "concurrent RAPL transitions");
        Harness.equal(outcome.status, 0, "both transitions complete: " + outcome.stderr);
        Harness.equal(Harness.readFile(log).trim(),
                      "install control --reload\n" +
                      "install trigger --settle --subsystem-match=powercap\n" +
                      "uninstall control --reload\n" +
                      "uninstall trigger --settle --subsystem-match=powercap",
                      "uninstall begins only after install finishes its live replay");
        Harness.equal(GLib.file_test(destination, GLib.FileTest.EXISTS), false,
                      "the later uninstall removes the committed rule");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["a RAPL publish cannot be interrupted before it is recorded"] = function () {
    let udev = "#!/bin/sh\n" +
        "printf '%s\\n' \"udevadm $*\" >> \"$POWERTOYS_LOG\"\n";
    let outcome = transition("install", udev, false, true);
    Harness.equal(outcome.status, 0,
                  "the signal in the protected publish transition is ignored");
    Harness.equal(outcome.destination.trim(), "GROUP=adm",
                  "the completed rule, not a partial transaction, remains published");
    Harness.equal((outcome.calls.match(/udevadm control --reload/g) || []).length, 1,
                  "the live policy is reloaded after publication");
};

cases["a failed RAPL uninstall still revokes live access"] = function () {
    let udev = "#!/bin/sh\n" +
        "printf '%s\\n' \"udevadm $*\" >> \"$POWERTOYS_LOG\"\n" +
        "case \"$*\" in *control*) exit 8;; esac\n";
    let outcome = transition("uninstall", udev, true);
    Harness.ok(outcome.status !== 0, "the reload failure is surfaced");
    Harness.equal(outcome.destination, null, "the persistent grant remains removed");
    let reload = outcome.calls.indexOf("udevadm control --reload");
    let owner = outcome.calls.indexOf("chgrp root ");
    let mode = outcome.calls.indexOf("chmod 0400 ");
    let trigger = outcome.calls.indexOf("udevadm trigger --settle --subsystem-match=powercap");
    Harness.ok(reload >= 0 && owner > reload && mode > owner && trigger > mode,
               "live counters are revoked and remaining policy replayed despite reload failure");
};

cases["RAPL install describes live sensor discovery"] = function () {
    let makefile = Harness.readFile(Harness.testsDir() + "/../Makefile");
    let readme = Harness.readFile(Harness.testsDir() + "/../README.md");
    Harness.ok(makefile.indexOf("open the applet menu to discover the counters now") >= 0,
               "the command names the immediate discovery path");
    Harness.ok(/periodic\s+topology\s+check\s+finds\s+them\s+within\s+one\s+minute/.test(readme),
               "the documentation names the background path");
    Harness.ok(makefile.indexOf("looks for these counters once") < 0 &&
               readme.indexOf("looks for\nthem once") < 0,
               "the obsolete startup-only instruction is gone");
};

function stagedRapl(group) {
    let directory = GLib.dir_make_tmp("powertoys-rapl-stage-XXXXXX");
    try {
        return Harness.settle(done => Privileged._spawn(
            ["make", "-s", "install-rapl", "DESTDIR=" + directory,
             "RAPL_GROUP=" + group],
            (status, stderr) => {
                let rule = null;
                if (status === 0)
                    rule = Harness.readFile(directory +
                        "/etc/udev/rules.d/99-cinnamon-powertoys-rapl.rules");
                done({ status: status, stderr: stderr, rule: rule });
            }),
            "staged RAPL rule");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["a staged RAPL rule accepts a target-only group"] = function () {
    let outcome = stagedRapl("powertoys-target-only-pt225");
    Harness.equal(outcome.status, 0, "the build host needs no matching account");
    Harness.ok(outcome.rule.indexOf(
        "/usr/bin/chgrp -- powertoys-target-only-pt225") >= 0,
        "the validated target group follows an option terminator");
};

cases["a staged RAPL rule rejects unsafe group syntax"] = function () {
    let outcome = stagedRapl("bad/group");
    Harness.ok(outcome.status !== 0, "a value that would corrupt the rule is rejected");
};

cases["a staged RAPL rule rejects an option-shaped group"] = function () {
    let outcome = stagedRapl("-R");
    Harness.ok(outcome.status !== 0, "a group cannot become a chgrp option");
};

/* The gate that would have caught PT-412, held to the sources it is worth
 * anything over. applet.js is the file no case can evaluate, so a check it is
 * not run against is a check that does not cover the one place it is needed. */
cases["check resolves every name in the runtime sources"] = function () {
    let source = Harness.readFile(Harness.testsDir() + "/../Makefile");
    Harness.ok(source.indexOf(
        "cjs tools/scope-check.js $(JS_SOURCES) $(JS_TOOL_SOURCES)") >= 0,
        "the scope check runs over the runtime sources and the tooling");
    Harness.ok(source.indexOf("JS_SOURCES := $(XLET_DIR)/applet.js") >= 0,
               "and applet.js is the first thing in that list");
    Harness.ok(source.indexOf("cjs tools/parse-check.js $(JS_SOURCES)") >= 0,
               "the parse check reads the same list rather than its own glob");
    Harness.ok(source.indexOf("cjs tools/strings-check.js $(POT) $(JS_SOURCES)") >= 0,
               "and so does the strings check, over the template it ships");
};

/*
 * Every target is declared phony, and nothing is declared that is not a
 * target.
 *
 * Both lists are in the same file and both are written by hand, which is the
 * arrangement that drifts. A target left out of .PHONY stops running the day
 * a file of its name appears in the tree - `make check` beside a directory
 * called check is make deciding there is nothing to do - and a name in .PHONY
 * that is no longer a target is the trace of a rename that only happened on
 * one of the two lines.
 */
cases["the phony list and the targets are the same set"] = function () {
    let makefile = Harness.readFile(Harness.testsDir() + "/../Makefile");
    let declared = /^\.PHONY:((?:[^\n\\]*\\\n)*[^\n]*)/m.exec(makefile);
    Harness.ok(declared !== null, "the Makefile declares its phony targets");
    let phony = declared[1].replace(/\\\n/g, " ").split(/\s+/)
        .filter(name => name !== "").sort();

    /* A target is a name at the start of a line with a colon after it, and
     * not a variable assignment - `POLICY_DIR := ...` has a colon too. */
    let targets = {};
    let pattern = /^([a-z][a-z0-9-]*):(?!=)/gm;
    let match;
    while ((match = pattern.exec(makefile)) !== null)
        targets[match[1]] = true;
    let names = Object.keys(targets).sort();

    Harness.ok(names.length > 5, "there are " + names.length + " targets");
    Harness.deepEqual(names.filter(name => phony.indexOf(name) < 0), [],
                      "a target that is not phony stops working the day a file takes its name");
    Harness.deepEqual(phony.filter(name => names.indexOf(name) < 0), [],
                      "and a phony name that is no longer a target is half a rename");
};

/* An output directory the caller names is theirs: earlier releases and
 * anything else kept there survive a failed run, a path with a space in it is
 * one path, and the directories either side of it are not touched. Each case
 * works in a copy carrying only what its target reads. */
function makeTree(directory, entries) {
    let copy = directory + "/tree";
    GLib.mkdir_with_parents(copy, 0o755);
    let copied = Harness.settle(done => Privileged._spawn(
        ["sh", "-c", 'from=$1; to=$2; shift 2; cd "$from" && cp -R "$@" "$to"',
         "tree-copy", Harness.testsDir() + "/..", copy].concat(entries),
        (status, stderr) => done({ status: status, stderr: stderr })), "the tree copy");
    Harness.equal(copied.status, 0, "the tree was copied: " + copied.stderr);
    return copy;
}

function makeIn(tree, args) {
    return Harness.settle(done => Privileged._spawn(
        ["make", "-s", "-C", tree].concat(args),
        (status, stderr, stdout) => done({ status: status, stderr: stderr,
                                           stdout: stdout || "" })),
    "make " + args.join(" "));
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

function withScratch(prefix, body) {
    let directory = GLib.dir_make_tmp(prefix + "-XXXXXX");
    try {
        return body(directory);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

const PACKAGE_INPUTS = ["Makefile", "files", "polkit", "tools", "info.json",
                        "README.md", "screenshot.png", "LICENSE", "docs"];

function sentinels(directory, names) {
    for (let name of names) {
        GLib.mkdir_with_parents(directory + "/" + name, 0o755);
        GLib.file_set_contents(directory + "/" + name + "/keep", name + "\n");
    }
}

cases["a failed release build keeps what its output directory held"] = function () {
    withScratch("powertoys-dist-failure", directory => {
        let tree = makeTree(directory, PACKAGE_INPUTS);
        GLib.unlink(tree + "/screenshot.png");
        sentinels(directory, ["out", "put", "out put"]);
        let release = directory + "/out put/" + "cinnamon-powertoys@geraldo-netto-0.0.1.zip";
        GLib.file_set_contents(release, "an earlier release\n");
        let outcome = makeIn(tree, ["dist", "DIST_DIR=" + directory + "/out put"]);
        Harness.ok(outcome.status !== 0, "a missing wrapper asset fails the build");
        for (let name of ["out", "put", "out put"])
            Harness.equal(exists(directory + "/" + name + "/keep"), true,
                          name + "/keep survived the failed build");
        Harness.equal(Harness.readFile(release), "an earlier release\n",
                      "the earlier release is intact");
    });
};

cases["a release build publishes only its own archive and checksum"] = function () {
    withScratch("powertoys-dist-success", directory => {
        let tree = makeTree(directory, PACKAGE_INPUTS);
        sentinels(directory, ["out", "put", "out put"]);
        let release = directory + "/out put/" + "cinnamon-powertoys@geraldo-netto-0.0.1.zip";
        GLib.file_set_contents(release, "an earlier release\n");
        let outcome = makeIn(tree, ["dist", "DIST_DIR=" + directory + "/out put"]);
        Harness.equal(outcome.status, 0, "the build completes: " + outcome.stderr);
        for (let name of ["out", "put", "out put"])
            Harness.equal(exists(directory + "/" + name + "/keep"), true,
                          name + "/keep survived the build");
        Harness.equal(Harness.readFile(release), "an earlier release\n",
                      "an earlier release beside the new one is kept");
        let version = JSON.parse(Harness.readFile(tree + "/files/" +
            "cinnamon-powertoys@geraldo-netto/metadata.json")).version;
        let archive = directory + "/out put/cinnamon-powertoys@geraldo-netto-" +
            version + ".zip";
        Harness.equal(exists(archive), true, "the archive is in the named directory");
        Harness.equal(exists(archive + ".sha256"), true, "and so is its checksum");
        let listing = Harness.settle(done => Privileged._spawn(
            ["ls", "-A", directory + "/out put"],
            (status, stderr, stdout) => done(stdout || "")), "the output listing");
        Harness.deepEqual(listing.trim().split("\n").sort(),
                          ["cinnamon-powertoys@geraldo-netto-0.0.1.zip",
                           "cinnamon-powertoys@geraldo-netto-" + version + ".zip",
                           "cinnamon-powertoys@geraldo-netto-" + version + ".zip.sha256",
                           "keep"].sort(),
                          "and nothing temporary was left beside them");
    });
};

/* The coverage target over a stand-in run, so the case measures the recipe
 * and does not run the whole suite inside itself. */
function coverageIn(directory, runSource) {
    let tree = makeTree(directory, ["Makefile", "files", "tools"]);
    GLib.mkdir_with_parents(tree + "/tests", 0o755);
    GLib.file_set_contents(tree + "/tests/run.js", runSource);
    return makeIn(tree, ["coverage", "COVERAGE_DIR=" + directory + "/measure results"]);
}

cases["a failed coverage run keeps what its output directory held"] = function () {
    withScratch("powertoys-coverage-failure", directory => {
        sentinels(directory, ["measure", "results", "measure results"]);
        GLib.mkdir_with_parents(directory + "/measure results/modules", 0o755);
        GLib.file_set_contents(directory + "/measure results/modules/stale.js", "stale\n");
        let outcome = coverageIn(directory,
            "print('the stand-in suite failed');\nimports.system.exit(1);\n");
        Harness.ok(outcome.status !== 0, "the failed run fails the target");
        Harness.ok(outcome.stdout.indexOf("the stand-in suite failed") >= 0,
                   "its log is shown: " + outcome.stdout + outcome.stderr);
        for (let name of ["measure", "results", "measure results"])
            Harness.equal(exists(directory + "/" + name + "/keep"), true,
                          name + "/keep survived the failed run");
        Harness.equal(exists(directory + "/measure results/run.log"), true,
                      "the log is written inside the one named directory");
        Harness.equal(exists(directory + "/measure results/modules/stale.js"), false,
                      "an earlier run's measured copies are this target's to clear");
    });
};

/* A directory standing where a file is to be published is not a destination:
 * `mv` would move the staged file inside it and report success. */
function directoryDestination(tool, args, occupied) {
    return withScratch("powertoys-directory-destination", directory => {
        GLib.mkdir_with_parents(directory + "/source", 0o755);
        GLib.file_set_contents(directory + "/source/helper", "new helper\n");
        GLib.file_set_contents(directory + "/source/action.policy", "new policy\n");
        GLib.file_set_contents(directory + "/source/rule", "GROUP=@GROUP@\n");
        let live = directory + "/live";
        GLib.mkdir_with_parents(live, 0o755);
        GLib.file_set_contents(live + "/helper", "old helper\n");
        GLib.file_set_contents(live + "/action.policy", "old policy\n");
        GLib.file_set_contents(live + "/rule", "old rule\n");
        GLib.unlink(live + "/" + occupied);
        GLib.mkdir_with_parents(live + "/" + occupied, 0o755);
        GLib.file_set_contents(live + "/" + occupied + "/kept", "kept\n");
        let outcome = Harness.settle(done => Privileged._spawn(
            ["env", "DESTDIR=" + directory + "/stage", "sh",
             Harness.testsDir() + "/../tools/" + tool].concat(
                args.map(arg => arg.replace(/^@/, directory + "/"))),
            (status, stderr) => done({ status: status, stderr: stderr })),
        tool + " over a directory");
        let listing = Harness.settle(done => Privileged._spawn(
            ["sh", "-c", 'cd "$1" && find . | sort', "listing", live],
            (status, stderr, stdout) => done(stdout || "")), "the live listing");
        outcome.listing = listing.trim().split("\n");
        let files = {};
        for (let entry of outcome.listing) {
            let name = entry.slice(2);
            if (GLib.file_test(live + "/" + name, GLib.FileTest.IS_REGULAR))
                files[name] = Harness.readFile(live + "/" + name);
        }
        outcome.read = name => files[name];
        return outcome;
    });
}

cases["a directory at either policy destination fails before publication"] = function () {
    for (let occupied of ["helper", "action.policy"]) {
        let outcome = directoryDestination("install-policy.sh",
            ["install", "@source/helper", "@live/helper",
             "@source/action.policy", "@live/action.policy", "@lock"], occupied);
        Harness.ok(outcome.status !== 0, "a directory at " + occupied + " is refused");
        Harness.ok(outcome.stderr.indexOf("not a file") >= 0,
                   "and the refusal says why: " + outcome.stderr);
        Harness.equal(outcome.read(occupied + "/kept"), "kept\n",
                      "the directory's contents are untouched");
        let other = occupied === "helper" ? "action.policy" : "helper";
        Harness.equal(outcome.read(other), "old " + (other === "helper" ? "helper" : "policy") +
                      "\n", "the other member of the pair is the previous one");
        Harness.deepEqual(outcome.listing,
                          [".", "./action.policy", "./helper", "./" + occupied + "/kept",
                           "./rule"].sort(),
                          "nothing was staged into or left beside the destinations");
    }
};

cases["a directory at the RAPL rule destination fails before publication"] = function () {
    let outcome = directoryDestination("rapl-access.sh",
        ["install", "@source/rule", "@live/rule", "adm", "@lock"], "rule");
    Harness.ok(outcome.status !== 0, "a directory at the rule is refused");
    Harness.ok(outcome.stderr.indexOf("not a file") >= 0,
               "and the refusal says why: " + outcome.stderr);
    Harness.equal(outcome.read("rule/kept"), "kept\n", "the directory's contents are untouched");
    Harness.deepEqual(outcome.listing,
                      [".", "./action.policy", "./helper", "./rule", "./rule/kept"],
                      "nothing was staged into or left beside the destination");
};

cases["a transition lock that cannot be opened is reported in its own words"] = function () {
    withScratch("powertoys-transition-lock-open", directory => {
        let closed = directory + "/closed";
        GLib.mkdir_with_parents(closed, 0o555);
        if (Harness.settle(done => Privileged._spawn(
                ["sh", "-c", ': > "$1/probe"', "probe", closed],
                status => done(status)), "the write probe") === 0)
            Harness.skip("this user can write into a read-only directory");
        let outcome = Harness.settle(done => Privileged._spawn(
            ["sh", "-c", 'set -eu; . "$1"; acquire_transition_lock "$2" RAPL; echo held',
             "transition-lock", Harness.testsDir() + "/../tools/transition-lock.sh",
             closed + "/lock"],
            (status, stderr, stdout) => done({ status: status, stderr: stderr,
                                               stdout: stdout || "" })),
        "the unopenable transition lock");
        Harness.ok(outcome.status !== 0, "the lock is not taken");
        Harness.ok(outcome.stderr.indexOf("cannot open RAPL transition lock") >= 0,
                   "and the reason is the tool's own: " + outcome.stderr);
        GLib.chmod(closed, 0o755);
    });
};

/* The live group check needs getent, and without it a rule naming a group
 * that does not exist was published anyway. A PATH carrying every command the
 * tool uses except getent stands in for a machine without it. */
function withoutGetent(directory) {
    let bin = directory + "/bin-no-getent";
    GLib.mkdir_with_parents(bin, 0o755);
    for (let command of ["sh", "dirname", "flock", "install", "mktemp", "sed", "chmod",
                         "chgrp", "mv", "cp", "rm", "cat", "sleep", "touch", "printf"]) {
        let found = GLib.find_program_in_path(command);
        if (found !== null)
            GLib.file_set_contents(bin + "/" + command,
                                   "#!/bin/sh\nexec " + found + " \"$@\"\n");
        GLib.chmod(bin + "/" + command, 0o755);
    }
    writeExecutable(bin + "/udevadm",
        "#!/bin/sh\nprintf 'udevadm %s\\n' \"$*\" >> \"$POWERTOYS_LOG\"\n");
    return bin;
}

function raplWithoutGetent(destdir) {
    return withScratch("powertoys-rapl-no-getent", directory => {
        let bin = withoutGetent(directory);
        let rules = directory + "/rules";
        GLib.mkdir_with_parents(rules, 0o755);
        GLib.file_set_contents(directory + "/source.rules", "GROUP=@GROUP@\n");
        GLib.file_set_contents(rules + "/99.rules", "old rule\n");
        GLib.file_set_contents(directory + "/calls", "");
        return Harness.settle(done => Privileged._spawn(
            ["/usr/bin/env", "PATH=" + bin, "DESTDIR=" + (destdir ? directory + "/stage" : ""),
             "POWERTOYS_POWERCAP_ROOT=" + directory + "/powercap",
             "POWERTOYS_LOG=" + directory + "/calls",
             "sh", Harness.testsDir() + "/../tools/rapl-access.sh", "install",
             directory + "/source.rules", rules + "/99.rules", "adm", directory + "/lock"],
            (status, stderr) => done({
                status: status,
                stderr: stderr,
                rule: Harness.readFile(rules + "/99.rules"),
                calls: Harness.readFile(directory + "/calls"),
            })), "the RAPL install without getent");
    });
}

cases["a live RAPL install without getent fails before publishing"] = function () {
    let outcome = raplWithoutGetent(false);
    Harness.ok(outcome.status !== 0, "an unverifiable group fails the install");
    Harness.ok(outcome.stderr.indexOf("getent") >= 0,
               "and says what is missing: " + outcome.stderr);
    Harness.equal(outcome.rule, "old rule\n", "the previous rule is still published");
    Harness.equal(outcome.calls, "", "and udev was not touched");
};

cases["a staged RAPL install needs no getent"] = function () {
    let outcome = raplWithoutGetent(true);
    Harness.equal(outcome.status, 0,
                  "the target machine's accounts are not this one's: " + outcome.stderr);
    Harness.equal(outcome.rule, "GROUP=adm\n", "the staged rule is published");
};

/* udevadm trigger queues its events and returns before they are processed.
 * This stand-in does the same: a plain trigger finishes its events in the
 * background a moment later, `trigger --settle` and `settle` wait for them.
 * A transition holds its lock until the permissions it promised are live. */
const DELAYED_UDEV = "#!/bin/sh\n" +
    "log=\"$POWERTOYS_LOG\"\n" +
    "pending=\"$log.pending\"\n" +
    "printf '%s\\n' \"udevadm $*\" >> \"$log\"\n" +
    "case \"$*\" in\n" +
    "  *trigger*)\n" +
    "    if [ -n \"$POWERTOYS_FAIL_TRIGGER\" ] && [ ! -f \"$log.failed\" ]; then\n" +
    "      touch \"$log.failed\"; exit 9\n" +
    "    fi\n" +
    "    touch \"$pending\"\n" +
    /* Processed by udevd, not by this process: nothing it holds open - the
     * caller's lock, its output - is held by the events. */
    "    ( sleep 0.3; printf 'events settled\\n' >> \"$log\"; rm -f \"$pending\" ) " +
    "</dev/null >/dev/null 2>&1 8>&- 9>&- &\n" +
    "    case \"$*\" in *--settle*) wait;; esac;;\n" +
    "  settle*)\n" +
    "    while [ -f \"$pending\" ]; do sleep 0.05; done;;\n" +
    "esac\n";

function settledAfterLastTrigger(calls) {
    let lines = calls.trim().split("\n");
    let trigger = -1;
    lines.forEach((line, index) => {
        if (line.indexOf("udevadm trigger") === 0)
            trigger = index;
    });
    return trigger >= 0 && lines.slice(trigger + 1).indexOf("events settled") >= 0;
}

cases["a RAPL install returns once its live permissions have settled"] = function () {
    let outcome = transition("install", DELAYED_UDEV, false);
    Harness.equal(outcome.status, 0, "the install completes: " + outcome.stderr);
    Harness.ok(settledAfterLastTrigger(outcome.calls),
               "the replayed events were processed before it returned: " + outcome.calls);
};

cases["a RAPL rollback returns once the restored permissions have settled"] = function () {
    let outcome = transition("install", DELAYED_UDEV, false, false,
                             { POWERTOYS_FAIL_TRIGGER: "yes" });
    Harness.ok(outcome.status !== 0, "the failed replay fails the install");
    Harness.equal(outcome.destination, "old rule\n", "the previous rule is restored");
    Harness.ok(settledAfterLastTrigger(outcome.calls),
               "and its replay was processed before it returned: " + outcome.calls);
};

cases["a RAPL removal returns once the revoked permissions have settled"] = function () {
    let outcome = transition("uninstall", DELAYED_UDEV, true);
    Harness.equal(outcome.status, 0, "the removal completes: " + outcome.stderr);
    Harness.ok(settledAfterLastTrigger(outcome.calls),
               "the replayed events were processed before it returned: " + outcome.calls);
};

cases["a competing RAPL removal waits for the install's events to settle"] = function () {
    withScratch("powertoys-rapl-settle-race", directory => {
        let bin = directory + "/bin";
        let rules = directory + "/rules";
        let log = directory + "/calls";
        let tool = Harness.testsDir() + "/../tools/rapl-access.sh";
        GLib.mkdir_with_parents(bin, 0o755);
        GLib.mkdir_with_parents(rules, 0o755);
        GLib.file_set_contents(directory + "/source.rules", "GROUP=@GROUP@\n");
        GLib.file_set_contents(log, "");
        writeExecutable(bin + "/udevadm", DELAYED_UDEV.replace(
            "printf '%s\\n' \"udevadm $*\"", "printf '%s\\n' \"$POWERTOYS_ACTION $*\""));
        let common = "PATH=\"" + bin + ":$PATH\" POWERTOYS_LOG=\"" + log + "\" " +
            "POWERTOYS_POWERCAP_ROOT=\"" + directory + "/powercap\" DESTDIR= ";
        let args = " \"" + directory + "/source.rules\" \"" + rules + "/99.rules\" adm \"" +
            directory + "\"";
        writeExecutable(directory + "/run-race",
            "#!/bin/sh\n" +
            common + "POWERTOYS_ACTION=install sh \"" + tool + "\" install" + args + " &\n" +
            "installer=$!\n" +
            "while ! grep -q '^install trigger' \"" + log + "\"; do sleep 0.01; done\n" +
            common + "POWERTOYS_ACTION=uninstall sh \"" + tool + "\" uninstall" + args + " &\n" +
            "uninstaller=$!\n" +
            "wait \"$installer\"\n" +
            "wait \"$uninstaller\"\n");
        let outcome = Harness.settle(done => Privileged._spawn(
            [directory + "/run-race"], (status, stderr) => done({ status: status,
                                                                  stderr: stderr })),
        "concurrent RAPL transitions with delayed events");
        Harness.equal(outcome.status, 0, "both transitions complete: " + outcome.stderr);
        let lines = Harness.readFile(log).trim().split("\n");
        let settled = lines.indexOf("events settled");
        let removal = lines.indexOf("uninstall control --reload");
        Harness.ok(settled >= 0 && removal > settled,
                   "the removal began only after the install's events settled: " +
                   lines.join(" | "));
    });
};
