/*
 * External monitor brightness.
 *
 * ddcutil is not installed on the machine these were written on, and driving
 * a real monitor from a test would be rude anyway, so the command runner is
 * a parameter and every case supplies one. What is checked here is everything
 * except the wire: the output parsing against ddcutil's real formats, and
 * that nothing goes near a display until it is asked to.
 *
 * Naming a monitor reads pnp.ids, which is not on every machine, so the cases
 * that check a name run against the fixture instead of against this machine.
 */

const GLib = imports.gi.GLib;

const Fuzz = imports.fuzz;
const Harness = imports.harness;

const CommandQueue = Harness.requireXlet("./lib/command-queue.js");
const DdcParse = Harness.requireXlet("./lib/ddc-parse.js");
const Ddc = Harness.requireXlet("./lib/ddc.js");
const Hardware = Harness.requireXlet("./lib/hardware.js");
const IO = Harness.requireXlet("./lib/io.js");
const Log = Harness.requireXlet("./lib/log.js");

/* Collects what the module logged, and puts the sink back. */
function logging(body) {
    let lines = [];
    Log.setSink(line => lines.push(line));
    try {
        body(lines);
    } finally {
        Log.setSink(null);
    }
}

/* ddcutil --brief detect, with two monitors on one machine. */
const DETECT_TWO = [
    "Display 1",
    "   I2C bus:          /dev/i2c-4",
    "   DRM connector:    card1-DP-1",
    "   Monitor:          DEL:DELL U2415:7MT0184N0LTL",
    "",
    "Display 2",
    "   I2C bus:          /dev/i2c-5",
    "   DRM connector:    card1-HDMI-A-1",
    "   Monitor:          GSM:LG HDR 4K:0x01010101",
    "",
].join("\n");

/* One monitor, and the same machine after the second one is unplugged: the
 * survivor is display 1 now, because ddcutil numbers by position. */
const DETECT_ONE = [
    "Display 1",
    "   I2C bus:          /dev/i2c-4",
    "   DRM connector:    card1-DP-1",
    "   Monitor:          DEL:DELL U2415:7MT0184N0LTL",
    "",
].join("\n");

const DETECT_REPLACEMENT = [
    "Display 1",
    "   I2C bus:          /dev/i2c-4",
    "   DRM connector:    card1-DP-1",
    "   Monitor:          SAM:ViewFinity S8:NEW001",
    "",
].join("\n");

const DETECT_SECOND_ONLY = [
    "Display 1",
    "   I2C bus:          /dev/i2c-5",
    "   DRM connector:    card1-HDMI-A-1",
    "   Monitor:          GSM:LG HDR 4K:0x01010101",
    "",
].join("\n");

/* Two of the same monitor, which report the same everything but the serial. */
const DETECT_TWINS = [
    "Display 1",
    "   I2C bus:          /dev/i2c-4",
    "   DRM connector:    card1-DP-1",
    "   Monitor:          DEL:DELL U2415:7MT0184N0LTL",
    "",
    "Display 2",
    "   I2C bus:          /dev/i2c-5",
    "   DRM connector:    card1-DP-2",
    "   Monitor:          DEL:DELL U2415:7MT0184N0AAA",
    "",
].join("\n");

/* What it says about a display it can see but cannot talk DDC to. */
const DETECT_NONE = [
    "Invalid display",
    "   I2C bus:          /dev/i2c-3",
    "   Monitor:          SAM:SyncMaster:HVCM200034",
    "   DDC communication failed",
    "",
].join("\n");

function detectMany(count) {
    let lines = [];
    for (let i = 1; i <= count; i++) {
        lines.push("Display " + i,
                   "   I2C bus:          /dev/i2c-" + i,
                   "   DRM connector:    card1-DP-" + i,
                   "   Monitor:          AOC:U27B3A" + i + ":SERIAL" + i,
                   "");
    }
    return lines.join("\n");
}

/* A recorder that answers whatever the case set up, in order. */
function runner(script) {
    let calls = [];
    let run = function (argv, onDone) {
        calls.push(argv.join(" "));
        let answer = script(argv);
        onDone(answer[0], answer[1]);
    };
    run.calls = calls;
    return run;
}

function detecting(output, status, brightness) {
    return runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [output, status];
        if (argv.indexOf("getvcp") >= 0)
            return [brightness === undefined ? "VCP 10 C 40 100\n" : brightness, 0];
        return ["", 0];
    });
}

/* Names come from pnp.ids, so the cases that check one need the fixture. */
function named(body) {
    Hardware.forget();
    IO.setRoot(Harness.fixture("machine"));
    try {
        Harness.settle(done => Hardware.loadPnpNamesAsync(done), "the PNP name table");
        return body();
    } finally {
        IO.setRoot("");
        Hardware.forget();
    }
}

function started(output, status, brightness) {
    let run = detecting(output, status, brightness);
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    return { run: run, control: control };
}

var cases = {};

cases["a monitor keeps its local scheduling state private"] = function () {
    let finish = null;
    let monitor = new Ddc.DdcMonitor(
        { number: "1", bus: "/dev/i2c-4", name: "Monitor" },
        (argv, onDone) => { finish = onDone; });
    Harness.equal(monitor.busy, undefined, "the group has the only public busy state");
    monitor.refresh();
    finish("VCP 10 C 40 100\n", 0);
    Harness.equal(monitor.available, true, "private serialization still completes the read");
};

cases["timeout suppression is bounded to one DDC owner"] = function () {
    Harness.equal(
        Ddc._commandFailureKey(["ddcutil", "--display", "7", "setvcp", "10", "35"]),
        Ddc._commandFailureKey(["ddcutil", "--display", "7", "setvcp", "10", "90"]),
        "slider values share one write failure");
    Harness.ok(
        Ddc._commandFailureKey(["ddcutil", "--display", "7", "getvcp", "10"]) !==
        Ddc._commandFailureKey(["ddcutil", "--display", "7", "setvcp", "10", "90"]),
        "reads and writes retain independent recovery");
    Harness.ok(
        Ddc._commandFailureKey(["ddcutil", "--bus", "7", "setvcp", "10", "90"]) !==
        Ddc._commandFailureKey(["ddcutil", "--display", "7", "setvcp", "10", "90"]),
        "a bus and a display number of the same digits are different monitors");

    logging(function () {
        let first = new Ddc.DdcBacklight(null, () => {});
        let second = new Ddc.DdcBacklight(null, () => {});
        Harness.ok(first._commandFailures !== second._commandFailures,
                   "controls do not share module-lifetime failure state");
        Harness.equal(first._commandFailures.report("stale", "stale"), true,
                      "the owner records one failure");
        Harness.equal(first._commandFailures.report("stale", "stale"), false,
                      "and suppresses its continuation");
        first.destroy();
        Harness.equal(first._commandFailures.report("stale", "stale"), true,
                      "teardown forgot every obsolete key");
        second.destroy();
    });
};

cases["the command queue runs one job and lets writes past the rest"] = function () {
    /*
     * The scheduler on its own, with no monitors and no ddcutil. A drag on a
     * slider must not wait behind a whole-machine probe, and the reads a probe
     * schedules must still come out in the order they were asked for.
     */
    let started = [];
    let replies = [];
    let idle = 0;
    let queue = new CommandQueue.CommandQueue((argv, onDone) => {
        started.push(argv[0]);
        replies.push(onDone);
        return { cancel: () => onDone("", -1) };
    }, () => idle++);

    let answered = [];
    queue.run(["probe"], () => answered.push("probe"), "probe");
    queue.run(["read-a"], () => answered.push("read-a"));
    queue.run(["write-a"], () => answered.push("write-a"), "write");
    queue.run(["write-b"], () => answered.push("write-b"), "write");
    queue.run(["read-b"], () => answered.push("read-b"));

    Harness.deepEqual(started, ["probe"], "only the first job reached the runner");
    Harness.equal(queue.busy, true, "and everything accepted is still outstanding");

    while (replies.length > 0)
        replies.shift()("", 0);
    Harness.deepEqual(answered,
                      ["probe", "write-a", "write-b", "read-a", "read-b"],
                      "writes jumped the waiting reads, each class in its own order");
    Harness.equal(queue.busy, false, "nothing is left outstanding");
    Harness.equal(idle, 5, "and the owner heard about every quiet moment");
};

cases["the command queue answers a job handed to it after it was destroyed"] = function () {
    /*
     * A queue that has been stopped still has to answer. Accepting a job it
     * will never dispatch counts it as outstanding for ever, so `busy` never
     * comes back down and a caller counting its own work waits for a callback
     * that is not coming - which is exactly what lib/privileged.js answers
     * with SHUTTING_DOWN rather than leave to the order teardown happens in.
     */
    let started = [];
    let queue = new CommandQueue.CommandQueue((argv, onDone) => {
        started.push(argv[0]);
        return { cancel: () => onDone("", -1) };
    });

    queue.destroy();

    let answered = [];
    queue.run(["late"], (output, status) => answered.push([output, status]));

    Harness.deepEqual(started, [], "nothing reached the transport after destroy");
    Harness.deepEqual(answered, [["", -1]], "the late caller was answered, not left waiting");
    Harness.equal(queue.busy, false, "and a destroyed queue is never busy again");
};

