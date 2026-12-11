/*
 * What a backlight slider asks its control for.
 *
 * The slider is a Cinnamon widget, and no case can build one, so every
 * decision it made about a drag or a wheel notch could only be exercised by
 * opening a session and dragging. The decisions are here instead; the widget
 * turns events into these calls and redraws when it is told to.
 *
 * The control is a kernel backlight from lib/backlight.js or one monitor from
 * lib/ddc.js. Both answer to target, setPercentage and stepBy, and both
 * answer every call exactly once.
 */

const Log = require("./lib/log.js");
const ScrollGatherer = require("./lib/scroll-gatherer.js");

/* Brightness moves in steps a panel can actually show; asking for every value
 * the pointer passes over would be a D-Bus call per motion event. */
const STEP = 5;

const SliderInput = class SliderInput {
    /*
     * `view` is the widget's side: showValue() once a drag's write has been
     * answered, sync() once a wheel's has. `options.timers` is handed to the
     * wheel's gatherer.
     */
    constructor(control, view, options) {
        options = options || {};
        this._control = control;
        this._view = view;
        this._scroll = new ScrollGatherer.ScrollGatherer({
            settleMs: ScrollGatherer.SETTLE_MS,
            timers: options.timers,
            apply: steps => this._control.stepBy(steps, () => this._view.sync()),
        });
    }

    /* KeyedList keeps a row whose control object was replaced. */
    adopt(control) {
        this._control = control;
    }

    /*
     * The handle has moved to `fraction` of the track.
     *
     * Compared with where the control is going rather than where it last
     * confirmed being: a drag to 70 and back to 50 before the first write
     * answered used to see 50 as no change, and the backlight stayed at 70
     * under a handle at 50.
     */
    drag(fraction) {
        let wanted = Math.round(fraction * 100 / STEP) * STEP;
        if (wanted === this._control.target)
            return;
        this._control.setPercentage(wanted, () => this._view.showValue());
    }

    /* A wheel notch, or a fraction of one. Gathered, then applied as one
     * stepBy from wherever the control is going. */
    scroll(amount) {
        this._scroll.gather(amount);
    }

    destroy() {
        Log.release("the slider's wheel", () => this._scroll.cancel());
    }
};
