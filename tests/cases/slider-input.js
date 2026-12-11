/*
 * What a backlight slider asks its control for.
 *
 * Every control here answers through a delayed transport, because the
 * mistakes this file exists for only happen while a write is still out: a
 * value computed from the last confirmed reading rather than from what was
 * already asked for.
 */

const Harness = imports.harness;

const Backlight = Harness.requireXlet("./lib/backlight.js");
const Ddc = Harness.requireXlet("./lib/ddc.js");
const SliderInput = Harness.requireXlet("./lib/slider-input.js");

/* A DDC monitor at `percentage` whose commands wait to be answered. */
function monitorAt(percentage) {
    let waiting = [];
    let monitor = new Ddc.DdcMonitor({ number: "1", bus: "/dev/i2c-4", name: "Dell U2415" },
        (argv, onDone) => waiting.push({ argv: argv.join(" "), onDone: onDone }));
    monitor.refresh();
    waiting.shift().onDone("VCP 10 C " + percentage + " 100\n", 0);
    monitor.waiting = waiting;
    /* Answers everything outstanding, in order, and says what was written. */
    monitor.drain = function () {
        let written = [];
        while (waiting.length > 0) {
            let next = waiting.shift();
            written.push(Number(next.argv.split(" ").pop()));
            next.onDone("", 0);
        }
        return written;
    };
    return monitor;
}

/* A kernel backlight at `percentage` whose writes wait to be answered. */
function backlightAt(percentage) {
    let calls = [];
    let pending = [];
    let stub = {
        GetPercentageRemote: onDone => onDone([percentage], null),
        SetPercentageRemote: (value, onDone) => {
            calls.push(value);
            pending.push(() => onDone([value], null));
        },
        StepUpRemote: onDone => pending.push(() => onDone([percentage], null)),
        StepDownRemote: onDone => pending.push(() => onDone([percentage], null)),
        connectSignal: () => 7,
        disconnectSignal: () => {},
    };
    let backlight = new Backlight.BacklightControl(
        Backlight.SCREEN, () => {}, () => {}, (xml, onDone) => onDone(stub, null));
    backlight.drain = function () {
        while (pending.length > 0)
            pending.shift()();
        return calls.splice(0);
    };
    return backlight;
}

function view() {
    return { shown: 0, synced: 0, showValue() { this.shown++; }, sync() { this.synced++; } };
}

var cases = {};

cases["repeated wheel notches step from the pending value"] = function () {
    /* Two notches up at 40 before the first reply asked for 45 twice. */
    let monitor = monitorAt(40);
    monitor.stepBy(1);
    monitor.stepBy(1);
    Harness.deepEqual(monitor.drain(), [45, 50], "each notch from where the last was going");
    Harness.equal(monitor.percentage, 50, "and the monitor ends two notches up");
};

cases["a reversed wheel returns to where it started"] = function () {
    let monitor = monitorAt(40);
    monitor.stepBy(1);
    monitor.stepBy(-1);
    Harness.deepEqual(monitor.drain(), [45, 40], "up a notch, then back down from it");
    Harness.equal(monitor.percentage, 40, "where it began");
};

cases["wheel steps clamp against the pending value"] = function () {
    let top = monitorAt(95);
    top.stepBy(1);
    top.stepBy(1);
    Harness.deepEqual(top.drain(), [100, 100], "never past the top of the scale");
    let bottom = monitorAt(5);
    bottom.stepBy(-1);
    bottom.stepBy(-1);
    Harness.deepEqual(bottom.drain(), [0, 0], "nor past the bottom");
};

cases["a dragged slider settles where it was let go"] = function () {
    for (let make of [monitorAt, backlightAt]) {
        let control = make(50);
        let input = new SliderInput.SliderInput(control, view());
        input.drag(0.7);
        input.drag(0.5);
        control.drain();
        Harness.equal(control.percentage, 50,
                      "dragged to 70 and back to 50 before the first reply, ends at 50");
        Harness.equal(control.target, 50, "with nothing left pending");
    }
};

cases["a drag to where the control is already going sends nothing"] = function () {
    for (let make of [monitorAt, backlightAt]) {
        let control = make(50);
        let input = new SliderInput.SliderInput(control, view());
        input.drag(0.5);
        Harness.deepEqual(control.drain(), [], "50 at 50 is no change");
        input.drag(0.7);
        input.drag(0.71);
        Harness.deepEqual(control.drain(), [70], "nor is 70 while 70 is on its way");
    }
};

cases["a backlight step leaves its destination to the daemon"] = function () {
    let backlight = backlightAt(50);
    backlight.stepBy(1);
    Harness.equal(backlight.target, null, "only the daemon knows where a notch lands");
    backlight.drain();
    Harness.equal(backlight.target, 50, "and once it has answered, its word is the target");
};