cases["the command queue keeps the cancel handle of the job still running"] = function () {
    /*
     * A runner may answer before it returns - lib/ddc.js settles a subprocess
     * that will not spawn inside the call and returns its handle afterwards -
     * and an owner that starts its next command from that callback has the
     * queue draining inside the first runner. The handle coming back then
     * belongs to a command that is over; keeping it would leave cancelActive()
     * ending finished work while the command holding the transport ran on with
     * nothing able to stop it.
     */
    let cancelled = [];
    let queue = new CommandQueue.CommandQueue((argv, onDone) => {
        if (argv[0] === "first") {
            /* Answered before the caller ever sees this handle. */
            onDone("", -1);
            return { cancel: () => cancelled.push("first") };
        }
        return { cancel: () => { cancelled.push("second"); onDone("", -1); } };
    });

    let answered = [];
    queue.run(["first"], () => {
        queue.run(["second"], (output, status) => answered.push(["second", status]));
    });

    Harness.equal(queue.busy, true, "the second command holds the transport");
    queue.cancelActive();
    Harness.deepEqual(cancelled, ["second"],
                      "cancelActive ended the command that was actually running");
    Harness.deepEqual(answered, [["second", -1]], "which came back as its one answer");
    Harness.equal(queue.busy, false, "and left nothing outstanding");
};

cases["the command queue stops a command it started while being destroyed"] = function () {
    /*
     * Teardown reached from inside the transport: destroy() looks for the
     * active handle before the runner has returned one, so the handle arriving
     * afterwards is the only thing that can still end a command the stopped
     * queue would otherwise leave talking to the world.
     */
    let cancelled = 0;
    let queue = new CommandQueue.CommandQueue((argv, onDone) => {
        queue.destroy();
        return { cancel: () => { cancelled++; onDone("", -1); } };
    });

    let answered = [];
    queue.run(["late"], (output, status) => answered.push(status));

    Harness.equal(cancelled, 1, "the command destroy() could not see was stopped");
    Harness.deepEqual(answered, [-1], "and settled as the failure it became");
    Harness.equal(queue.busy, false, "so teardown leaves nothing outstanding");
};

cases["the command queue finishes teardown when the transport will not stop"] = function () {
    /*
     * A cancellation handle that throws is a transport that could not end its
     * command. Teardown asked it to and has to go on: the waiting callers are
     * still answered, the queue is still stopped, and the refusal is logged
     * rather than escaping into whatever was removing the applet.
     */
    let queue = new CommandQueue.CommandQueue(() => ({
        cancel: () => { throw new Error("no such process"); },
    }));
    let answered = [];
    queue.run(["running"], (output, status) => answered.push(["running", status]));
    queue.run(["waiting"], (output, status) => answered.push(["waiting", status]));

    logging(lines => {
        queue.destroy();
        Harness.equal(lines.length, 1, "the refused cancellation is logged once");
        Harness.ok(lines[0].indexOf("no such process") >= 0, "naming why");
    });

    Harness.deepEqual(answered, [["waiting", -1]],
                      "the waiting caller was answered even though the running one would not stop");
    let late = [];
    queue.run(["late"], (output, status) => late.push(status));
    Harness.deepEqual(late, [-1], "and the queue is stopped, not half torn down");
};

cases["without a runner of its own the control runs commands itself"] = function () {
    /* Every other case hands in a runner. A command that cannot be started
     * at all is the ordinary machine without ddcutil, and it answers at once,
     * so the default runner is held without starting anything. */
    let control = new Ddc.DdcBacklight(null);
    let answers = [];
    control._runCommand(["/nonexistent/powertoys-test-ddcutil"],
                        (output, status) => answers.push([output, status]));
    Harness.deepEqual(answers, [["", -1]], "a missing program is answered as a failure");
    control.destroy();
};

cases["the shared DDC command boundary settles throws and duplicate replies"] = function () {
    let lines = [];
    Log.setSink(line => lines.push(line));
    try {
        let failed = new Ddc.DdcBacklight(null, () => { throw new Error("spawn failed"); });
        let outcome = null;
        failed._commands.run(["ddcutil"], (output, status) => {
            outcome = { output: output, status: status };
        });
        Harness.deepEqual(outcome, { output: "", status: -1 }, "a thrown runner is an answer");
        Harness.equal(failed.busy, false, "its command count is released");

        let reply = null;
        let control = new Ddc.DdcBacklight(null, (argv, onDone) => { reply = onDone; });
        let answers = 0;
        control._commands.run(["ddcutil"], () => answers++);
        Harness.equal(control.busy, true, "the held command is counted");
        reply("", 0);
        reply("", 0);
        Harness.equal(answers, 1, "a duplicate transport callback is ignored");
        Harness.equal(control.busy, false, "and cannot decrement the count twice");
    } finally {
        Log.setSink(null);
    }
    Harness.equal(lines.length, 1, "the runner failure is logged once");
};

cases["destroying the DDC boundary settles work that has not started"] = function () {
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    let answers = [];
    control._commands.run(["ddcutil", "first"], (output, status) => answers.push(["first", status]));
    control._commands.run(["ddcutil", "second"], (output, status) => answers.push(["second", status]));
    control._commands.run(["ddcutil", "third"], () => { throw new Error("owner left"); });
    Harness.equal(run.waiting.length, 1, "only the first command reaches the transport");

    let lines = [];
    Log.setSink(line => lines.push(line));
    try {
        control.destroy();
    } finally {
        Log.setSink(null);
    }
    Harness.deepEqual(answers, [["second", -1]], "queued work is rejected immediately");
    Harness.equal(lines.length, 1, "one broken owner cannot strand the rest of the queue");
    Harness.equal(control.busy, true, "the already-running command still owns the boundary");
    run.answer("", 0);
    Harness.deepEqual(answers, [["second", -1], ["first", 0]],
                      "and active work retains its ordinary reply");
    Harness.equal(control.busy, false, "every accepted command is accounted for");
};

cases["what detect says about each display is picked out of it"] = function () {
    let displays = DdcParse.parseDisplays(DETECT_TWO);
    Harness.equal(displays.length, 2, "two monitors");
    Harness.equal(displays[0].number, "1", "the number --display wants");
    Harness.equal(displays[0].bus, "/dev/i2c-4", "which bus it is on");
    Harness.equal(displays[0].connector, "card1-DP-1", "which socket it is in");
    Harness.equal(displays[0].manufacturer, "DEL", "the EDID maker code");
    Harness.equal(displays[0].model, "DELL U2415", "and the model");
    Harness.equal(displays[1].number, "2", "the second one");
};

cases["a display that cannot talk DDC is not one of ours"] = function () {
    Harness.deepEqual(DdcParse.parseDisplays(DETECT_NONE), [],
                      "an Invalid display block is not a display");
    Harness.deepEqual(DdcParse.parseDisplays(""), [], "nothing at all");
};

cases["a monitor is named after the monitor"] = function () {
    named(function () {
        let displays = DdcParse.nameDisplays(DdcParse.parseDisplays(DETECT_TWO));
        Harness.equal(displays[0].name, "Dell U2415", "make and model");
        Harness.equal(displays[1].name, "LG HDR 4K", "and the other one");
        Harness.equal(displays[0].name.indexOf("7MT0184N0LTL"), -1,
                      "the serial identifies the hardware and helps nobody read a menu");
    });
};

cases["two of the same monitor are told apart by where they are plugged in"] = function () {
    named(function () {
        let displays = DdcParse.nameDisplays(DdcParse.parseDisplays(DETECT_TWINS));
        Harness.equal(displays[0].name, "Dell U2415 (DP-1)", "the socket, not the serial");
        Harness.equal(displays[1].name, "Dell U2415 (DP-2)", "and the other socket");
    });
};

cases["monitor names refresh when asynchronous PNP metadata arrives"] = function () {
    let realLoad = Hardware.loadPnpNamesAsync;
    let realName = Hardware.monitorName;
    let loadDone = null;
    let friendly = false;
    Hardware.loadPnpNamesAsync = onDone => {
        loadDone = onDone;
        return { active: true, cancel: function () {} };
    };
    Hardware.monitorName = () => friendly ? "Dell U2415" : "DEL U2415";
    try {
        let changed = 0;
        let control = new Ddc.DdcBacklight(() => changed++, detecting(DETECT_ONE, 0));
        control.start();
        Harness.equal(control.monitors[0].name, "DEL U2415",
                      "discovery does not wait on the filesystem");

        friendly = true;
        loadDone(true);
        Harness.equal(control.monitors[0].name, "Dell U2415",
                      "the existing row adopts the registered vendor name");
        Harness.equal(changed, 2, "the initial row and its later rename are both presented");
    } finally {
        Hardware.loadPnpNamesAsync = realLoad;
        Hardware.monitorName = realName;
    }
};

cases["brightness is a fraction of whatever the monitor's maximum is"] = function () {
    Harness.equal(DdcParse.parseBrightness("VCP 10 C 40 100\n"), 40, "a maximum of 100");
    Harness.equal(DdcParse.parseBrightness("VCP 10 C 32 64\n"), 50,
                  "a monitor whose scale is not percent");
    Harness.equal(DdcParse.parseBrightness("VCP 10 C 0 100\n"), 0, "off");
    Harness.equal(DdcParse.parseBrightness("VCP 12 C 40 100\n"), null, "a different feature");
    Harness.equal(DdcParse.parseBrightness("VCP 10 ERR\n"), null, "an error");
    Harness.equal(DdcParse.parseBrightness(""), null, "nothing");
    Harness.equal(DdcParse.parseBrightness("VCP 10 C 40 0\n"), null, "a nonsense maximum");
    Harness.deepEqual(DdcParse.parseBrightnessReading("VCP 10 C 32 64\n"),
                      { percentage: 50, maximum: 64 },
                      "the raw range is retained for writes");
};

cases["nothing is spawned until it is asked for"] = function () {
    let run = detecting(DETECT_TWO, 0);
    let control = new Ddc.DdcBacklight(null, run);
    Harness.deepEqual(run.calls, [], "constructing it must not touch the I2C bus");
    Harness.equal(control.available, false, "and it claims nothing yet");
};

cases["a machine with monitors that answer ends up available"] = function () {
    let ready = 0;
    let run = detecting(DETECT_TWO, 0);
    let control = new Ddc.DdcBacklight(() => ready++, run);
    control.start();
    Harness.equal(control.available, true, "available");
    Harness.equal(control.percentage, 40, "and knows where the brightness is");
    Harness.equal(control.monitors.length, 2, "one control per monitor");
    Harness.equal(control.monitors[0].available, true, "each of which answered");
    Harness.equal(ready, 1, "the caller was told, once");
};

