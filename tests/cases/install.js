/* The user install is prepared beside the live applet and rolled back as one
 * operation. These cases run a private copy with a tiny applet tree and a
 * stand-in translation installer, never the user's Cinnamon directory. */

const GLib = imports.gi.GLib;
const ByteArray = imports.byteArray;
const Harness = imports.harness;

const Privileged = Harness.requireXlet("./lib/privileged.js");

const UUID = "cinnamon-powertoys@geraldo-netto";

function read(path) {
    let bytes;
    try {
        let result = GLib.file_get_contents(path);
        bytes = result[1];
    } catch (error) {
        return null;
    }
    return ByteArray.toString(bytes).trim();
}

function scratch(options, body) {
    let directory = GLib.dir_make_tmp("powertoys-install-XXXXXX");
    let source = directory + "/source";
    let applet = source + "/files/" + UUID;
    let tools = source + "/tools";
    let stage = directory + "/stage";
    let parent = stage + "/share/cinnamon/applets";
    let target = parent + "/" + UUID;
    GLib.mkdir_with_parents(applet, 0o755);
    GLib.mkdir_with_parents(tools, 0o755);
    let checkout = directory + "/checkout";
    GLib.mkdir_with_parents(options.firstInstall || options.symlinked ? parent : target, 0o755);
    try {
        GLib.file_set_contents(source + "/install.sh",
                               Harness.readFile(Harness.testsDir() + "/../install.sh"));
        GLib.chmod(source + "/install.sh", 0o700);
        /* The root-owned pair uninstall.sh can only report on. Pointed at
         * this private tree so no case depends on what is installed on the
         * machine running it; the files exist only where a case says so. */
        options.privilegedHelper = directory + "/privileged-helper";
        options.privilegedPolicy = directory + "/privileged.policy";
        if (options.privilegedPairInstalled) {
            GLib.file_set_contents(options.privilegedHelper, "helper\n");
            GLib.file_set_contents(options.privilegedPolicy, "policy\n");
        }
        GLib.file_set_contents(tools + "/uninstall.sh",
                               Harness.readFile(Harness.testsDir() + "/../tools/uninstall.sh")
                                   .replace(/^PRIVILEGED_HELPER=.*$/m,
                                            "PRIVILEGED_HELPER=\"" + options.privilegedHelper + "\"")
                                   .replace(/^PRIVILEGED_POLICY=.*$/m,
                                            "PRIVILEGED_POLICY=\"" + options.privilegedPolicy + "\""));
        GLib.file_set_contents(tools + "/deployment-lock.sh",
                               Harness.readFile(Harness.testsDir() +
                                                "/../tools/deployment-lock.sh"));
        GLib.file_set_contents(tools + "/cinnamon-xlets.sh",
                               Harness.readFile(Harness.testsDir() +
                                                "/../tools/cinnamon-xlets.sh"));

        for (let name of ["applet.js", "metadata.json", "settings-schema.json",
                          "powertoys-helper"])
            GLib.file_set_contents(applet + "/" + name, "new " + name + "\n");
        GLib.chmod(applet + "/powertoys-helper", 0o600);
        /* A working tree carries whatever modes its checkout and its owner's
         * umask gave it, which is exactly what an install must not hand on.
         * See the mode case below. */
        GLib.chmod(applet + "/applet.js", 0o666);
        GLib.chmod(applet + "/metadata.json", 0o600);
        if (!options.incomplete) {
            GLib.mkdir_with_parents(applet + "/lib", 0o700);
            GLib.mkdir_with_parents(applet + "/ui", 0o755);
        }

        /* A development install: the live applet is a link to a checkout. */
        if (options.symlinked) {
            GLib.mkdir_with_parents(checkout, 0o755);
            GLib.spawn_sync(null, ["ln", "-s", checkout, target], null,
                            GLib.SpawnFlags.SEARCH_PATH, null);
            options.checkout = checkout;
        }
        if (!options.firstInstall) {
            GLib.file_set_contents(target + "/marker", "old\n");
            GLib.file_set_contents(target + "/stylesheet.css", "old css\n");
        }
        GLib.file_set_contents(applet + "/stylesheet.css", "new css\n");
        let translationScript = "#!/bin/sh\n";
        if (options.translationMutation) {
            let locale = stage + "/share/locale/fr/LC_MESSAGES";
            GLib.mkdir_with_parents(locale, 0o755);
            GLib.file_set_contents(locale + "/" + UUID + ".mo", "old translation\n");
            translationScript += "mkdir -p \"$2/fr/LC_MESSAGES\"\n" +
                "printf '%s\\n' 'new translation' > \"$2/fr/LC_MESSAGES/" + UUID + ".mo\"\n";
            options.translationState = locale + "/" + UUID + ".mo";
        }
        if (options.uninstallTranslationFailure) {
            let locale = stage + "/share/locale/fr/LC_MESSAGES";
            GLib.mkdir_with_parents(locale, 0o755);
            GLib.file_set_contents(locale + "/" + UUID + ".mo", "old translation\n");
            translationScript += "if [ \"$1\" = uninstall ]; then\n" +
                "  rm -f \"$2/fr/LC_MESSAGES/" + UUID + ".mo\"\n" +
                "  exit 7\n" +
                "fi\n";
            options.uninstallTranslationState = locale + "/" + UUID + ".mo";
        }
        translationScript += "exit " + (options.translationStatus || 0) + "\n";
        GLib.file_set_contents(tools + "/install-translations.sh", translationScript);
        GLib.chmod(tools + "/install-translations.sh", 0o700);

        let path = GLib.getenv("PATH") || "/usr/bin:/bin";
        if (options.rmdirStatus || options.signalPublish || options.failedReload ||
                options.mismatchedReload || options.evalRefused || options.symlinked ||
                options.runningQueryFailure || options.interruptAt ||
                options.uninstallRuntime || options.uninstallQueryFailure ||
                options.uninstallThemeFailure) {
            let bin = directory + "/bin";
            GLib.mkdir_with_parents(bin, 0o755);
            if (options.rmdirStatus) {
                GLib.file_set_contents(bin + "/rmdir",
                                       "#!/bin/sh\nexit " + options.rmdirStatus + "\n");
                GLib.chmod(bin + "/rmdir", 0o700);
            }
            if (options.signalPublish) {
                GLib.file_set_contents(bin + "/mv",
                    "#!/bin/sh\n/bin/mv \"$@\"\nkill -TERM \"$PPID\"\n");
                GLib.chmod(bin + "/mv", 0o700);
            }
            if (options.failedReload || options.mismatchedReload) {
                let state = directory + "/reload-count";
                let themeState = directory + "/theme-count";
                GLib.file_set_contents(state, "0\n");
                GLib.file_set_contents(themeState, "0\n");
                GLib.file_set_contents(bin + "/gdbus",
                    "#!/bin/sh\n" +
                    "case \"$*\" in\n" +
                    "  *GetRunningXletUUIDs*)\n" +
                    "    echo \"(['" + UUID + "'],)\";;\n" +
                    "  *ReloadXlet*)\n" +
                    "    count=$(cat '" + state + "')\n" +
                    "    echo $((count + 1)) > '" + state + "';;\n" +
                    "  *_changeTheme*)\n" +
                    "    themes=$(cat '" + themeState + "')\n" +
                    "    echo $((themes + 1)) > '" + themeState + "'\n" +
                    "    echo \"(true, '')\";;\n" +
                    "  *Eval*)\n" +
                    "    count=$(cat '" + state + "')\n" +
                    "    if [ \"$count\" = 1 ]; then\n" +
                    (options.failedReload
                        ? "      echo \"(true, 'null')\"\n"
                        : "      echo \"(true, '\\\"/opt/other/" + UUID + "\\\"')\"\n") +
                    "    else echo \"(true, '\\\"" + target + "\\\"')\"; fi;;\n" +
                    "esac\n");
                GLib.chmod(bin + "/gdbus", 0o700);
                options.themeState = themeState;
            }
            /* A session that refuses org.Cinnamon.Eval, answering with a
             * complete (false, '') reply. Everything Eval-free still works:
             * membership, and the XletAddedComplete report a watcher sees
             * after each reload - `loadReports[n]` for the n-th reload, true
             * unless a case says otherwise, `reportDelay` seconds after it. */
            if (options.evalRefused) {
                let state = directory + "/reload-count";
                let reports = options.loadReports || [];
                GLib.file_set_contents(state, "0\n");
                GLib.file_set_contents(bin + "/gdbus",
                    "#!/bin/sh\n" +
                    "case \"$*\" in\n" +
                    "  monitor*)\n" +
                    (options.watchUnavailable ? "    exit 1;;\n" :
                        "    echo 'Monitoring signals on object /org/Cinnamon owned by org.Cinnamon'\n" +
                        "    echo 'The name org.Cinnamon is owned by :1.7'\n" +
                        "    seen=$(cat '" + state + "')\n" +
                        "    while :; do\n" +
                        "      count=$(cat '" + state + "')\n" +
                        "      if [ \"$count\" != \"$seen\" ]; then\n" +
                        "        seen=$count\n" +
                        "        case \"$count\" in\n" +
                        reports.map((report, index) =>
                            "          " + (index + 1) + ") result=" + report + ";;\n").join("") +
                        "          *) result=true;;\n" +
                        "        esac\n" +
                        "        sleep " + (options.reportDelay || 0) + "\n" +
                        "        echo \"/org/Cinnamon: org.Cinnamon.XletAddedComplete ($result, '" +
                            UUID + "')\"\n" +
                        "        touch '" + state + ".reported'\n" +
                        "      fi\n" +
                        "      sleep 0.02\n" +
                        "    done;;\n") +
                    "  *GetRunningXletUUIDs*)\n" +
                    (options.absentUntilReported
                        ? "    count=$(cat '" + state + "')\n" +
                          "    if [ \"$count\" = 0 ] || [ -f '" + state + ".reported' ]; then\n" +
                          "      echo \"(['" + UUID + "'],)\"; else echo '(@as [],)'; fi;;\n"
                        : "") +
                    (options.absentUntilReported ? "" : options.reloadLosesApplet
                        ? "    count=$(cat '" + state + "')\n" +
                          "    if [ \"$count\" = 0 ]; then echo \"(['" + UUID + "'],)\";\n" +
                          "    else echo '(@as [],)'; fi;;\n"
                        : "    echo \"(['" + UUID + "'],)\";;\n") +
                    "  *ReloadXlet*)\n" +
                    "    count=$(cat '" + state + "')\n" +
                    "    echo $((count + 1)) > '" + state + "';;\n" +
                    "  *Eval*)\n" +
                    "    echo \"" + (options.evalException ? "(false, '{}')" : "(false, '')") +
                    "\";;\n" +
                    "esac\n");
                GLib.chmod(bin + "/gdbus", 0o700);
                options.reloadState = state;
            }
            /* Cinnamon reports the directory it found the applet in, which
             * is the link itself while the target is one. `failedReloads`
             * reloads in a row leave no instance behind. */
            if (options.symlinked) {
                let reloads = directory + "/reloads";
                GLib.file_set_contents(reloads, "0\n");
                GLib.file_set_contents(bin + "/gdbus",
                    "#!/bin/sh\n" +
                    "case \"$*\" in\n" +
                    "  *GetRunningXletUUIDs*)\n" +
                    "    echo \"(['" + UUID + "'],)\";;\n" +
                    "  *ReloadXlet*)\n" +
                    "    echo $(($(cat '" + reloads + "') + 1)) > '" + reloads + "';;\n" +
                    "  *_changeTheme*)\n" +
                    "    echo \"(true, '')\";;\n" +
                    "  *Eval*)\n" +
                    "    count=$(cat '" + reloads + "')\n" +
                    "    if [ \"$count\" -ge 1 ] && [ \"$count\" -le " +
                        (options.failedReloads || 0) + " ]; then\n" +
                    "      echo \"(true, 'null')\"\n" +
                    "    else echo \"(true, '\\\"" + target + "\\\"')\"; fi;;\n" +
                    "esac\n");
                GLib.chmod(bin + "/gdbus", 0o700);
                options.reloads = reloads;
            }
            /* A live session that loads whatever is at the target when asked
             * to reload, recording which generation that was, and an
             * interruption delivered to the installer right after the first
             * theme reload or applet reload it asks for. */
            if (options.interruptAt) {
                let reloads = directory + "/reloads";
                let themes = directory + "/themes";
                let loaded = directory + "/loaded";
                GLib.file_set_contents(reloads, "0\n");
                GLib.file_set_contents(themes, "0\n");
                GLib.file_set_contents(loaded, "old\n");
                let interrupt = what =>
                    (options.interruptAt === what
                        ? "    [ \"$count\" = 1 ] && kill -TERM \"$PPID\"\n" : "");
                GLib.file_set_contents(bin + "/gdbus",
                    "#!/bin/sh\n" +
                    "case \"$*\" in\n" +
                    "  *GetRunningXletUUIDs*)\n" +
                    "    echo \"(['" + UUID + "'],)\";;\n" +
                    "  *ReloadXlet*)\n" +
                    "    count=$(($(cat '" + reloads + "') + 1)); echo $count > '" + reloads + "'\n" +
                    "    if [ -f '" + target + "/marker' ]; then echo old > '" + loaded + "';\n" +
                    "    else echo new > '" + loaded + "'; fi\n" +
                    interrupt("reload") +
                    "    :;;\n" +
                    "  *_changeTheme*)\n" +
                    "    count=$(($(cat '" + themes + "') + 1)); echo $count > '" + themes + "'\n" +
                    "    echo \"(true, '')\"\n" +
                    interrupt("theme") +
                    "    :;;\n" +
                    "  *Eval*)\n" +
                    "    echo \"(true, '\\\"" + target + "\\\"')\";;\n" +
                    "esac\n");
                GLib.chmod(bin + "/gdbus", 0o700);
                options.reloads = reloads;
                options.themes = themes;
                options.loaded = loaded;
            }
            if (options.runningQueryFailure) {
                GLib.file_set_contents(bin + "/gdbus", "#!/bin/sh\nexit 23\n");
                GLib.chmod(bin + "/gdbus", 0o700);
            }
            if (options.uninstallRuntime) {
                let disabled = directory + "/disabled";
                let settings = directory + "/enabled-applets";
                let themeState = directory + "/uninstall-theme-count";
                let activePath = options.uninstallActivePath || target;
                GLib.file_set_contents(themeState, "0\n");
                GLib.file_set_contents(bin + "/gsettings",
                    "#!/bin/sh\n" +
                    "if [ \"$1\" = get ]; then\n" +
                    "  echo \"" + (options.enabledApplets ||
                        "['panel1:left:0:" + UUID + ":7', 'panel1:right:0:menu@cinnamon.org:8']") +
                    "\"\n" +
                    "else printf '%s' \"$4\" > '" + settings + "'; touch '" + disabled + "'; fi\n");
                GLib.chmod(bin + "/gsettings", 0o700);
                GLib.file_set_contents(bin + "/gdbus",
                    "#!/bin/sh\n" +
                    "case \"$*\" in\n" +
                    "  *_changeTheme*)\n" +
                    "    themes=$(cat '" + themeState + "')\n" +
                    "    echo $((themes + 1)) > '" + themeState + "'\n" +
                    (options.uninstallThemeFailure
                        ? "    echo \"(false, 'debugging disabled')\";;\n"
                        : "    echo \"(true, '')\";;\n") +
                    (options.uninstallEvalRefused
                        ? "  *Eval*) echo \"(false, '')\";;\n"
                        : "  *Eval*) echo \"(true, '\\\"" + activePath + "\\\"')\";;\n") +
                    "  *GetRunningXletUUIDs*)\n" +
                    (options.uninstallNotRunning ?
                        "    echo '(@as [],)' ;;\n" :
                        "    if [ -f '" + disabled + "' ]; then echo '(@as [],)';\n" +
                        "    else echo \"(['" + (options.runningUuid || UUID) +
                        "'],)\"; fi;;\n") +
                    "esac\n");
                GLib.chmod(bin + "/gdbus", 0o700);
                options.enabledState = settings;
                options.uninstallThemeState = themeState;
            }
            if (options.uninstallQueryFailure) {
                GLib.file_set_contents(bin + "/gdbus", "#!/bin/sh\nexit 23\n");
                GLib.chmod(bin + "/gdbus", 0o700);
            }
            path = bin + ":" + path;
        }

        return body({ directory: directory, source: source, stage: stage,
                      parent: parent, target: target, path: path });
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

function install(tree, live) {
    let environment = ["env", "PATH=" + tree.path];
    if (live)
        environment.push("PREFIX=" + tree.stage + "/share");
    else
        environment.push("DESTDIR=" + tree.stage, "PREFIX=/share");
    environment.push(tree.source + "/install.sh");
    return Harness.settle(done => Privileged._spawn(
        environment, (status, stderr, stdout) => done({
            status: status, stderr: stderr, stdout: stdout || "" })),
    live ? "the live install" : "the staged install");
}

function temporaryEntries(tree) {
    let entries = [];
    let directory = imports.gi.Gio.File.new_for_path(tree.parent);
    let enumerator = directory.enumerate_children("standard::name",
        imports.gi.Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        let name = info.get_name();
        if (name.indexOf("." + UUID + ".") === 0 &&
                name !== "." + UUID + ".deployment.lock")
            entries.push(name);
    }
    enumerator.close(null);
    return entries;
}

function uninstall(tree, live) {
    let environment = ["env", "PATH=" + tree.path];
    if (live)
        environment.push("PREFIX=" + tree.stage + "/share");
    else
        environment.push("DESTDIR=" + tree.stage, "PREFIX=/share");
    environment.push("sh", tree.source + "/tools/uninstall.sh");
    return Harness.settle(done => Privileged._spawn(
        environment, (status, stderr, stdout) => done({
            status: status, stderr: stderr, stdout: stdout || "" })),
    live ? "the live uninstall" : "the staged uninstall");
}

var cases = {};

cases["deployment transactions exclude only the same target"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-lock-XXXXXX");
    try {
        let tool = Harness.testsDir() + "/../tools/deployment-lock.sh";
        let target = directory + "/share/cinnamon/applets/" + UUID;
        let ready = directory + "/ready";
        let script = [
            "set -eu",
            "UUID=" + UUID,
            ". \"$1\"",
            "target=$2",
            "ready=$3",
            "( acquire_deployment_lock \"$target\"; : > \"$ready\"; sleep 1 ) &",
            "holder=$!",
            "attempts=0",
            "while [ ! -f \"$ready\" ] && [ \"$attempts\" -lt 100 ]; do",
            "  attempts=$((attempts + 1)); sleep 0.01",
            "done",
            "[ -f \"$ready\" ]",
            "if ( acquire_deployment_lock \"$target\" ); then exit 7; fi",
            "( acquire_deployment_lock \"$target.other\" )",
            "wait \"$holder\"",
        ].join("\n");
        let outcome = Harness.settle(done => Privileged._spawn(
            ["sh", "-c", script, "lock-test", tool, target, ready],
            (status, stderr) => done({ status: status, stderr: stderr })),
        "deployment lock contention");
        Harness.equal(outcome.status, 0,
                      "the same target was refused while an independent target proceeded");
        Harness.ok(outcome.stderr.indexOf("another deployment operation owns") >= 0,
                   "contention fails with an actionable diagnostic: " + outcome.stderr);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["every applet asset publisher acquires the deployment lock"] = function () {
    let root = Harness.testsDir() + "/..";
    for (let relative of ["install.sh", "tools/uninstall.sh",
                           "tools/install-translations.sh"]) {
        let source = Harness.readFile(root + "/" + relative);
        Harness.ok(source.indexOf("deployment-lock.sh") >= 0,
                   relative + " sources the shared lock");
        Harness.ok(source.indexOf("acquire_deployment_lock") >= 0,
                   relative + " acquires it before mutation");
    }
};

cases["install and uninstall share exact running UUID membership"] = function () {
    let root = Harness.testsDir() + "/..";
    for (let relative of ["install.sh", "tools/uninstall.sh"]) {
        let source = Harness.readFile(root + "/" + relative);
        Harness.ok(source.indexOf("cinnamon-xlets.sh") >= 0,
                   relative + " sources the shared Cinnamon query");
        Harness.ok(source.indexOf('grep -Fq "$UUID"') < 0,
                   relative + " does not search serialized output by substring");
    }
};

cases["running xlet membership compares decoded array elements"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-running-xlets-XXXXXX");
    try {
        let bin = directory + "/bin";
        let gdbus = bin + "/gdbus";
        let tool = Harness.testsDir() + "/../tools/cinnamon-xlets.sh";
        GLib.mkdir_with_parents(bin, 0o755);

        function query(reply) {
            GLib.file_set_contents(
                gdbus, "#!/bin/sh\nprintf '%s\\n' \"" + reply + "\"\n");
            GLib.chmod(gdbus, 0o700);
            return Harness.settle(done => Privileged._spawn(
                ["env", "PATH=" + bin + ":" + (GLib.getenv("PATH") || "/usr/bin:/bin"),
                 "sh", "-c", '. "$1"; cinnamon_xlet_running "$2"',
                 "running-xlet-test", tool, UUID],
                (status, stderr) => done({ status: status, stderr: stderr })),
            "the decoded running-xlet query");
        }

        Harness.equal(query("(['prefix-" + UUID + "-suffix'],)").status, 1,
                      "a UUID that merely contains the target is not a match");
        Harness.equal(query("(['menu@cinnamon.org', '" + UUID + "'],)").status, 0,
                      "the exact array member is a match");
        Harness.equal(query("(@as [],)").status, 1,
                      "the annotated empty GVariant is a valid absent answer");
        Harness.equal(query("(['menu@cinnamon.org', '!" + UUID + "'],)").status, 0,
                      "a force-enabled definition is the same applet");
        Harness.equal(query("(['!prefix-" + UUID + "', '" + UUID + "-fork'],)").status, 1,
                      "a similarly named applet, marked or not, is not");
        Harness.equal(query("not a variant").status, 2,
                      "malformed serialized state is an observation failure");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["live xlet paths require an instantiated applet answer"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-live-xlet-XXXXXX");
    try {
        let bin = directory + "/bin";
        let gdbus = bin + "/gdbus";
        let tool = Harness.testsDir() + "/../tools/cinnamon-xlets.sh";
        GLib.mkdir_with_parents(bin, 0o755);

        function query(reply) {
            GLib.file_set_contents(gdbus,
                                   "#!/bin/sh\nprintf '%s\\n' \"$POWERTOYS_TEST_REPLY\"\n");
            GLib.chmod(gdbus, 0o700);
            return Harness.settle(done => Privileged._spawn(
                ["env", "POWERTOYS_TEST_REPLY=" + reply,
                 "PATH=" + bin + ":" + (GLib.getenv("PATH") || "/usr/bin:/bin"),
                 "sh", "-c", '. "$1"; cinnamon_xlet_live_path "$2"',
                 "live-xlet-test", tool, UUID],
                (status, stderr, stdout) => done({
                    status: status,
                    stderr: stderr,
                    stdout: stdout.trim(),
                })), "the live xlet source query");
        }

        let path = query("(true, '\"/tmp/powertoys/../live-xlet\"')");
        Harness.equal(path.status, 0, "an instantiated applet path is present");
        Harness.equal(path.stdout, "/tmp/live-xlet", "the loaded source path is normalized");
        let absent = query("(true, 'null')");
        Harness.equal(absent.status, 1,
                      "a null applet definition is valid absence: " +
                      absent.stdout + " " + absent.stderr);
        Harness.equal(query("(true, '42')").status, 2,
                      "a non-path Eval result is an observation failure");
        Harness.equal(query("(false, '')").status, 3,
                      "an empty refusal cannot prove a live instance, but is a complete answer");
        Harness.equal(query("(false, '{}')").status, 2,
                      "an exception Cinnamon serialized is an observation failure");
        Harness.equal(query("(false, '\"failed\"')").status, 2,
                      "whatever it serialized");
        Harness.equal(query("nonsense").status, 2,
                      "an unparseable reply remains an observation failure");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["a load report is read for this applet, marked or not"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-load-report-XXXXXX");
    try {
        let tool = Harness.testsDir() + "/../tools/cinnamon-xlets.sh";
        let watch = directory + "/watch";
        function result(lines) {
            GLib.file_set_contents(watch, lines.join("\n") + "\n");
            return Harness.settle(done => Privileged._spawn(
                ["sh", "-c", '. "$1"; cinnamon_xlet_load_result "$2" "$3"',
                 "load-report", tool, watch, UUID],
                status => done(status)), "the load report");
        }
        let header = ["Monitoring signals on object /org/Cinnamon owned by org.Cinnamon",
                      "The name org.Cinnamon is owned by :1.7"];
        let report = (success, uuid) =>
            "/org/Cinnamon: org.Cinnamon.XletAddedComplete (" + success + ", '" + uuid + "')";
        Harness.equal(result(header), 3, "no report yet is its own answer");
        Harness.equal(result(header.concat([report("true", UUID)])), 0, "a completed load");
        Harness.equal(result(header.concat([report("false", "!" + UUID)])), 1,
                      "a failed load of the force-enabled spelling");
        Harness.equal(result(header.concat([report("true", "prefix-" + UUID)])), 3,
                      "another applet's report is not this one's");
        Harness.equal(result(header.concat([report("false", UUID), report("true", UUID)])), 0,
                      "the latest report is the one that counts");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["an incomplete staged applet leaves the live install untouched"] = function () {
    scratch({ incomplete: true }, tree => {
        let outcome = install(tree);
        Harness.ok(outcome.status !== 0, "validation refused the copy");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior applet is still live");
        Harness.deepEqual(temporaryEntries(tree), [], "the private copy was cleaned up");
    });
};

cases["a failure after the swap restores the previous applet"] = function () {
    scratch({ translationStatus: 7 }, tree => {
        let outcome = install(tree);
        Harness.equal(outcome.status, 7, "the later failure is preserved");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
        Harness.equal(read(tree.target + "/applet.js"), null, "the replacement was removed");
        Harness.deepEqual(temporaryEntries(tree), [], "neither staging nor backup was stranded");
    });
};

cases["a failed running-state query leaves an upgrade untouched"] = function () {
    scratch({ runningQueryFailure: true }, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "the unknown prior state aborts the upgrade");
        Harness.equal(read(tree.target + "/marker"), "old", "the existing applet was not moved");
        Harness.equal(read(tree.target + "/applet.js"), null, "the replacement was not published");
        Harness.ok(outcome.stderr.indexOf("could not determine whether") >= 0,
                   "the observation failure is explicit: " + outcome.stderr);
        Harness.deepEqual(temporaryEntries(tree), [], "the unused staging tree was removed");
    });
};

cases["an unreachable Cinnamon session does not block a first install"] = function () {
    scratch({ firstInstall: true, runningQueryFailure: true }, tree => {
        let outcome = install(tree, true);
        Harness.equal(outcome.status, 0,
                      "an absent target needs no live-state observation: " + outcome.stderr);
        Harness.equal(read(tree.target + "/applet.js"), "new applet.js",
                      "the first applet tree was published");
        Harness.deepEqual(temporaryEntries(tree), [],
                          "the completed first install left no transaction tree");
    });
};

cases["a failed backup reservation cannot replace the live applet"] = function () {
    scratch({ rmdirStatus: 9 }, tree => {
        let outcome = install(tree);
        Harness.equal(outcome.status, 9, "the reservation failure is preserved");
        Harness.equal(read(tree.target + "/marker"), "old", "the live tree was never moved");
        Harness.equal(read(tree.target + "/applet.js"), null, "an empty backup was not restored");
        Harness.deepEqual(temporaryEntries(tree), [], "the failed reservation was cleaned up");
    });
};

cases["a complete staged applet replaces the previous tree"] = function () {
    let options = { translationMutation: true };
    scratch(options, tree => {
        let outcome = install(tree);
        Harness.equal(outcome.status, 0, "the install completed");
        Harness.equal(read(tree.target + "/applet.js"), "new applet.js", "the new tree is live");
        Harness.equal(read(tree.target + "/marker"), null, "the old tree was retired");
        Harness.equal(GLib.file_test(tree.target + "/powertoys-helper",
                                    GLib.FileTest.IS_EXECUTABLE), true,
                      "the helper was validated and made executable before the swap");
        Harness.equal(read(options.translationState), "new translation",
                      "the new catalogue is retained after commit");
        Harness.deepEqual(temporaryEntries(tree), [], "the backup was removed after commit");
    });
};

cases["an installed tree carries stated modes rather than the builder's"] = function () {
    /*
     * tools/build-package.py writes every archive entry at 0644, and the
     * helper at 0755, on the stated ground that a mode read off the machine
     * that happened to do the build is not a property of the release. The
     * installer is the other way the same files reach a machine, and it was
     * handing on whatever `cp -R` and the caller's umask produced: on this
     * tree that is 0664 files and 0775 directories, so a DESTDIR payload
     * built for a package and unpacked under /usr/share left every source
     * file of an applet group-writable. The helper was worse than that in
     * both directions - `chmod +x` is masked, so a restrictive umask made it
     * 0700 and a lax one 0775, and neither is 0755.
     */
    scratch({}, tree => {
        Harness.equal(install(tree).status, 0, "the install completed");
        let mode = path => {
            let info = imports.gi.Gio.File.new_for_path(path).query_info(
                "unix::mode", imports.gi.Gio.FileQueryInfoFlags.NONE, null);
            return info.get_attribute_uint32("unix::mode") & 0o7777;
        };
        Harness.equal(mode(tree.target + "/powertoys-helper"), 0o755,
                      "the helper is executable and writable by nobody else");
        Harness.equal(mode(tree.target + "/applet.js"), 0o644,
                      "a source file the working tree left group-writable is not");
        Harness.equal(mode(tree.target + "/metadata.json"), 0o644,
                      "and one it left unreadable is readable");
        Harness.equal(mode(tree.target + "/lib"), 0o755,
                      "a directory is traversable whatever the source's was");
        Harness.equal(mode(tree.target), 0o755, "as is the applet directory itself");
    });
};

cases["a staged payload keeps no deployment state"] = function () {
    /*
     * The deployment lock is how two installers touching one live applet
     * directory exclude each other. A DESTDIR tree is a package payload with
     * no live applet in it and nothing to exclude anything from, so the lock
     * file was the one thing an install put in the staging root that the
     * archive would never contain - shipped to every machine that unpacked
     * the package. It is released and removed once a staged install has
     * committed, which is after every other run has already been excluded.
     */
    scratch({}, tree => {
        Harness.equal(install(tree).status, 0, "the staged install completed");
        Harness.equal(GLib.file_test(tree.parent + "/." + UUID + ".deployment.lock",
                                    GLib.FileTest.EXISTS), false,
                      "no lock file was left in the payload");
    });
};

cases["a first-install publish cannot be interrupted before it is recorded"] = function () {
    scratch({ firstInstall: true, signalPublish: true }, tree => {
        let outcome = install(tree);
        Harness.equal(outcome.status, 0,
                      "the signal in the protected publish transition is ignored");
        Harness.equal(read(tree.target + "/applet.js"), "new applet.js",
                      "the fully completed first install remains visible");
        Harness.deepEqual(temporaryEntries(tree), [], "no transaction tree is stranded");
    });
};

cases["a failed live reload restores and reactivates the previous applet"] = function () {
    let options = { failedReload: true, translationMutation: true };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "a missing replacement instance fails the upgrade");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
        Harness.equal(read(tree.target + "/applet.js"), null, "the broken replacement was removed");
        Harness.ok(outcome.stderr.indexOf("Restored and reloaded") >= 0,
                   "the prior runtime was reactivated: " + outcome.stderr);
        Harness.equal(read(options.translationState), "old translation",
                      "the previous catalogue was restored before reactivation");
        Harness.equal(read(options.themeState), "2",
                      "the theme was loaded once forward and once after CSS rollback");
        Harness.deepEqual(temporaryEntries(tree), [], "the rollback left no private trees");
    });
};

/* Activation is registered for rollback before it starts: an interruption
 * after Cinnamon has loaded the new generation has to put the runtime back
 * with the files, not leave it running files that were rolled back under it. */
cases["an upgrade interrupted after the reload restores the runtime too"] = function () {
    let options = { interruptAt: "reload" };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "the interruption fails the upgrade");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree is on disk");
        Harness.equal(read(options.loaded), "old",
                      "and it is the generation Cinnamon runs: " + outcome.stderr);
        Harness.equal(read(options.reloads), "2", "the previous applet was reloaded");
        Harness.equal(read(options.themes), "2",
                      "and the theme reloaded over the restored stylesheet");
        Harness.ok(outcome.stderr.indexOf("Restored and reloaded") >= 0,
                   "the restoration is reported: " + outcome.stderr);
        Harness.deepEqual(temporaryEntries(tree), [], "the rollback left no private trees");
    });
};

cases["an upgrade interrupted during the theme reload restores the theme"] = function () {
    let options = { interruptAt: "theme" };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "the interruption fails the upgrade");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree is on disk");
        Harness.equal(read(options.themes), "2",
                      "the theme was reloaded again over the restored stylesheet");
        Harness.equal(read(options.loaded), "old", "Cinnamon runs the previous applet");
    });
};