cases["the value held behind a write is where a monitor is going"] = function () {
    let monitor = monitorAt(40);
    monitor.setPercentage(30);
    Harness.equal(monitor.target, 30, "the write on the bus");
    monitor.setPercentage(60);
    Harness.equal(monitor.target, 60, "then the value held behind it");
    Harness.equal(monitor.percentage, 40, "while the monitor has confirmed neither");
};

/* Timers a case settles by hand, for the wheel's gathering window. */
function timers() {
    let pending = {};
    let next = 1;
    return {
        add(delay, callback) {
            pending[next] = callback;
            return next++;
        },
        remove(id) {
            delete pending[id];
        },
        settle() {
            for (let id of Object.keys(pending)) {
                let callback = pending[id];
                delete pending[id];
                callback();
            }
        },
        count: () => Object.keys(pending).length,
    };
}

cases["a gathered wheel moves the row's current control and redraws"] = function () {
    let clock = timers();
    let first = monitorAt(40);
    let second = monitorAt(60);
    let drawn = view();
    let input = new SliderInput.SliderInput(first, drawn, { timers: clock });
    input.adopt(second);
    input.scroll(1);
    input.scroll(1);
    clock.settle();
    Harness.deepEqual(first.drain(), [], "the replaced control is left alone");
    Harness.deepEqual(second.drain(), [70], "the adopted one moves two notches in one write");
    Harness.equal(drawn.synced, 1, "and the row redraws once it has answered");

    input.scroll(1);
    input.destroy();
    Harness.equal(clock.count(), 0, "teardown drops a flick that has not settled");
    Harness.deepEqual(second.drain(), [], "so nothing is written for it");
};

cases["a row destroyed before its replies touches no widget"] = function () {
    /*
     * The row's widgets are disposed with it, while a drag's write and a
     * wheel's step are still out. Their replies used to redraw what had been
     * disposed. The control still answers and settles; the row does not
     * listen any more.
     */
    let clock = timers();
    let monitor = monitorAt(40);
    let drawn = view();
    let input = new SliderInput.SliderInput(monitor, drawn, { timers: clock });
    input.drag(0.8);
    input.scroll(1);
    clock.settle();
    Harness.equal(monitor.waiting.length, 1, "the drag's write is out, the step held behind it");

    input.destroy();
    Harness.deepEqual(monitor.drain(), [80, 85], "both writes still reach the monitor");
    Harness.equal(monitor.percentage, 85, "and settle the control");
    Harness.deepEqual([drawn.shown, drawn.synced], [0, 0], "without redrawing a disposed row");

    input.drag(0.2);
    input.scroll(1);
    clock.settle();
    Harness.deepEqual(monitor.drain(), [], "and a destroyed row asks for nothing more");
};

cases["an arrow key moves one announced step"] = function () {
    /*
     * The row tells assistive technology it moves in steps of STEP, while
     * Cinnamon's own slider moved a tenth of the track per arrow key: Right
     * at 50% asked for 60%. The key now asks for one announced step.
     */
    Harness.equal(SliderInput.STEP, 5, "the step the description announces");
    for (let make of [monitorAt, backlightAt]) {
        let control = make(50);
        let input = new SliderInput.SliderInput(control, view());
        Harness.equal(input.key(1), 0.55, "Right puts the handle one step up");
        Harness.deepEqual(control.drain(), [55], "and asks for exactly that");
        Harness.equal(input.key(-1), 0.5, "Left one step back down");
        Harness.deepEqual(control.drain(), [50], "from where the last key left it");
    }
};

cases["arrow keys step from the pending value and stay on the scale"] = function () {
    let monitor = monitorAt(50);
    let input = new SliderInput.SliderInput(monitor, view());
    input.key(1);
    input.key(1);
    Harness.deepEqual(monitor.drain(), [55, 60], "two presses before a reply are two steps");

    let top = monitorAt(98);
    input = new SliderInput.SliderInput(top, view());
    Harness.equal(input.key(1), 1, "a step past the top stops at it");
    Harness.equal(input.key(1), 1, "and stays there");
    Harness.deepEqual(top.drain(), [100], "asking for the top once");

    let between = backlightAt(52);
    input = new SliderInput.SliderInput(between, view());
    Harness.equal(input.key(1), 0.55, "off the grid, Right goes to the next step up");
    between.drain();
    let below = backlightAt(52);
    input = new SliderInput.SliderInput(below, view());
    Harness.equal(input.key(-1), 0.5, "and Left to the next step down");

    let gone = monitorAt(50);
    input = new SliderInput.SliderInput(gone, view());
    input.destroy();
    Harness.equal(input.key(1), null, "a destroyed row moves nothing");
    Harness.deepEqual(gone.drain(), [], "and asks for nothing");
};