cases["each monitor is asked for its own value"] = function () {
    let each = started(DETECT_TWO, 0);
    Harness.deepEqual(each.run.calls,
                      ["ddcutil --brief detect",
                       "ddcutil --brief --bus 4 getvcp 10",
                       "ddcutil --brief --bus 5 getvcp 10"],
                      "the detect, then one read per display");
};

cases["a machine without ddcutil ends up unavailable, quietly"] = function () {
    let ready = 0;
    let run = detecting("", -1);
    let control = new Ddc.DdcBacklight(() => ready++, run);
    control.start();
    Harness.equal(control.available, false, "nothing to control");
    Harness.equal(ready, 1, "the caller was still told");
    Harness.equal(run.calls.length, 1, "and it did not go on to ask for a value");
};

cases["a display that cannot talk DDC is not offered"] = function () {
    let each = started(DETECT_NONE, 0);
    Harness.equal(each.control.available, false, "detect saw it and could not reach it");
    Harness.equal(each.control.monitors.length, 0, "so there is no slider for it");
};

cases["a monitor that stops answering stops being available"] = function () {
    let each = started(DETECT_TWO, 0, "VCP 10 ERR\n");
    Harness.equal(each.control.monitors.length, 2, "both were detected");
    Harness.equal(each.control.monitors[0].available, false, "neither answered getvcp");
    Harness.equal(each.control.available, false, "so the group has nothing to offer");
};

cases["more monitors than there are sliders is said rather than hidden"] = function () {
    logging(function (lines) {
        let each = started(detectMany(Ddc.MAX_DISPLAYS + 2), 0);
        Harness.equal(each.control.limit, Ddc.MAX_DISPLAYS,
                      "the applied cap travels with the backend view state");
        Harness.equal(each.control.monitors.length, Ddc.MAX_DISPLAYS, "the cap holds");
        Harness.equal(each.control.hidden, 2, "and the two over it are counted");
        each.control.redetect();
        Harness.equal(each.control.hidden, 2, "the repeated probe retains the UI notice");
        Harness.deepEqual(lines, [], "a supported display cap is not an error");
    });
};

cases["under the cap nothing is reported as hidden"] = function () {
    let each = started(detectMany(3), 0);
    Harness.equal(each.control.hidden, 0, "three of ten");
};