/* The replacement is verified against where it was published, the rollback
 * against where the previous applet lived: with a linked development install
 * those are two different directories. */
cases["a linked applet is upgraded and verified at its new directory"] = function () {
    let options = { symlinked: true };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.equal(outcome.status, 0,
                      "the replacement loaded from its own directory is accepted: " +
                      outcome.stderr);
        Harness.equal(GLib.file_test(tree.target, GLib.FileTest.IS_SYMLINK), false,
                      "the link was replaced by the published directory");
        Harness.equal(read(tree.target + "/applet.js"), "new applet.js", "with the new applet");
        Harness.equal(outcome.stdout.indexOf("could not be checked"), -1,
                      "and its source was verified");
        Harness.equal(read(options.checkout + "/marker"), "old",
                      "the checkout the link pointed at is untouched");
        Harness.equal(read(options.reloads), "1", "one reload was enough");
    });
};

cases["a linked applet's rollback is verified at the checkout"] = function () {
    let options = { symlinked: true, failedReloads: 1 };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "the replacement that did not start fails");
        Harness.equal(GLib.file_test(tree.target, GLib.FileTest.IS_SYMLINK), true,
                      "the link is restored");
        Harness.equal(read(tree.target + "/marker"), "old", "to the checkout");
        Harness.ok(outcome.stderr.indexOf("Restored and reloaded") >= 0,
                   "and the reloaded previous applet is verified there: " + outcome.stderr);
    });
};

