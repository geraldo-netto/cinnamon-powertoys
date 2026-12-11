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
        this._destroyed = false;
        this._scroll = new ScrollGatherer.ScrollGatherer({
            settleMs: ScrollGatherer.SETTLE_MS,
            timers: options.timers,
            apply: steps => this._control.stepBy(steps, () => this._redraw("sync")),
        });
    }

    /*
     * A reply redraws the row only while there is a row. The widgets go with
     * it, and a drag's write or a wheel's step can still be out when they do:
     * the control answers it and settles regardless, which is what keeps its
     * queue honest, but what the answer would have redrawn has been disposed.
     */
    _redraw(what) {
        if (!this._destroyed)
            this._view[what]();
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
        if (this._destroyed)
            return;
        let wanted = Math.round(fraction * 100 / STEP) * STEP;
        if (wanted === this._control.target)
            return;
        this._control.setPercentage(wanted, () => this._redraw("showValue"));
    }

    /*
     * Right or Left on the focused row, as `notches` of STEP - the step the
     * row announces to assistive technology. Cinnamon's own slider moved a
     * tenth of the track per key, so Right at 50% asked for 60% from a row
     * that had just said it moves by 5.
     *
     * From where the control is going, onto the next step of the grid in the
     * direction of the key, and never off the scale. Answers where the handle
     * belongs, or null when the row has gone.
     */
    key(notches) {
        if (this._destroyed)
            return null;
        let from = this._control.target;
        if (from === null)
            from = this._control.percentage || 0;
        let grid = notches > 0 ? Math.floor(from / STEP) : Math.ceil(from / STEP);
        let wanted = Math.max(0, Math.min(100, (grid + notches) * STEP));
        if (wanted !== this._control.target)
            this._control.setPercentage(wanted, () => this._redraw("showValue"));
        return wanted / 100;
    }

    /* A wheel notch, or a fraction of one. Gathered, then applied as one
     * stepBy from wherever the control is going. */
    scroll(amount) {
        if (this._destroyed)
            return;
        this._scroll.gather(amount);
    }

    destroy() {
        this._destroyed = true;
        Log.release("the slider's wheel", () => this._scroll.cancel());
    }
};