cases["a monitor plugged in later gets a slider of its own"] = function () {
    let output = DETECT_ONE;
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [output, 0];
        if (argv.indexOf("getvcp") >= 0)
            return ["VCP 10 C 40 100\n", 0];
        return ["", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    Harness.equal(control.monitors.length, 1, "one to begin with");

    output = DETECT_TWO;
    control.redetect();
    Harness.equal(control.monitors.length, 2, "and two once the second is plugged in");
    Harness.equal(control.monitors[1].number, "2", "the new one knows its display number");
};

cases["a monitor that survives a re-detection is the same control"] = function () {
    let each = started(DETECT_TWO, 0);
    let first = each.control.monitors[0];

    each.control.redetect();
    Harness.equal(each.control.monitors[0], first,
                  "recognised by its bus, so its slider and a drag on it survive");
    Harness.equal(each.control.monitors[0].percentage, 40, "and it was re-read, not guessed");
};

cases["a different monitor on the same bus starts with clean state"] = function () {
    let output = DETECT_ONE;
    let brightness = "VCP 10 C 20 50\n";
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [output, 0];
        if (argv.indexOf("getvcp") >= 0)
            return [brightness, 0];
        return ["", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    let previous = control.monitors[0];
    Harness.equal(previous.maximum, 50, "the old monitor's raw scale");
    Harness.equal(previous.available, true, "and its last successful state");

    output = DETECT_REPLACEMENT;
    brightness = "VCP 10 ERR\n";
    control.redetect();
    let replacement = control.monitors[0];

    Harness.ok(replacement !== previous, "different EDID means a different control");
    Harness.equal(previous.destroyed, true, "the old control and queued work are retired");
    Harness.equal(replacement.known, false, "a failed first read inherits no success");
    Harness.equal(replacement.available, false, "no stale slider remains visible");
    Harness.equal(replacement.percentage, null, "no stale brightness remains");
    Harness.equal(replacement.maximum, null, "and writes cannot use the former raw scale");
};

cases["unplugging one renumbers the other rather than renaming it"] = function () {
    let output = DETECT_TWO;
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [output, 0];
        if (argv.indexOf("getvcp") >= 0)
            return ["VCP 10 C 40 100\n", 0];
        return ["", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    let second = control.monitors[1];

    /* The LG is now display 1, because the Dell in front of it is gone. */
    output = DETECT_SECOND_ONLY;
    control.redetect();
    Harness.equal(control.monitors.length, 2, "one partial result is held for confirmation");
    control.redetect();
    Harness.equal(control.monitors.length, 1, "one left");
    Harness.equal(control.monitors[0], second, "and it is the one that was there");
    Harness.equal(control.monitors[0].number, "1",
                  "ddcutil numbers by position, so the number it is asked for moved");
};

/*
 * A machine of monitors that answer as themselves. ddcutil resolves --display
 * against its own current list and --bus against the socket, so the physical
 * monitor a command reaches is worked out the way ddcutil would; a command to
 * nothing fails, and a read answers with that monitor's own value.
 */
function machine(detect, values) {
    let world = { detect: detect, reached: [] };
    world.run = runner(function (argv) {
        let displays = DdcParse.parseDisplays(world.detect);
        if (argv.indexOf("detect") >= 0)
            return [world.detect, 0];
        let found = null;
        let at = argv.indexOf("--display");
        if (at >= 0)
            found = displays.find(display => display.number === argv[at + 1]);
        at = argv.indexOf("--bus");
        if (at >= 0)
            found = displays.find(display => display.bus === "/dev/i2c-" + argv[at + 1]);
        if (!found)
            return ["", 1];
        let name = found.model;
        world.reached.push(name + " " + (argv.indexOf("setvcp") >= 0 ? "write" : "read"));
        return [argv.indexOf("getvcp") >= 0 ? "VCP 10 C " + values[name] + " 100\n" : "", 0];
    });
    return world;
}

cases["a renumbered display is not reached through its old row"] = function () {
    /*
     * Unplugging the Dell makes the LG display 1. The first partial detect
     * is held for confirmation, so both old rows are still on screen - and
     * the Dell's row, still holding number 1, used to read the LG's value and
     * write to the LG. Each row reaches its own monitor or nothing.
     */
    let world = machine(DETECT_TWO, { "DELL U2415": 30, "LG HDR 4K": 70 });
    let control = new Ddc.DdcBacklight(null, world.run);
    control.start();
    let [dell, lg] = control.monitors;
    Harness.deepEqual([dell.percentage, lg.percentage], [30, 70], "each row has its own value");

    world.detect = DETECT_SECOND_ONLY;
    control.redetect();
    Harness.equal(control.monitors.length, 2, "the partial topology is still unconfirmed");
    world.reached = [];

    dell.setPercentage(10);
    dell.refresh();
    Harness.deepEqual(world.reached, [], "the Dell's row reached no other monitor");
    Harness.equal(dell.percentage, 30, "nor took the LG's value");
    lg.setPercentage(90);
    lg.refresh();
    Harness.deepEqual(world.reached, ["LG HDR 4K write", "LG HDR 4K read"],
                      "the LG's own row reached the LG");
    Harness.equal(lg.percentage, 70, "and read the LG's value");

    control.redetect();
    Harness.deepEqual(control.monitors, [lg], "confirmation keeps the LG's row");
    world.reached = [];
    lg.setPercentage(50);
    Harness.deepEqual(world.reached, ["LG HDR 4K write"], "which still reaches the LG");
};

cases["a monitor with no bus to name is still addressed by its number"] = function () {
    let run = held();
    let monitor = new Ddc.DdcMonitor({ number: "2", bus: null, name: "USB display" }, run);
    monitor.refresh();
    Harness.equal(run.answer("VCP 10 C 40 100\n", 0), "ddcutil --brief --display 2 getvcp 10",
                  "the read names the display number");
    monitor.setPercentage(60);
    Harness.equal(run.answer("", 0), "ddcutil --display 2 setvcp 10 60", "and so does the write");
};

cases["an empty topology needs confirmation"] = function () {
    let output = DETECT_ONE;
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [output, 0];
        return ["VCP 10 C 40 100\n", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    Harness.equal(control.monitors.length, 1, "a known monitor");

    output = "";
    control.redetect();
    Harness.equal(control.monitors.length, 1, "one empty success may be a sleeping display");
    control.redetect();
    Harness.equal(control.monitors.length, 0, "the repeated empty topology is accepted");
};

cases["repeated detect failures eventually clear stale monitors"] = function () {
    let status = 0;
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [status === 0 ? DETECT_ONE : "", status];
        return ["VCP 10 C 40 100\n", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    status = -1;

    control.redetect();
    control.redetect();
    Harness.equal(control.monitors.length, 1, "brief command failure keeps the last topology");
    control.redetect();
    Harness.equal(control.monitors.length, 0, "a permanent failure cannot leave stale sliders");
};

cases["a monitor that misses one read keeps its slider"] = function () {
    let brightness = "VCP 10 C 40 100\n";
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [DETECT_TWO, 0];
        if (argv.indexOf("getvcp") >= 0)
            return [brightness, 0];
        return ["", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    Harness.equal(control.monitors[0].available, true, "it answered once");

    brightness = "VCP 10 ERR\n";
    control.refresh();
    Harness.equal(control.monitors[0].available, true,
                  "a monitor asleep or busy is not a monitor that has gone");
    Harness.equal(control.monitors[0].percentage, 40, "and the last value stands");
};

cases["a monitor that has never answered is not offered"] = function () {
    let each = started(DETECT_TWO, 0, "VCP 10 ERR\n");
    Harness.equal(each.control.monitors[0].known, false, "nothing ever came back");
    Harness.equal(each.control.monitors[0].available, false, "so there is nothing to move");
};

cases["a probe, a re-detection and a stop all tell the caller"] = function () {
    /*
     * There were two callbacks here and this case asserted the difference: a
     * probe answered onReady, a re-detection said onChanged. Nothing ever made
     * that distinction - the applet passed one function as both, because
     * syncing the sliders is all it does either way - so what is left is one
     * signal, and what it has to say is that the monitors are not what they
     * were.
     */
    let changed = 0;
    let run = detecting(DETECT_TWO, 0);
    let control = new Ddc.DdcBacklight(() => changed++, run);

    control.start();
    Harness.equal(changed, 1, "the probe answered and there are monitors now");

    control.redetect();
    Harness.equal(changed, 2, "a monitor arriving is news, and this is how the menu hears it");

    control.stop();
    Harness.equal(changed, 3, "and so is every one of them going away");
};

cases["a re-detection before the first one starts it instead"] = function () {
    let each = { run: detecting(DETECT_TWO, 0) };
    let control = new Ddc.DdcBacklight(null, each.run);
    control.redetect();
    Harness.equal(control.monitors.length, 2, "the probe ran");
    Harness.equal(each.run.calls[0], "ddcutil --brief detect", "as the first probe");
};

/* A runner that holds every call until the case lets it answer, so a probe can
 * be looked at half way through: the detect back, its reads still out. */
function held() {
    let waiting = [];
    let run = function (argv, onDone) {
        waiting.push({ argv: argv.join(" "), onDone: onDone });
    };
    run.waiting = waiting;
    run.answer = function (output, status) {
        let next = waiting.shift();
        next.onDone(output === undefined ? "" : output, status === undefined ? 0 : status);
        return next.argv;
    };
    return run;
}

cases["re-detections inside a probe coalesce into one follow-up"] = function () {
    /*
     * The reads a detect starts are part of the probe. Lowering the flag when
     * the detect answered left them out, so a caller asking every second sent
     * the next detect across every bus while the last probe was still reading
     * one of them - and two ddcutil talking to one monitor is how ddcutil
     * comes back with nothing.
     */
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);

    control.start();
    run.answer(DETECT_TWO, 0);
    Harness.equal(run.waiting.length, 1, "the detect is back and one serialized read is out");

    control.redetect();
    control.redetect();
    Harness.equal(run.waiting.length, 1, "no re-detection overlaps the active probe");

    run.answer("VCP 10 C 40 100\n", 0);
    control.redetect();
    Harness.equal(run.waiting.length, 1, "and one read still out is still a probe in flight");

    run.answer("VCP 10 C 40 100\n", 0);
    Harness.equal(run.waiting.length, 1, "the retained request starts when the probe ends");
    Harness.equal(run.waiting[0].argv, "ddcutil --brief detect", "and it is one detection");
};

cases["a re-detection waits for every monitor read"] = function () {
    /*
     * A detect walks every bus, so it collides with a conversation already on
     * one of them. The applet formerly lined the two up as a matter of course:
     * opening the menu refreshed every backlight - a getvcp per monitor - and
     * then started the watch, whose first probe went out at once.
     */
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer(DETECT_TWO, 0);
    run.answer("VCP 10 C 40 100\n", 0);
    run.answer("VCP 10 C 40 100\n", 0);
    Harness.equal(control.busy, false, "the probe is over and both monitors are idle");

    /* Reproduce the former menu ordering directly to retain the bus guard. */
    control.refresh();
    Harness.equal(control.busy, true, "the read batch is queued or active");
    control.redetect();
    Harness.equal(run.waiting.length, 1, "so only the first serialized read is on the bus");

    run.answer("VCP 10 C 40 100\n", 0);
    control.redetect();
    Harness.equal(run.waiting.length, 1, "one monitor still reading is still busy");

    run.answer("VCP 10 C 40 100\n", 0);
    Harness.equal(run.waiting.length, 1, "the retained probe starts after the final read");
    Harness.equal(run.waiting[0].argv, "ddcutil --brief detect", "and no read is overlapped");
};

cases["a re-detection waits for a monitor write"] = function () {
    /* The other half, which is a drag: a setvcp in flight, a tick, a detect. */
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer(DETECT_TWO, 0);
    run.answer("VCP 10 C 40 100\n", 0);
    run.answer("VCP 10 C 40 100\n", 0);

    control.monitors[0].setPercentage(70);
    Harness.equal(control.busy, true, "the write is on the bus");
    control.redetect();
    Harness.equal(run.waiting.length, 1, "the detect does not overlap the write");

    run.answer("", 0);
    Harness.equal(run.waiting.length, 1, "the retained detect starts once the write ends");
    Harness.equal(run.waiting[0].argv, "ddcutil --brief detect", "the hotplug request survives");
};

cases["a user write during detection runs before probe reads"] = function () {
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer(DETECT_TWO, 0);
    run.answer("VCP 10 C 40 100\n", 0);
    run.answer("VCP 10 C 40 100\n", 0);

    control.redetect();
    Harness.equal(run.waiting[0].argv, "ddcutil --brief detect", "the whole-bus probe is active");
    control.monitors[0].setPercentage(70);
    Harness.equal(run.waiting.length, 1, "the write waits instead of overlapping detection");

    run.answer(DETECT_TWO, 0);
    Harness.equal(run.waiting.length, 1, "only one command follows the probe");
    Harness.equal(run.waiting[0].argv, "ddcutil --bus 4 setvcp 10 70",
                  "the explicit write is ahead of automatic reads");
    run.answer("", 0);
    Harness.ok(run.waiting[0].argv.indexOf("getvcp") >= 0,
               "the remaining probe read follows the write");
    run.answer("VCP 10 C 40 100\n", 0);
};

cases["a probe that finds nothing to read is over when the detect answers"] = function () {
    /* The two ways out that start no reads: a detect that failed, and a detect
     * that found no display worth a slider. Neither may leave the flag up, or
     * nothing looks again for the rest of the session. */
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer("", -1);
    control.redetect();
    Harness.equal(run.waiting.length, 1, "a failed detect does not lock the next one out");

    run.answer(DETECT_NONE, 0);
    control.redetect();
    Harness.equal(run.waiting.length, 1, "nor does one that found nothing to talk to");
};

cases["a restart waits for the probe stop disowned"] = function () {
    /*
     * The old answer is unwanted, but its process still owns every bus it is
     * probing. The new probe waits for that ownership to end.
     */
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);

    control.start();
    control.stop();
    control.start();
    Harness.equal(run.waiting.length, 1, "only the disowned detect is on the buses");

    /* The first, answering after the setting said no and yes again. */
    run.answer(DETECT_TWO, 0);
    Harness.deepEqual(control.monitors, [], "what it found belongs to the control it left");
    Harness.equal(run.waiting.length, 1, "and only now is the replacement probe started");

    control.redetect();
    Harness.equal(run.waiting.length, 1,
                  "the new probe is still out, so nothing else goes near the bus");

    run.answer(DETECT_ONE, 0);
    Harness.equal(run.waiting.length, 1, "the new probe reads the monitor it found");
    run.answer("VCP 10 C 40 100\n", 0);
    Harness.equal(control.monitors.length, 1, "and that is the list that stands");
};

cases["a restart discards queued reads whose monitors stop removed"] = function () {
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer(DETECT_TWO, 0);
    run.answer("VCP 10 C 40 100\n", 0);
    run.answer("VCP 10 C 40 100\n", 0);

    control.refresh();
    control.stop();
    control.start();
    Harness.equal(run.waiting.length, 1, "only the old read already on the bus is retained");
    run.answer("VCP 10 C 40 100\n", 0);
    Harness.equal(run.waiting.length, 1, "the new detect starts after that active read");
    Harness.equal(run.waiting[0].argv, "ddcutil --brief detect", "and is the only new command");
};

cases["a restart waits for a write whose monitor stop removed"] = function () {
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer(DETECT_ONE, 0);
    run.answer("VCP 10 C 40 100\n", 0);

    control.monitors[0].setPercentage(70);
    control.stop();
    control.start();
    Harness.equal(run.waiting.length, 1, "the old write remains the only command");
    run.answer("", 0);
    Harness.equal(run.waiting.length, 1, "the new detect starts after the write answers");
    Harness.equal(run.waiting[0].argv, "ddcutil --brief detect", "without overlap");
};

cases["starting twice probes once"] = function () {
    let each = started(DETECT_TWO, 0);
    let after = each.run.calls.length;
    each.control.start();
    Harness.equal(each.run.calls.length, after, "the second start did nothing");
};

cases["a monitor's slider moves that monitor and no other"] = function () {
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;
    each.control.monitors[1].setPercentage(70);
    Harness.deepEqual(each.run.calls, ["ddcutil --bus 5 setvcp 10 70"],
                      "only the one that was dragged");
    Harness.equal(each.control.monitors[1].percentage, 70, "which follows the value");
    Harness.equal(each.control.monitors[0].percentage, 40, "and the other one does not");
};

cases["a percentage is written on the monitor's raw scale"] = function () {
    let each = started(DETECT_TWO, 0, "VCP 10 C 32 64\n");
    each.run.calls.length = 0;
    each.control.monitors[0].setPercentage(75);
    Harness.deepEqual(each.run.calls, ["ddcutil --bus 4 setvcp 10 48"],
                      "75 percent of a 64-step monitor");
    Harness.equal(each.control.monitors[0].percentage, 75,
                  "the public value remains a percentage");
};

cases["the panel wheel, which has no monitor in mind, moves all of them"] = function () {
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;
    each.control.setPercentage(70);
    Harness.deepEqual(each.run.calls,
                      ["ddcutil --bus 4 setvcp 10 70",
                       "ddcutil --bus 5 setvcp 10 70"], "both");
    Harness.equal(each.control.percentage, 70, "and the value it reports follows");
};

cases["the wheel passes over a monitor that has never answered"] = function () {
    /*
     * No answer means no percentage, and stepBy from no percentage starts at
     * 50 - a number from nowhere, written to hardware that has already
     * declined to talk. The menu has always drawn this line: a monitor that
     * has never answered gets no slider, and there is nothing to drag.
     */
    let answering = "4";
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [DETECT_TWO, 0];
        if (argv.indexOf("getvcp") >= 0)
            return argv[argv.indexOf("--bus") + 1] === answering
                ? ["VCP 10 C 40 100\n", 0] : ["VCP 10 ERR\n", 0];
        return ["", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    Harness.equal(control.monitors[0].known, true, "one answered");
    Harness.equal(control.monitors[1].known, false, "and one never has");

    run.calls.length = 0;
    control.stepBy(2);
    Harness.deepEqual(run.calls, ["ddcutil --bus 4 setvcp 10 50"],
                      "only the one that has something to step from");

    run.calls.length = 0;
    control.setPercentage(30);
    Harness.deepEqual(run.calls, ["ddcutil --bus 4 setvcp 10 30"],
                      "and an absolute value is no different: it is still a write");
};

cases["a group of monitors that have all never answered still answers its caller"] = function () {
    /* The count is what tells the group it has finished, so a group with
     * nothing to write to has to say so rather than leave a caller waiting. */
    let answered = 0;
    let each = started(DETECT_TWO, 0, "VCP 10 ERR\n");
    each.run.calls.length = 0;
    each.control.setPercentage(70, () => answered++);
    Harness.deepEqual(each.run.calls, [], "nothing was sent");
    Harness.equal(answered, 1, "and the caller was told, once");
};

cases["a value outside the scale is brought back into it"] = function () {
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;
    each.control.setPercentage(140);
    each.control.setPercentage(-20);
    Harness.deepEqual(each.run.calls.filter(c => c.indexOf("--bus 4") >= 0),
                      ["ddcutil --bus 4 setvcp 10 100",
                       "ddcutil --bus 4 setvcp 10 0"], "clamped both ways");
};

/*
 * The same machine, except that every setvcp is refused. Reading still works,
 * which is what a monitor that has gone to sleep or been switched to its other
 * input looks like: it answered when the applet started and will not take a
 * write now.
 */
function writesRefused(brightness) {
    return runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [DETECT_TWO, 0];
        if (argv.indexOf("getvcp") >= 0)
            return [brightness === undefined ? "VCP 10 C 40 100\n" : brightness, 0];
        return ["", 1];
    });
}

cases["a write the monitor refused is not taken as its value"] = function () {
    named(function () {
        logging(function (lines) {
            let run = writesRefused();
            let control = new Ddc.DdcBacklight(null, run);
            control.start();
            Harness.equal(control.monitors[0].percentage, 40, "where the monitor said it was");

            control.monitors[0].setPercentage(70);
            Harness.equal(control.monitors[0].percentage, 40,
                          "ddcutil would not take it, so the screen is still at 40");
            Harness.equal(control.monitors[0].available, true,
                          "a refused write is not proof the monitor has gone");

            /* The only trace there is: ddcutil's own complaint goes to a stderr
             * this module silences, and the slider cannot say anything, because
             * from the outside a refusal looks exactly like nothing happening. */
            Harness.equal(lines.length, 1, "one line per refused write");
            Harness.ok(lines[0].indexOf("would not set the brightness") >= 0 &&
                       lines[0].indexOf("Dell U2415") >= 0,
                       "naming the monitor, since there may be several: " + lines[0]);
        });
    });
};

cases["a refused write does not stick through a later failed read"] = function () {
    /*
     * The two together are what made this worth fixing. A monitor that has
     * answered once keeps its last value through a read that fails, on purpose
     * - it is asleep, not gone. With the refused write recorded, the value it
     * kept was one the monitor had never been at, and nothing later would
     * correct it.
     */
    let answering = true;
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [DETECT_TWO, 0];
        if (argv.indexOf("getvcp") >= 0)
            return answering ? ["VCP 10 C 40 100\n", 0] : ["", 1];
        return ["", 1];
    });
    logging(function () {
        let control = new Ddc.DdcBacklight(null, run);
        control.start();

        control.monitors[0].setPercentage(70);
        answering = false;
        control.refresh();
        Harness.equal(control.monitors[0].percentage, 40,
                      "still the last value the monitor itself gave");
    });
};

cases["a write that was taken is"] = function () {
    /* The other half, so the guard cannot be tightened into never believing
     * anything. */
    let each = started(DETECT_TWO, 0);
    each.control.monitors[0].setPercentage(70);
    Harness.equal(each.control.monitors[0].percentage, 70, "ddcutil said it took it");
};

cases["a step moves by one notch from wherever it is"] = function () {
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;
    each.control.monitors[0].step(true);
    Harness.equal(each.run.calls[0], "ddcutil --bus 4 setvcp 10 45", "up from 40");
    each.control.monitors[0].step(false);
    Harness.equal(each.run.calls[1], "ddcutil --bus 4 setvcp 10 40", "and back down");
};

cases["stopping lets the monitors go without spawning anything"] = function () {
    let each = started(DETECT_TWO, 0);
    Harness.equal(each.control.available, true, "two monitors before");

    each.run.calls.length = 0;
    each.control.stop();
    Harness.equal(each.control.available, false, "nothing to offer once it is off");
    Harness.deepEqual(each.control.monitors, [], "and no monitor left to offer it");
    Harness.equal(each.control.percentage, null, "nor a value to report for one");
    Harness.deepEqual(each.run.calls, [], "letting go costs no ddcutil");
};

cases["switching it back on looks again"] = function () {
    /* From scratch on purpose: monitors may well have been plugged or
     * unplugged while it was off, and nothing was watching. */
    let each = started(DETECT_TWO, 0);
    each.control.stop();

    each.run.calls.length = 0;
    each.control.start();
    Harness.equal(each.control.available, true, "back");
    Harness.equal(each.control.monitors.length, 2, "and it found them again");
    Harness.ok(each.run.calls.indexOf("ddcutil --brief detect") >= 0,
               "by probing, not by remembering: " + each.run.calls.join(", "));
};

cases["a probe still in flight when it is stopped does not bring them back"] = function () {
    let waiting = [];
    let run = function (argv, onDone) {
        waiting.push(() => onDone(DETECT_TWO, 0));
    };
    let control = new Ddc.DdcBacklight(null, run);

    control.start();
    control.stop();
    /* ddcutil answers now, after the setting said no. */
    waiting.forEach(answer => answer());

    Harness.equal(control.available, false, "still off");
    Harness.deepEqual(control.monitors, [],
                      "or the sliders reappear a second after they were switched off");
};

cases["stopping something that was never started does nothing"] = function () {
    let run = detecting(DETECT_TWO, 0);
    let control = new Ddc.DdcBacklight(null, run);
    control.stop();
    Harness.deepEqual(run.calls, [], "nothing was spawned to be let go of");

    control.start();
    Harness.equal(control.available, true, "and it can still be started afterwards");
};

cases["a destroyed control stops claiming anything"] = function () {
    let each = started(DETECT_TWO, 0);
    Harness.equal(each.control.available, true, "before");
    each.control.destroy();
    Harness.equal(each.control.available, false, "after");
    each.run.calls.length = 0;
    each.control.setPercentage(10);
    Harness.deepEqual(each.run.calls, [], "and does not spawn anything else");
};

cases["a read is not started while a write is in flight"] = function () {
    let calls = [];
    let waiting = [];
    let run = function (argv, onDone) {
        calls.push(argv.join(" "));
        waiting.push(onDone);
    };
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "A monitor" }, run);

    monitor.setPercentage(40, () => {});
    Harness.equal(calls.length, 1, "the write went out");

    let answered = false;
    monitor.refresh(() => { answered = true; });
    Harness.equal(calls.length, 1, "and no read went out behind it");
    Harness.equal(answered, true, "but the caller was still answered");

    waiting.shift()("", 0);
    monitor.refresh(() => {});
    Harness.equal(calls.length, 2, "once the write is done, a read goes out again");
    monitor.destroy();
};