cases["a reload from another source restores the previous applet"] = function () {
    let options = { mismatchedReload: true };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "a foreign replacement source fails the upgrade");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
        Harness.equal(read(tree.target + "/applet.js"), null,
                      "the replacement loaded elsewhere was removed");
        Harness.ok(outcome.stderr.indexOf("Restored and reloaded") >= 0,
                   "the restored target is reactivated: " + outcome.stderr);
    });
};

cases["a live uninstall disables the applet before deleting it"] = function () {
    let options = { uninstallRuntime: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0,
                      "the coordinated uninstall completed: " + outcome.stderr);
        Harness.equal(GLib.file_test(tree.target, GLib.FileTest.EXISTS), false,
                      "the source was removed after the runtime disappeared");
        let enabled = read(options.enabledState);
        Harness.equal(enabled.indexOf(UUID), -1, "the stale panel entry was removed");
        Harness.ok(enabled.indexOf("menu@cinnamon.org") >= 0, "other applets were preserved");
        Harness.equal(read(options.uninstallThemeState), "1",
                      "the committed removal reloads the retained stylesheet once");
    });
};

cases["a live uninstall removes a force-enabled panel entry"] = function () {
    /* Cinnamon spells an applet enabled regardless of its version check as
     * `!UUID`, both in enabled-applets and in GetRunningXletUUIDs. */
    let options = {
        uninstallRuntime: true,
        runningUuid: "!" + UUID,
        enabledApplets: "['panel1:left:0:!" + UUID + ":7', " +
            "'panel1:left:1:" + UUID + ":9', " +
            "'panel1:right:0:!prefix-" + UUID + ":8', " +
            "'panel1:right:1:" + UUID + "-fork:10']",
    };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0, "the coordinated uninstall completed: " + outcome.stderr);
        Harness.equal(GLib.file_test(tree.target, GLib.FileTest.EXISTS), false,
                      "the source was removed after the marked instance unloaded");
        let enabled = read(options.enabledState);
        Harness.equal(enabled.indexOf(":!" + UUID + ":"), -1, "the marked entry was removed");
        Harness.equal(enabled.indexOf(":" + UUID + ":"), -1, "and the unmarked one");
        Harness.ok(enabled.indexOf("!prefix-" + UUID) >= 0,
                   "a marked applet with a similar name was kept: " + enabled);
        Harness.ok(enabled.indexOf(UUID + "-fork") >= 0,
                   "and so was an unmarked one: " + enabled);
    });
};