cases["a refresh answers once, after every monitor has"] = function () {
    let waiting = [];
    let run = function (argv, onDone) { waiting.push(onDone); };
    let control = new Ddc.DdcBacklight(null, run);
    control.monitors = ["1", "2", "3"].map(
        number => new Ddc.DdcMonitor({ number: number, bus: "/dev/i2c-" + number }, run));

    let answers = 0;
    control.refresh(() => answers++);
    Harness.equal(answers, 0, "nothing has come back yet");
    while (waiting.length > 0)
        waiting.shift()("VCP 10 C 40 100\n", 0);
    Harness.equal(answers, 1, "answered exactly once, at the end");
    Harness.equal(control.available, true, "and the group took the answer");
};

cases["a monitor is asked one thing at a time, reads included"] = function () {
    /*
     * The write guard was there from the start; the read checked the same flag
     * and never set it, so it was the one call that could overlap itself.
     * The former menu refresh twice inside a probe's round trip did it, as can
     * any caller that races a read with a monitors-changed re-detection - and
     * what comes back from two getvcp on one bus is nothing, which on a monitor
     * that has answered before is kept as the value it already had.
     */
    let waiting = [];
    let run = function (argv, onDone) {
        waiting.push({ argv: argv.join(" "), onDone: onDone });
    };
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" }, run);

    monitor.refresh();
    Harness.equal(waiting.length, 1, "the first read went out");
    monitor.refresh();
    Harness.equal(waiting.length, 1, "and the second waits rather than joining it on the bus");

    waiting.shift().onDone("VCP 10 C 40 100\n", 0);
    Harness.equal(monitor.percentage, 40, "the first answered");

    monitor.refresh();
    Harness.equal(waiting.length, 1, "and now the bus is free again");
};

cases["a write asked for during a read waits for the bus rather than being lost"] = function () {
    let waiting = [];
    let run = function (argv, onDone) {
        waiting.push({ argv: argv.join(" "), onDone: onDone });
    };
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" }, run);

    monitor.refresh();
    monitor.setPercentage(70);
    Harness.deepEqual(waiting.map(call => call.argv),
                      ["ddcutil --brief --bus 4 getvcp 10"],
                      "the write did not go out on top of the read");

    waiting.shift().onDone("VCP 10 C 40 100\n", 0);
    Harness.deepEqual(waiting.map(call => call.argv),
                      ["ddcutil --bus 4 setvcp 10 70"],
                      "and went out once the read was done with the bus");
};

cases["the value a drag ends on is written, not dropped"] = function () {
    /*
     * A drag emits a value per motion event against a monitor that answers in
     * tenths of a second, so the value it ends on is the one most likely to
     * land inside the previous write's round trip. It used to be refused and
     * forgotten: the screen stopped where the last taken write put it, the
     * number beside the handle agreed, and the next refresh pulled the handle
     * back. The wheel gathers a flick before it reaches here (PT-136); a drag
     * has no gather.
     */
    let waiting = [];
    let run = function (argv, onDone) {
        waiting.push({ argv: argv.join(" "), onDone: onDone });
    };
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" }, run);

    monitor.setPercentage(30);
    Harness.equal(waiting.length, 1, "the first one went out");

    monitor.setPercentage(60);
    monitor.setPercentage(90);
    Harness.equal(waiting.length, 1, "and the rest of the drag did not go out on top of it");

    waiting.shift().onDone("", 0);
    Harness.deepEqual(waiting.map(call => call.argv),
                      ["ddcutil --bus 4 setvcp 10 90"],
                      "one trailing write, for where the drag ended and nowhere it passed through");

    waiting.shift().onDone("", 0);
    Harness.equal(monitor.percentage, 90, "which is where the monitor is left");
    Harness.equal(waiting.length, 0, "and there is nothing else to send");
};

cases["every write asked for is answered exactly once"] = function () {
    /* The group's setPercentage and refresh count their monitors down to know
     * when they have finished, so a callback that never comes is a count that
     * never reaches zero, and one that comes twice syncs against a value that
     * is still moving. */
    let waiting = [];
    let run = function (argv, onDone) { waiting.push(onDone); };
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" }, run);

    let answers = 0;
    monitor.setPercentage(30, () => answers++);
    monitor.setPercentage(60, () => answers++);
    monitor.setPercentage(90, () => answers++);
    Harness.equal(answers, 1, "the one a newer value replaced, which is not going out");

    waiting.shift()("", 0);
    Harness.equal(answers, 2, "the write that did go out");
    waiting.shift()("", 0);
    Harness.equal(answers, 3, "and the held one, once it had been out too");
};

cases["a monitor destroyed with a write held still answers for it"] = function () {
    let waiting = [];
    let run = function (argv, onDone) { waiting.push(onDone); };
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" }, run);

    let answered = 0;
    monitor.setPercentage(30, () => answered++);
    monitor.setPercentage(90, () => answered++);
    monitor.destroy();
    Harness.equal(answered, 1,
                  "the held one, which is certainly not going out now, or a group waiting " +
                  "on this monitor waits for ever");

    /* The other is on the bus already and answers through its own callback,
     * which runCommand's timeout guarantees will happen either way. */
    waiting.shift()("", 0);
    Harness.equal(answered, 2, "and it does");
    Harness.equal(waiting.length, 0, "with nothing new sent to a monitor that has gone");
};

cases["a caller that throws on its answer does not strand the write behind it"] = function () {
    /*
     * A completion belongs to whoever asked, and a slider that has gone or a
     * menu refresh that fails is not this monitor's business. The held write
     * and the idle notification come after the answer, so a throw from it
     * used to leave the latest value unsent on a bus that had nothing else to
     * do, and the owner never heard the monitor was free - independently of
     * whether any widget was involved.
     */
    for (let first of ["read", "write"]) {
        let run = held();
        let idle = 0;
        let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" },
                                         run, () => idle++);
        let thrower = () => { throw new Error("the caller has gone"); };
        if (first === "read")
            monitor.refresh(thrower);
        else
            monitor.setPercentage(30, thrower);
        let answered = [];
        monitor.setPercentage(80, () => answered.push(monitor.percentage));

        logging(lines => {
            run.answer(first === "read" ? "VCP 10 C 40 100\n" : "", 0);
            Harness.equal(lines.length, 1, "the " + first + " caller's throw is logged");
        });
        Harness.equal(run.waiting.length, 1, "the held write went out after the " + first);
        Harness.ok(run.waiting[0].argv.indexOf("setvcp 10 80") >= 0,
                   "and it is the value asked for: " + run.waiting[0].argv);

        run.answer("", 0);
        Harness.deepEqual(answered, [80], "the held write settled");
        Harness.equal(idle, 1, "and the owner heard the monitor fall idle");
    }
};

cases["a read that never answers does not lock the monitor out"] = function () {
    /* runCommand has an eight second timeout behind it, and it answers with a
     * failure rather than not answering, which is what clears the flag. */
    let answer = null;
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" },
                                     (argv, onDone) => { answer = onDone; });
    monitor.refresh();
    answer("", -1);

    let calls = [];
    monitor._run = (argv, onDone) => calls.push(argv.join(" "));
    monitor.refresh();
    Harness.equal(calls.length, 1, "asking again is allowed once the last one gave up");
};

cases["a gathered flick is one write, not one per notch"] = function () {
    /*
     * A monitor answers in tenths of a second and refuses a second write while
     * the first is in flight, so a flick sent notch by notch arrived as one
     * notch and the rest went nowhere. The wheel gathers the count; this
     * applies the total.
     */
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;

    each.control.stepBy(4);
    Harness.deepEqual(each.run.calls,
                      ["ddcutil --bus 4 setvcp 10 60",
                       "ddcutil --bus 5 setvcp 10 60"],
                      "four notches up from 40, in one write per monitor");
};

cases["a flick moves each monitor from its own value, not to one value"] = function () {
    /*
     * The sliders exist so that a bright screen and a dim one can be left set
     * differently. The group's stepBy took its own percentage - the first
     * monitor that answered - added the notches and broadcast that one number
     * to both, so one flick of the wheel flattened them together.
     */
    let run = runner(function (argv) {
        if (argv.indexOf("detect") >= 0)
            return [DETECT_TWO, 0];
        if (argv.indexOf("getvcp") >= 0)
            return [argv[argv.indexOf("--bus") + 1] === "4"
                ? "VCP 10 C 80 100\n" : "VCP 10 C 20 100\n", 0];
        return ["", 0];
    });
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    Harness.equal(control.monitors[0].percentage, 80, "one bright");
    Harness.equal(control.monitors[1].percentage, 20, "and one dim");

    run.calls.length = 0;
    control.stepBy(2);
    Harness.deepEqual(run.calls,
                      ["ddcutil --bus 4 setvcp 10 90",
                       "ddcutil --bus 5 setvcp 10 30"],
                      "each ten points up from where it was, and still sixty apart");
};

cases["a gathered flick down is the same the other way"] = function () {
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;
    each.control.stepBy(-3);
    Harness.equal(each.run.calls[0], "ddcutil --bus 4 setvcp 10 25", "three notches down");
};

cases["one notch is still one notch"] = function () {
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;
    each.control.monitors[0].step(true);
    Harness.equal(each.run.calls[0], "ddcutil --bus 4 setvcp 10 45",
                  "which is what the slider's own wheel sends");
};

cases["the group's own wheel moves every monitor, both ways"] = function () {
    /* The menu's single row for "all monitors" has a wheel on it too, and it
     * is a different function from the one a monitor's own row calls. */
    let each = started(DETECT_TWO, 0);
    each.run.calls.length = 0;

    each.control.step(true);
    Harness.deepEqual(each.run.calls,
                      ["ddcutil --bus 4 setvcp 10 45",
                       "ddcutil --bus 5 setvcp 10 45"],
                      "one notch up, on both");

    each.run.calls.length = 0;
    each.control.step(false);
    Harness.deepEqual(each.run.calls,
                      ["ddcutil --bus 4 setvcp 10 40",
                       "ddcutil --bus 5 setvcp 10 40"],
                      "and one notch back down");
};

cases["a group with nothing in it refreshes to unavailable"] = function () {
    /*
     * Nothing answered the detect, so there is no monitor to ask and no count
     * to wait for. The caller still gets its callback: a refresh that never
     * answers is a menu row that stays in flight for the rest of the session.
     */
    let each = started(DETECT_NONE, 0);
    Harness.equal(each.control.monitors.length, 0, "no monitors were adopted");

    let answered = 0;
    each.control.available = true;
    each.run.calls.length = 0;
    each.control.refresh(() => answered++);

    Harness.equal(answered, 1, "the caller is answered");
    Harness.equal(each.control.available, false, "and the group says so");
    Harness.deepEqual(each.run.calls, [], "without spawning anything");

    each.control.refresh();
    Harness.equal(answered, 1, "and a refresh nobody is waiting on is allowed too");
};