cases["a refused uninstall theme reload reports the restart requirement"] = function () {
    let options = { uninstallRuntime: true, uninstallThemeFailure: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0, "theme access cannot undo a committed removal");
        Harness.equal(GLib.file_test(tree.target, GLib.FileTest.EXISTS), false,
                      "the applet remains removed");
        Harness.equal(read(options.uninstallThemeState), "1",
                      "the guarded theme reload was attempted once");
        Harness.ok(outcome.stderr.indexOf("may remain active until Cinnamon is restarted") >= 0,
                   "the retained stylesheet has an actionable warning: " + outcome.stderr);
    });
};

cases["a prefix cannot disable the same UUID running from another source"] = function () {
    let options = {
        firstInstall: true,
        uninstallRuntime: true,
        uninstallActivePath: "/opt/other/share/cinnamon/applets/" + UUID,
    };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.ok(outcome.status !== 0, "the mismatched active source aborts the uninstall");
        Harness.equal(read(options.enabledState), null,
                      "the foreign applet's panel setting was not changed");
        Harness.ok(outcome.stderr.indexOf("is running from /opt/other/") >= 0,
                   "the mismatch names the protected source: " + outcome.stderr);
    });
};

cases["a stale panel entry is removed when no applet copy is running"] = function () {
    let options = { firstInstall: true, uninstallRuntime: true, uninstallNotRunning: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0, "stale cleanup does not require installed source");
        Harness.equal(read(options.enabledState).indexOf(UUID), -1,
                      "the stale UUID was removed from the panel setting");
    });
};