cases["a group destroyed while a write is out answers and touches nothing"] = function () {
    /*
     * The menu is closed, or the setting switched off, between a slider being
     * dragged and the monitor answering. The write still comes back and the
     * count still reaches nought, and syncing there would put a percentage
     * back on a control that has been taken down - and read monitors that
     * destroy() has already emptied out of the list.
     */
    let run = held();
    let control = new Ddc.DdcBacklight(null, run);
    control.start();
    run.answer(DETECT_ONE, 0);
    run.answer("VCP 10 C 40 100\n", 0);

    let answered = 0;
    control.setPercentage(70, () => answered++);
    Harness.equal(run.waiting.length, 1, "the write is out");

    control.destroy();
    run.answer("", 0);

    Harness.equal(answered, 1, "the caller is still answered");
    Harness.equal(control.available, false, "and the group is still down");
    Harness.equal(control.percentage, 40,
                  "with nothing read back off a list that destroy has emptied");
};

/* ---------------------------------------------------------------- */
/* naming, where there is nothing to name a display by               */

cases["a display that says nothing about itself is named by its number"] = function () {
    /*
     * ddcutil reports what it could read, and a monitor behind a KVM or a
     * cheap adapter can come back with a bus and nothing else. The menu still
     * needs a row title, and the number is what --display takes, so it is the
     * one name that is always both true and useful.
     */
    let anonymous = [
        "Display 1",
        "   I2C bus:          /dev/i2c-4",
        "",
        "Display 2",
        "   I2C bus:          /dev/i2c-5",
        "",
    ].join("\n");

    named(function () {
        let displays = DdcParse.nameDisplays(DdcParse.parseDisplays(anonymous));
        Harness.equal(displays[0].name, "Display 1", "no maker, no model, no socket");
        Harness.equal(displays[1].name, "Display 2", "and the other one is not the same row");
    });
};

cases["two of the same monitor with no socket to name are told apart by number"] = function () {
    /*
     * The DRM connector is what normally tells twins apart, and it is the one
     * field ddcutil cannot report where the driver does not expose it. Two
     * rows both called "Dell U2415" are two rows nobody can tell apart, and
     * dragging one of them is a guess.
     */
    let twins = [
        "Display 1",
        "   I2C bus:          /dev/i2c-4",
        "   Monitor:          DEL:DELL U2415:7MT0184N0LTL",
        "",
        "Display 2",
        "   I2C bus:          /dev/i2c-5",
        "   Monitor:          DEL:DELL U2415:7MT0184N0AAA",
        "",
    ].join("\n");

    named(function () {
        let displays = DdcParse.nameDisplays(DdcParse.parseDisplays(twins));
        Harness.equal(displays[0].name, "Dell U2415 (1)", "the number stands in for the socket");
        Harness.equal(displays[1].name, "Dell U2415 (2)", "and the second is the second");
    });

    Harness.equal(DdcParse._connectorName(null), null, "no socket is no name for one");
    Harness.equal(DdcParse._connectorName("card2-HDMI-A-2"), "HDMI-A-2", "and a socket is the socket");
};

/* ---------------------------------------------------------------- */
/* the command runner itself                                        */

/*
 * The runner's own timer is eight seconds, which is right for a monitor and
 * far too long to wait for in a test. Only that one is shortened - the
 * harness's own guard timer is armed through the same function, and hurrying
 * that would make every settle here give up instantly.
 */
function hurried(ms, body) {
    let real = GLib.timeout_add;
    GLib.timeout_add = function (priority, delay, callback) {
        return real(priority, delay === Ddc.CALL_TIMEOUT_MS ? ms : delay, callback);
    };
    try {
        return body();
    } finally {
        GLib.timeout_add = real;
    }
}

cases["the module's own runner runs a command and reports what it said"] = function () {
    /*
     * Every case above hands in a runner of its own, so the one a running
     * applet uses - the only one there is in production - was exercised by
     * none of them. What it decides is what every ddcutil call comes back as:
     * the output the parsers read, and the status that says whether talking to
     * the monitor worked at all.
     */
    let said = Harness.settle(done => Ddc.runCommand(["echo", "VCP 10 C 40 100"],
        (output, status) => done({ output: output, status: status })),
        "a command that says something");
    Harness.equal(said.output, "VCP 10 C 40 100\n", "its output, as the parsers get it");
    Harness.equal(said.status, 0, "and the status that says it worked");

    let failed = Harness.settle(done => Ddc.runCommand(["sh", "-c", "exit 3"],
        (output, status) => done({ output: output, status: status })),
        "a command that fails");
    Harness.equal(failed.output, "", "nothing to read");
    Harness.ok(failed.status !== 0, "and a status that is not success: " + failed.status);

    /* ddcutil is chatty on stderr about buses it could not open, and none of
     * it is anything a parser here should ever see. */
    let noisy = Harness.settle(done => Ddc.runCommand(
        ["sh", "-c", "echo talking to the wrong bus >&2; echo VCP 10 C 40 100"],
        (output, status) => done({ output: output, status: status })),
        "a command that complains as it works");
    Harness.equal(noisy.output, "VCP 10 C 40 100\n", "only what it printed to stdout");
    Harness.equal(noisy.status, 0, "and it still worked");
};

cases["a command that cannot be run at all is an answer, not a crash"] = function () {
    /*
     * ddcutil not installed, which is the ordinary case on most machines. Gio
     * throws where the process cannot be started, and a throw here would come
     * up through a probe the user never asked for.
     */
    let outcome = Harness.settle(done => Ddc.runCommand(["/definitely/not/ddcutil"],
        (output, status) => done({ output: output, status: status })),
        "a program that is not there");
    Harness.equal(outcome.output, "", "nothing to parse");
    Harness.equal(outcome.status, -1, "and a failure of its own");
};

cases["output that no text can hold is an answer too"] = function () {
    /*
     * communicate_utf8_finish throws where the output is not valid UTF-8, and
     * ddcutil prints back what a monitor's EDID contains - which on a bad
     * cable is whatever arrived. A throw there is a call that never answers,
     * so the probe's count never reaches nought and every slider stays in
     * flight for the rest of the session.
     */
    let outcome = Harness.settle(done => Ddc.runCommand(
        ["sh", "-c", "printf 'Monitor: \\377\\376'"],
        (output, status) => done({ output: output, status: status })),
        "a command printing bytes that are not text");
    Harness.equal(outcome.output, "", "nothing to parse");
    Harness.equal(outcome.status, -1, "and a failure of its own");
};

cases["a monitor that never answers is given up on without repeated logs"] = function () {
    /*
     * ddcutil hangs where a monitor accepts the connection and then says
     * nothing, which is what a display asleep on a KVM does. Without the timer
     * that is a process left behind for the session and a probe that never
     * finishes.
     *
     * The process is killed and the caller answered, and then the killed
     * process's own callback arrives - so the guard that stops a caller being
     * answered twice is the other half of this.
     */
    logging(function (lines) {
        let answers = [];
        let failures = new Log.FailureLog();
        for (let attempt = 0; attempt < 2; attempt++) {
            let outcome = hurried(10, () => Harness.settle(done => Ddc.runCommand(
                ["sleep", "30"], function (output, status) {
                    answers.push(status);
                    done({ output: output, status: status });
                }, failures), "a command that never answers"));

            Harness.equal(outcome.status, -1, "given up on");
            Harness.equal(outcome.output, "", "with nothing to parse");
        }
        Harness.deepEqual(answers, [-1, -1], "each command still answers exactly once");
        Harness.equal(lines.length, 1, "the continuous timeout is logged once");
        Harness.ok(lines[0].indexOf("did not answer in time") >= 0,
                   "and said why: " + lines[0]);
    });
};

cases["a command still running can be ended, and answers once"] = function () {
    /*
     * Teardown while a probe is out is the ordinary case: the open menu probes
     * once a second and the applet can be removed or reloaded between two of
     * them. Without a handle on the running command the caller can only forget
     * about it, which leaves an armed eight second timer on the main loop and
     * a ddcutil holding the I2C bus.
     */
    let armed = [];
    let removed = [];
    let realAdd = GLib.timeout_add;
    let realRemove = GLib.source_remove;

    GLib.timeout_add = function (priority, delay, callback) {
        let id = realAdd(priority, delay, callback);
        if (delay === Ddc.CALL_TIMEOUT_MS)
            armed.push(id);
        return id;
    };
    GLib.source_remove = function (id) {
        if (armed.indexOf(id) >= 0)
            removed.push(id);
        return realRemove(id);
    };

    let answers = [];
    let outcome;
    try {
        outcome = Harness.settle(function (done) {
            let handle = Ddc.runCommand(["sleep", "30"], function (output, status) {
                answers.push(status);
                done({ output: output, status: status });
            });
            Harness.ok(handle && typeof handle.cancel === "function",
                       "the transport hands back something to cancel with");
            handle.cancel();
            /* Cancelling twice is what a stop() followed by a destroy() does. */
            handle.cancel();
        }, "a cancelled command");
    } finally {
        GLib.timeout_add = realAdd;
        GLib.source_remove = realRemove;
    }

    Harness.equal(outcome.status, -1, "the caller is answered rather than left waiting");
    Harness.equal(outcome.output, "", "with nothing to parse");
    Harness.deepEqual(answers, [-1], "and answered exactly once");
    Harness.deepEqual(removed, armed, "the call's timer is not left armed");
};

cases["letting go of DDC ends the command that is on the bus"] = function () {
    /*
     * The scheduler holds the transport's handle for whichever command is
     * active, so switching the setting off and tearing the applet down both
     * end it instead of waiting out its timeout.
     */
    for (let ending of ["stop", "destroy"]) {
        let cancelled = 0;
        let running = null;
        let control = new Ddc.DdcBacklight(function () {}, function (argv, onDone) {
            running = onDone;
            return { cancel: function () {
                cancelled++;
                running = null;
                onDone("", -1);
            } };
        });
        control.start();
        Harness.ok(running !== null, "a probe is on the bus");
        Harness.ok(control.busy, "and the scheduler says so");

        control[ending]();

        Harness.equal(cancelled, 1, ending + "() ended the running command");
        Harness.ok(!control.busy, "and nothing is left in flight after " + ending + "()");
    }
};