cases["an uninstall observation failure changes nothing"] = function () {
    let options = { uninstallRuntime: true, uninstallQueryFailure: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.ok(outcome.status !== 0, "an unknown live state aborts the uninstall");
        Harness.equal(read(tree.target + "/marker"), "old", "the source remains installed");
        Harness.equal(read(options.enabledState), null, "the panel setting was never changed");
        Harness.ok(outcome.stderr.indexOf("could not determine whether") >= 0,
                   "the observation failure is explicit: " + outcome.stderr);
    });
};

cases["a failed uninstall restores assets before the panel setting"] = function () {
    let options = { uninstallRuntime: true, uninstallTranslationFailure: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 7,
                      "the translation failure is preserved: " + outcome.stderr);
        Harness.equal(read(tree.target + "/marker"), "old", "the source tree was restored");
        Harness.equal(read(options.uninstallTranslationState), "old translation",
                      "the removed catalogue was restored");
        Harness.ok(read(options.enabledState).indexOf(UUID) >= 0,
                   "the original enabled-applets value was restored after the assets");
        Harness.deepEqual(temporaryEntries(tree), [], "the source backup was not stranded");
    });
};

/* A session can refuse org.Cinnamon.Eval. Reading a live applet's source
 * directory is the only thing that needs it, so a refusal must cost the
 * verification of the source and nothing else. It used to cost the whole
 * upgrade. */
cases["an upgrade completes on a session that refuses Eval"] = function () {
    let options = { evalRefused: true, translationMutation: true };
    scratch(options, tree => {
        let outcome = install(tree, true);
        Harness.equal(outcome.status, 0,
                      "a refused Eval is not a failed reload: " + outcome.stderr);
        Harness.equal(read(tree.target + "/applet.js"), "new applet.js",
                      "the replacement stayed published");
        Harness.equal(read(tree.target + "/marker"), null, "the old tree was retired");
        Harness.equal(read(options.reloadState), "1", "the applet was reloaded once");
        Harness.ok(outcome.stderr.indexOf("restoring the previous applet") < 0,
                   "nothing was rolled back: " + outcome.stderr);
        Harness.equal(read(options.translationState), "new translation",
                      "and the new catalogue was kept");
    });
};

cases["a refused Eval says the source could not be checked"] = function () {
    scratch({ evalRefused: true }, tree => {
        let outcome = install(tree, true);
        Harness.equal(outcome.status, 0, "the upgrade succeeded");
        Harness.ok(outcome.stdout.indexOf("could not be checked") >= 0,
                   "the unverified source is stated rather than silently assumed: " +
                   outcome.stdout);
        Harness.equal(outcome.stdout.indexOf("development-tools"), -1,
                      "without blaming a setting the Eval handler does not read");
        Harness.ok(outcome.stdout.indexOf("Reloaded the running applet") >= 0,
                   "alongside what did happen: " + outcome.stdout);
    });
};