/*
 * A command that says which process it is and then hangs, the way ddcutil
 * does on a monitor that takes the connection and never answers. The pid is
 * what tells a case whether the child had really gone by the time the
 * transport was handed to the next command: a process that has been killed
 * but not yet reaped is still in /proc.
 */
function hanging(directory, name) {
    let pidFile = directory + "/" + name + ".pid";
    return {
        argv: ["sh", "-c", "echo $$ > '" + pidFile + "'; exec sleep 30"],
        pid() {
            let deadline = GLib.get_monotonic_time() + 5000000;
            while (!GLib.file_test(pidFile, GLib.FileTest.EXISTS) ||
                   String(GLib.file_get_contents(pidFile)[1]).trim() === "") {
                if (GLib.get_monotonic_time() > deadline)
                    Harness.fail(name + " never said which process it was");
                GLib.MainContext.default().iteration(false);
                GLib.usleep(1000);
            }
            return imports.byteArray.toString(GLib.file_get_contents(pidFile)[1]).trim();
        },
    };
}

/* Running, as opposed to gone or a zombie: a zombie has let go of the bus and
 * is only waiting for its parent to read its status. */
function alive(pid) {
    let [read, stat] = (() => {
        try {
            return GLib.file_get_contents("/proc/" + pid + "/stat");
        } catch (e) {
            return [false, null];
        }
    })();
    if (!read)
        return false;
    let state = imports.byteArray.toString(stat).replace(/^.*\) /, "")[0];
    return state !== "Z" && state !== "X";
}

function inTemporary(body) {
    let directory = GLib.dir_make_tmp("powertoys-ddc-XXXXXX");
    try {
        return body(directory);
    } finally {
        GLib.spawn_sync(null, ["rm", "-rf", directory], null,
                        GLib.SpawnFlags.SEARCH_PATH, null);
    }
}

cases["an ended command answers only once its process has gone"] = function () {
    /*
     * Cancelling and timing out both asked the child to die and answered at
     * once, which handed the transport to the next ddcutil while the old one
     * could still be on the bus. The answer is now the evidence that it has
     * exited, in both ways a command is ended.
     */
    inTemporary(directory => {
        for (let ending of ["cancel", "timeout"]) {
            let command = hanging(directory, ending);
            let seen = null;
            let outcome = null;
            /* Whether the answer came from inside the timer that killed the
             * child, which is an answer given before anything had exited. */
            let killing = false;
            let realAdd = GLib.timeout_add;
            GLib.timeout_add = function (priority, delay, callback) {
                if (delay !== Ddc.CALL_TIMEOUT_MS)
                    return realAdd(priority, delay, callback);
                return realAdd(priority, ending === "timeout" ? 200 : 60000, () => {
                    killing = true;
                    try {
                        return callback();
                    } finally {
                        killing = false;
                    }
                });
            };
            try {
                logging(() => {
                    outcome = Harness.settle(done => {
                        let handle = Ddc.runCommand(command.argv, (output, status) => {
                            seen = { status: status, alive: alive(command.pid()),
                                     killing: killing };
                            done(seen);
                        });
                        if (ending === "cancel") {
                            command.pid();
                            handle.cancel();
                            Harness.equal(seen, null,
                                          "cancel() did not answer before the child exited");
                        }
                    }, "the " + ending + " of a hanging command");
                });
            } finally {
                GLib.timeout_add = realAdd;
            }
            Harness.equal(outcome.status, -1, ending + " settles as a failure");
            Harness.equal(outcome.killing, false, ending + " did not answer from inside the kill");
            Harness.equal(outcome.alive, false, "after the " + ending + "ed child had exited");
        }
    });
};

cases["a restart does not reach the bus before the stopped command has exited"] = function () {
    /*
     * stop() ends the probe that is out and start() asks for another. The
     * scheduler held the second until the first answered, and the first used
     * to answer the moment it was asked to die, so the second ddcutil started
     * beside a first that was still running.
     */
    inTemporary(directory => {
        let spawned = [];
        let control = new Ddc.DdcBacklight(null, (argv, onDone) => {
            let command = hanging(directory, "probe" + spawned.length);
            spawned.push({
                command: command,
                beforeAlive: spawned.map(earlier => alive(earlier.command.pid())),
            });
            return Ddc.runCommand(command.argv, onDone);
        });
        control.start();
        Harness.equal(spawned.length, 1, "the first probe is out");
        spawned[0].command.pid();

        control.stop();
        control.start();
        Harness.equal(spawned.length, 1, "the restart waits for the stopped probe");

        Harness.settle(done => {
            let poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                if (spawned.length < 2)
                    return GLib.SOURCE_CONTINUE;
                done();
                return GLib.SOURCE_REMOVE;
            });
            return poll;
        }, "the restarted probe");
        Harness.deepEqual(spawned[1].beforeAlive, [false],
                          "and starts only once the stopped probe's process has gone");
        control.destroy();
        Harness.settle(done => {
            let poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                if (control.busy)
                    return GLib.SOURCE_CONTINUE;
                done();
                return GLib.SOURCE_REMOVE;
            });
            return poll;
        }, "the teardown of the restarted probe");
    });
};

cases["a timer that is not needed is not left armed"] = function () {
    /*
     * Eight seconds of timer per call, against ten monitors probed every
     * refresh, is a source left on the main loop for every ddcutil the applet
     * has ever run. The command answered; the timer has nothing left to do.
     */
    let armed = [];
    let removed = [];
    let realAdd = GLib.timeout_add;
    let realRemove = GLib.source_remove;

    GLib.timeout_add = function (priority, delay, callback) {
        let id = realAdd(priority, delay, callback);
        if (delay === Ddc.CALL_TIMEOUT_MS)
            armed.push(id);
        return id;
    };
    GLib.source_remove = function (id) {
        if (armed.indexOf(id) >= 0)
            removed.push(id);
        return realRemove(id);
    };

    try {
        Harness.settle(done => Ddc.runCommand(["echo", "done"],
            (output, status) => done(status)), "a command that answers");
    } finally {
        GLib.timeout_add = realAdd;
        GLib.source_remove = realRemove;
    }

    Harness.equal(armed.length, 1, "one timer was armed for the call");
    Harness.deepEqual(removed, armed, "and it was taken back off when the answer came");
};

/* ---------------------------------------------------------------- */
/* what a monitor answers with, when it is not what it should be     */

/*
 * ddcutil's output is a machine's answer, and a monitor that half answers
 * gets it truncated, doubled or interleaved with whatever the tool wrote to
 * stdout about the bus it could not open. The cases above pick the shapes
 * somebody thought of; these throw shapes at it by the hundred and hold the
 * parsing to a property rather than to an answer.
 */
function detectText(random) {
    let lines = [];
    let blocks = random.below(4);
    for (let i = 0; i < blocks; i++) {
        lines.push(random.chance(4) ? Fuzz.text(random, 3)
                                    : "Display " + random.between(0, 12));
        let fields = random.below(5);
        for (let j = 0; j < fields; j++) {
            let name = random.pick(["I2C bus", "DRM connector", "Monitor", "VCP version",
                                    Fuzz.text(random, 2)]);
            lines.push("   " + name + ":    " + Fuzz.text(random, 4));
        }
        if (random.chance(3))
            lines.push(Fuzz.text(random, 3));
        lines.push("");
    }
    return lines.join(random.chance(6) ? "\r\n" : "\n");
}

cases["whatever ddcutil says about the displays is parsed or refused"] = function () {
    Fuzz.forAll({ what: "the detect parsing", runs: 400 }, detectText, function (input) {
        let displays = Fuzz.answers(() => DdcParse.parseDisplays(input));

        for (let display of displays) {
            Fuzz.isString(display.number, "the display number");
            Harness.ok(/^\d+$/.test(display.number),
                       "the number is what --display takes: " + display.number);
            Fuzz.isString(display.manufacturer, "the maker code");
            Fuzz.isString(display.model, "the model");
            Fuzz.isString(display.serial, "the serial");
            Harness.ok(display.bus === null || typeof display.bus === "string", "the bus");
            Harness.ok(display.connector === null || typeof display.connector === "string",
                       "the connector");
        }
    });
};

cases["every display that is parsed can be given a row title"] = function () {
    /*
     * The names are what the menu draws, and a display carrying none of the
     * fields a name is built from still has to end up with one - a row with an
     * empty title is a slider nobody can say which screen belongs to.
     */
    named(function () {
        Fuzz.forAll({ what: "the naming", runs: 150 }, detectText, function (input) {
            let displays = DdcParse.parseDisplays(input);
            let names = Fuzz.answers(() => DdcParse.nameDisplays(displays));

            Harness.equal(names.length, displays.length, "one name per display");
            for (let display of names) {
                Fuzz.isString(display.name, "the row title");
                Harness.ok(display.name.trim().length > 0,
                           "a title with something in it: " + JSON.stringify(display.name));
            }
        });
    });
};

cases["a brightness reply is a percentage or nothing"] = function () {
    /*
     * The value behind every slider. It is worked out from two numbers the
     * monitor reports, because the maximum is not always 100 - and a monitor
     * that reports a current above its own maximum, or a maximum of nought,
     * is a monitor that would otherwise put a figure on screen that is not a
     * percentage of anything.
     */
    Fuzz.forAll({ what: "the brightness parsing", runs: 500 }, function (random) {
        if (random.chance(3))
            return "VCP 10 " + random.pick(["C", "SNC", "T", Fuzz.text(random, 1)]) + " " +
                   random.between(0, 300) + " " + random.between(0, 300);
        return Fuzz.text(random, 8);
    }, function (input) {
        let value = Fuzz.answers(() => DdcParse.parseBrightness(input));
        Fuzz.inRange(value, 0, 100, "the brightness");
    });
};