cases["a refused Eval still requires the applet to be loaded"] = function () {
    scratch({ evalRefused: true, reloadLosesApplet: true }, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0,
                   "an applet that is not running after the reload still fails the upgrade");
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
        Harness.equal(read(tree.target + "/applet.js"), null,
                      "the replacement that did not start was removed");
    });
};

cases["a refused Eval waits through an absent applet for its load report"] = function () {
    /* While the reload runs Cinnamon lists no instance; that absence is a
     * valid answer to wait through, not a reason to roll back. */
    scratch({ evalRefused: true, reportDelay: 0.5, absentUntilReported: true }, tree => {
        let outcome = install(tree, true);
        Harness.equal(outcome.status, 0,
                      "a report arriving after the first look still counts: " + outcome.stderr);
        Harness.equal(read(tree.target + "/applet.js"), "new applet.js",
                      "the replacement stayed published");
    });
};

cases["a failed initialization of an enabled applet is not a running one"] = function () {
    /* Cinnamon still lists the enabled definition, with its applet null. */
    scratch({ evalRefused: true, loadReports: ["false", "true"] }, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "the failed load fails the upgrade");
        Harness.ok(outcome.stderr.indexOf("the replacement did not start") >= 0,
                   "and is reported as not started: " + outcome.stderr);
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
        Harness.ok(outcome.stderr.indexOf("Restored and reloaded") >= 0,
                   "and reloaded, which Cinnamon reported as complete: " + outcome.stderr);
        Harness.equal(outcome.stdout.indexOf("Reloaded the running applet"), -1,
                      "nothing claims the replacement is running");
    });
};

cases["a refused Eval with no load report is not observed"] = function () {
    scratch({ evalRefused: true, watchUnavailable: true }, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0, "an unobservable reload fails the upgrade");
        Harness.ok(outcome.stderr.indexOf("could not verify that the replacement started") >= 0,
                   "and says it could not verify, not that it failed: " + outcome.stderr);
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
    });
};

cases["an Eval exception is not a refusal"] = function () {
    scratch({ evalRefused: true, evalException: true }, tree => {
        let outcome = install(tree, true);
        Harness.ok(outcome.status !== 0,
                   "an exception is not downgraded to membership-only confirmation");
        Harness.ok(outcome.stderr.indexOf("could not verify that the replacement started") >= 0,
                   "it stays an observation error: " + outcome.stderr);
        Harness.equal(read(tree.target + "/marker"), "old", "the prior tree was restored");
    });
};

cases["a live uninstall proceeds when Eval is refused"] = function () {
    let options = {
        uninstallRuntime: true,
        uninstallEvalRefused: true,
        uninstallThemeFailure: true,
    };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0,
                      "a refused Eval no longer blocks removing a running applet: " +
                      outcome.stderr);
        Harness.equal(GLib.file_test(tree.target, GLib.FileTest.EXISTS), false,
                      "the applet was removed");
        Harness.equal(read(options.enabledState).indexOf(UUID), -1,
                      "and its panel entry with it");
        Harness.ok(outcome.stderr.indexOf("could not check where the running") >= 0,
                   "the unverified source is stated: " + outcome.stderr);
    });
};

cases["an uninstall names the privileged pair it cannot remove"] = function () {
    let options = { uninstallRuntime: true, privilegedPairInstalled: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0, "the uninstall completed: " + outcome.stderr);
        Harness.ok(outcome.stdout.indexOf(options.privilegedHelper) >= 0,
                   "the root-owned helper that is still installed is named");
        Harness.ok(outcome.stdout.indexOf(options.privilegedPolicy) >= 0,
                   "and so is the polkit action that names it");
        Harness.ok(outcome.stdout.indexOf("sudo make uninstall-policy") >= 0,
                   "with the one command that removes them");
    });
};

cases["an uninstall with no privileged pair installed says nothing about one"] = function () {
    let options = { uninstallRuntime: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, true);
        Harness.equal(outcome.status, 0, "the uninstall completed: " + outcome.stderr);
        Harness.equal(outcome.stdout.indexOf("uninstall-policy"), -1,
                      "nothing is said about a pair that is not there");
    });
};

cases["a staged uninstall says nothing about the running system"] = function () {
    /* A package manager works on a filesystem image; what is installed on the
     * machine building it is none of its business. */
    let options = { privilegedPairInstalled: true };
    scratch(options, tree => {
        let outcome = uninstall(tree, false);
        Harness.equal(outcome.status, 0, "the staged uninstall completed: " + outcome.stderr);
        Harness.equal(outcome.stdout.indexOf("uninstall-policy"), -1,
                      "a staged removal reports nothing about this machine");
    });
};

/* A source tree carrying the real installer, uninstaller and every tool they
 * call - the translation publisher included, which takes the installer's
 * deployment lock over rather than its own - and a minimal applet. */
function realTree(body) {
    let directory = GLib.dir_make_tmp("powertoys-real-tools-XXXXXX");
    try {
        let source = directory + "/source";
        let applet = source + "/files/" + UUID;
        let root = Harness.testsDir() + "/..";
        GLib.mkdir_with_parents(applet + "/lib", 0o755);
        GLib.mkdir_with_parents(applet + "/ui", 0o755);
        GLib.mkdir_with_parents(applet + "/po", 0o755);
        GLib.mkdir_with_parents(source + "/tools", 0o755);
        for (let name of ["applet.js", "metadata.json", "settings-schema.json",
                          "powertoys-helper"])
            GLib.file_set_contents(applet + "/" + name, "new " + name + "\n");
        GLib.file_set_contents(source + "/install.sh", Harness.readFile(root + "/install.sh"));
        GLib.chmod(source + "/install.sh", 0o700);
        for (let name of ["uninstall.sh", "deployment-lock.sh", "cinnamon-xlets.sh",
                          "install-translations.sh"]) {
            GLib.file_set_contents(source + "/tools/" + name,
                                   Harness.readFile(root + "/tools/" + name));
            GLib.chmod(source + "/tools/" + name, 0o700);
        }
        return body({ directory: directory, source: source, stage: directory + "/stage" });
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

function stagedRun(tree, script, prefix, environment) {
    return Harness.settle(done => Privileged._spawn(
        ["env", "DESTDIR=" + tree.stage, "PREFIX=" + prefix].concat(environment || [],
            ["sh", tree.source + "/" + script]),
        (status, stderr, stdout) => done({ status: status, stderr: stderr,
                                           stdout: stdout || "" })),
    "the staged " + script);
}

cases["an equivalent prefix spelling is the same deployment target"] = function () {
    realTree(tree => {
        let target = tree.stage + "/share/cinnamon/applets/" + UUID;
        for (let prefix of ["/share/", "/share//", "/./share"]) {
            let installed = stagedRun(tree, "install.sh", prefix);
            Harness.equal(installed.status, 0,
                          "a staged install with PREFIX=" + prefix + " completes: " +
                          installed.stderr);
            Harness.equal(read(target + "/applet.js"), "new applet.js",
                          "and publishes the applet");
            let removed = stagedRun(tree, "tools/uninstall.sh", prefix);
            Harness.equal(removed.status, 0,
                          "a staged uninstall with PREFIX=" + prefix + " completes: " +
                          removed.stderr);
            Harness.equal(GLib.file_test(target, GLib.FileTest.EXISTS), false,
                          "and removes it");
        }
    });
};

/* The inherited lock is the descriptor, not the name in the environment: it
 * has to be a lock on this target's own lock file, whatever the spelling. */
function inheritedLock(script, target, holderTarget) {
    let tool = Harness.testsDir() + "/../tools/deployment-lock.sh";
    return Harness.settle(done => Privileged._spawn(
        ["sh", "-c", script, "inherited-lock", tool, target, holderTarget || target],
        (status, stderr, stdout) => done({ status: status, stderr: stderr,
                                           stdout: (stdout || "").trim() })),
    "an inherited deployment lock");
}

cases["an inherited lock on the same target is accepted under any spelling"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-inherited-lock-XXXXXX");
    try {
        let target = directory + "/share/cinnamon/applets/" + UUID;
        let outcome = inheritedLock(
            "set -eu; . \"$1\"; acquire_deployment_lock \"$2\"\n" +
            "sh -c '. \"$1\"; acquire_deployment_lock \"$2\" && echo accepted' child \"$1\" \"$3\"",
            target, directory + "/share//cinnamon/./applets/" + UUID);
        Harness.equal(outcome.status, 0, "the child reuses the parent's lock: " + outcome.stderr);
        Harness.equal(outcome.stdout, "accepted", "under an equivalent spelling");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["an inherited lock on another target is refused"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-inherited-lock-XXXXXX");
    try {
        let target = directory + "/share/cinnamon/applets/" + UUID;
        let other = directory + "/other/cinnamon/applets/" + UUID;
        /* Whatever the environment claims, fd 9 is a lock on another file. */
        let outcome = inheritedLock(
            "set -eu; . \"$1\"; acquire_deployment_lock \"$3\"\n" +
            "POWERTOYS_DEPLOYMENT_LOCK_HELD=\"$2\" sh -c " +
            "'. \"$1\"; acquire_deployment_lock \"$2\" && echo accepted' child \"$1\" \"$2\"",
            target, other);
        Harness.ok(outcome.status !== 0, "a lock on another target does not cover this one");
        Harness.equal(outcome.stdout, "", "and nothing was accepted");
        Harness.ok(outcome.stderr.indexOf("deployment lock") >= 0,
                   "the refusal is explained: " + outcome.stderr);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["a claimed lock that another process holds is refused"] = function () {
    let directory = GLib.dir_make_tmp("powertoys-inherited-lock-XXXXXX");
    try {
        let target = directory + "/share/cinnamon/applets/" + UUID;
        let ready = directory + "/ready";
        /* The right file on fd 9, but a separate open of it: the lock is the
         * holder's, and this process only claims it. */
        let outcome = inheritedLock(
            "set -eu; . \"$1\"\n" +
            "( acquire_deployment_lock \"$2\"; : > '" + ready + "'; sleep 1 ) &\n" +
            "while [ ! -f '" + ready + "' ]; do sleep 0.01; done\n" +
            "lock=$(dirname \"$2\")/.$(basename \"$2\").deployment.lock\n" +
            "POWERTOYS_DEPLOYMENT_LOCK_HELD=\"$2\" sh -c " +
            "'. \"$1\"; acquire_deployment_lock \"$2\" && echo accepted' child \"$1\" \"$2\" " +
            "9>>\"$lock\" || status=$?\n" +
            "wait\n" +
            "exit \"${status:-0}\"",
            target);
        Harness.ok(outcome.status !== 0, "the holder's exclusion stands");
        Harness.equal(outcome.stdout, "", "and nothing was accepted");
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
};

cases["a staged lifecycle leaves no deployment state and nothing else changed"] = function () {
    realTree(tree => {
        let parent = tree.stage + "/share/cinnamon/applets";
        let lock = parent + "/." + UUID + ".deployment.lock";
        let neighbour = parent + "/other@example/applet.js";
        let domain = tree.stage + "/share/locale/fr/LC_MESSAGES/other.mo";
        GLib.mkdir_with_parents(GLib.path_get_dirname(neighbour), 0o755);
        GLib.mkdir_with_parents(GLib.path_get_dirname(domain), 0o755);
        GLib.file_set_contents(neighbour, "another applet\n");
        GLib.file_set_contents(domain, "another domain\n");

        let installed = stagedRun(tree, "install.sh", "/share");
        Harness.equal(installed.status, 0, "the staged install completes: " + installed.stderr);
        Harness.equal(GLib.file_test(lock, GLib.FileTest.EXISTS), false,
                      "the install left no lock in the payload");
        let removed = stagedRun(tree, "tools/uninstall.sh", "/share");
        Harness.equal(removed.status, 0, "the staged uninstall completes: " + removed.stderr);
        Harness.equal(GLib.file_test(parent + "/" + UUID, GLib.FileTest.EXISTS), false,
                      "the applet is removed");
        Harness.equal(GLib.file_test(lock, GLib.FileTest.EXISTS), false,
                      "and the uninstall left no lock either");
        Harness.equal(read(neighbour), "another applet", "another applet is untouched");
        Harness.equal(read(domain), "another domain", "and so is another domain's catalogue");
    });
};

cases["a staged uninstall leaves a concurrent holder's lock alone"] = function () {
    realTree(tree => {
        Harness.equal(stagedRun(tree, "install.sh", "/share").status, 0,
                      "the staged install completes");
        let target = tree.stage + "/share/cinnamon/applets/" + UUID;
        let lock = tree.stage + "/share/cinnamon/applets/." + UUID + ".deployment.lock";
        let ready = tree.directory + "/ready";
        let outcome = Harness.settle(done => Privileged._spawn(
            ["sh", "-c",
             "set -eu; . \"$1/tools/deployment-lock.sh\"\n" +
             "( acquire_deployment_lock \"$2\"; : > \"$3\"; sleep 1 ) &\n" +
             "while [ ! -f \"$3\" ]; do sleep 0.01; done\n" +
             "status=0\n" +
             "env -u POWERTOYS_DEPLOYMENT_LOCK_HELD DESTDIR=\"$4\" PREFIX=/share " +
             "sh \"$1/tools/uninstall.sh\" 9>&- || status=$?\n" +
             "[ -e \"$5\" ] && echo lock-present\n" +
             "wait\n" +
             "exit \"$status\"",
             "concurrent-uninstall", tree.source, target, ready, tree.stage, lock],
            (status, stderr, stdout) => done({ status: status, stderr: stderr,
                                               stdout: (stdout || "").trim() })),
        "a staged uninstall against a held lock");
        Harness.ok(outcome.status !== 0, "the uninstall is excluded");
        Harness.ok(outcome.stderr.indexOf("another deployment operation owns") >= 0,
                   "and says why: " + outcome.stderr);
        Harness.equal(outcome.stdout, "lock-present", "the holder's lock file was not removed");
        Harness.equal(read(target + "/applet.js"), "new applet.js", "nor was the applet");
    });
};
